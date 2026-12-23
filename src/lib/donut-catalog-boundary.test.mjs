import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { unverifiedEngineCatalogue } from "./owned-engine-catalog.ts";

const source = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
test("both bridge strings and Errors identify the unavailable catalogue without printing arbitrary content", () => {
  assert.equal(
    unverifiedEngineCatalogue(
      "Failed: [DONUTOS_CATALOG_UNAVAILABLE] no source",
    ),
    true,
  );
  assert.equal(
    unverifiedEngineCatalogue(Error("[DONUTOS_CATALOG_UNAVAILABLE]")),
    true,
  );
  for (const x of [undefined, {}, "unrelated", Error("unrelated")])
    assert.equal(unverifiedEngineCatalogue(x), false);
});
test("manual and cold UI do not publish a cached available version for the wrong provider", () => {
  const versions = source("../hooks/use-browser-download.ts"),
    manual = source("../hooks/use-version-updater.ts");
  assert.equal(
    versions.match(/if \(unsupported\) setAvailableVersions\(\[\]\)/g)?.length,
    2,
  );
  assert.match(manual, /unverifiedEngineCatalogue\(r\.error\)/);
  assert.match(
    source("../../src-tauri/src/version_updater.rs"),
    /update_browser_versions_incrementally\(browser\)/,
  );
});
test("installed inventory uses the existing disk check, never repair, registration, download or launching", () => {
  const r = source("../../src-tauri/src/downloaded_browsers_registry.rs");
  const x = r.slice(
    r.indexOf("pub fn get_downloaded_browser_versions("),
    r.indexOf("pub fn is_browser_downloaded(browser_str:"),
  );
  assert.match(x, /read_registered_snapshot\(&path, &browser_str\)/);
  assert.match(x, /browser\.is_version_downloaded/);
  const about = source("../components/about-dialog.tsx");
  assert.match(about, /engineInventoryUnknown/);
  assert.match(about, /engineInventoryEmpty/);
  assert.match(about, /engineInventoryLabels/);
  assert.match(about, /executable version unverified/);
  assert.doesNotMatch(
    x,
    /registry\.is_browser_downloaded|remove_browser\(|\.save\(|\.launch\(|get_download_info/,
  );
});
