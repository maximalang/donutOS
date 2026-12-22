import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

/**
 * Cookie Bot copy must describe the build it ships in.
 *
 * The free build warms profiles on the local machine, so the overview and the
 * enrolment dialog must not promise a remote host or that the computer can be
 * off. Cloud builds genuinely run remotely, so the old strings stay for them
 * and the local ones are selected by an explicit `localBuild` flag. This test
 * fails if a locale loses the local string, if the two variants collapse into
 * one, or if a component stops passing the flag.
 */

const HERE = path.dirname(fileURLToPath(import.meta.url));
const LOCALES = path.join(HERE, "..", "i18n", "locales");

const flatten = (value, prefix = "") => {
  const out = new Map();
  for (const [key, child] of Object.entries(value)) {
    const full = prefix ? `${prefix}.${key}` : key;
    if (child !== null && typeof child === "object" && !Array.isArray(child)) {
      for (const [k, v] of flatten(child, full)) out.set(k, v);
    } else {
      out.set(full, child);
    }
  }
  return out;
};

const locales = readdirSync(LOCALES)
  .filter((name) => name.endsWith(".json"))
  .map((name) => {
    const json = JSON.parse(readFileSync(path.join(LOCALES, name), "utf8"));
    return [name.replace(/\.json$/, ""), flatten(json)];
  });

test("every locale has all Cookie Bot local strings", () => {
  assert.ok(
    locales.length >= 11,
    `expected 11+ locales, found ${locales.length}`,
  );
  for (const [lang, keys] of locales) {
    for (const key of [
      "cookieBot.empty.hintLocal",
      "cookieBot.enrol.descriptionLocal",
      "cookieBot.localDescription",
    ]) {
      const value = keys.get(key);
      assert.equal(typeof value, "string", `${lang}: missing ${key}`);
      assert.ok(value.trim().length > 20, `${lang}: ${key} looks empty`);
    }
  }
});

test("the local and remote variants are distinct in every locale", () => {
  for (const [lang, keys] of locales) {
    const emptyLocal = keys.get("cookieBot.empty.hintLocal");
    const emptyRemote = keys.get("cookieBot.empty.hint");
    const enrolLocal = keys.get("cookieBot.enrol.descriptionLocal");
    const enrolRemote = keys.get("cookieBot.enrol.description");
    const headerLocal = keys.get("cookieBot.localDescription");
    const headerRemote = keys.get("cookieBot.description");
    assert.notEqual(
      emptyLocal,
      emptyRemote,
      `${lang}: empty hint variants collapsed`,
    );
    assert.notEqual(
      enrolLocal,
      enrolRemote,
      `${lang}: enrol variants collapsed`,
    );
    assert.notEqual(
      headerLocal,
      headerRemote,
      `${lang}: header variants collapsed`,
    );
  }
});

test("the local strings do not claim a remote host or a powered-off computer", () => {
  const markers = [
    /remote\s+machine/i,
    /remote\s+host/i,
    /on a remote/i,
    /удалённ/i,
    /entfernten Rechner/i,
    /máquina remota/i,
    /machine distante/i,
    /リモートマシン/i,
    /원격 머신/i,
    /uzak bir makine/i,
    /máy từ xa/i,
    /远程机器/i,
  ];
  for (const [lang, keys] of locales) {
    for (const key of [
      "cookieBot.empty.hintLocal",
      "cookieBot.enrol.descriptionLocal",
      "cookieBot.localDescription",
    ]) {
      const value = keys.get(key);
      const hit = markers.find((marker) => marker.test(value));
      assert.ok(!hit, `${lang}: ${key} still mentions a remote host: ${value}`);
    }
  }
});

test("the components select the local copy with an explicit localBuild flag", () => {
  const read = (name) =>
    readFileSync(path.join(HERE, "..", "components", name), "utf8");

  const overview = read("cookie-bot-overview.tsx");
  assert.match(overview, /localBuild:\s*boolean/, "overview: prop missing");
  assert.match(
    overview,
    /cookieBot\.empty\.hintLocal/,
    "overview: local hint not wired",
  );
  assert.match(
    overview,
    /cookieBot\.empty\.hint\b/,
    "overview: remote hint not kept",
  );

  const dialog = read("cookie-bot-enrol-dialog.tsx");
  assert.match(dialog, /localBuild:\s*boolean/, "dialog: prop missing");
  assert.match(
    dialog,
    /cookieBot\.enrol\.descriptionLocal/,
    "dialog: local text not wired",
  );
  assert.match(
    dialog,
    /cookieBot\.enrol\.description\b/,
    "dialog: remote text not kept",
  );

  const page = read("cookie-bot-page.tsx");
  assert.match(
    page,
    /cookieBot\.localDescription/,
    "page: local header not wired",
  );
  assert.doesNotMatch(
    page,
    /cookieBot\.descriptionLocal\b/,
    "page: stale local key still referenced",
  );
  assert.match(
    page,
    /localBuild=\{localBuild\}/,
    "page: flag not passed to dialogs",
  );
});

test("local builds skip the remote preflight gates instead of refusing profiles", () => {
  const read = (name) =>
    readFileSync(path.join(HERE, "..", "components", name), "utf8");

  const shared = read("cookie-bot-shared.tsx");
  assert.match(
    shared,
    /export function preflight\(\s*profile: BrowserProfile,\s*syncPasswordSet: boolean,\s*localBuild = false,/,
    "shared: preflight has no localBuild parameter",
  );
  assert.match(
    shared,
    /if \(localBuild\) \{[\s\S]*?return ELIGIBLE;/,
    "shared: local build does not bypass the remote gates",
  );
  // The cloud path must keep every gate it has today.
  assert.match(
    shared,
    /code: "noExitNode"/,
    "shared: remote exit-node gate lost",
  );

  const dialog = read("cookie-bot-enrol-dialog.tsx");
  assert.match(
    dialog,
    /preflight\(profile, syncPasswordSet, localBuild\)/,
    "dialog: preflight not given the local-build flag",
  );

  const table = read("profile-data-table.tsx");
  assert.match(
    table,
    /preflight\(p, syncPasswordSet, localBuild\)/,
    "table: bulk preflight not given the local-build flag",
  );
  assert.match(
    table,
    /preflight\(profile, meta\.syncPasswordSet, meta\.localBuild\)/,
    "table: row preflight not given the local-build flag",
  );
  assert.doesNotMatch(
    table,
    /preflight\(\s*p,\s*syncPasswordSet\s*\)/,
    "table: a 2-arg preflight call remains",
  );

  const page = read("cookie-bot-page.tsx");
  assert.match(
    page,
    /preflight\(profile, syncPasswordSet, localBuild\)/,
    "page: picker preflight not given the local-build flag",
  );
  assert.match(
    page,
    /<EnrolPickerDialog[\s\S]*?localBuild=\{localBuild\}/,
    "page: enrol picker not given the local-build flag",
  );
  assert.doesNotMatch(
    page,
    /preflight\(\s*profile,\s*syncPasswordSet\s*\)/,
    "page: a 2-arg preflight call remains",
  );
  assert.ok(
    page.includes("<CookieBotActivity") &&
      page.includes("localBuild={localBuild}"),
    "page: activity is not told whether the stream is intentionally absent",
  );
  assert.match(
    page,
    /localBuild && activeTab !== "activity"/,
    "page: local runs are not polled while Activity is open",
  );
  assert.match(
    page,
    /!localBuild && liveCount === 0/,
    "page: local activity polling must not depend on remote-session events",
  );

  const activity = read("cookie-bot-activity.tsx");
  assert.ok(
    activity.includes("activityBanner({"),
    "activity: local build state is not used to select the banner",
  );
  assert.match(
    activity,
    /run\.status === "pending" \|\| run\.status === "running"/,
  );
});

test("every key the cookie bot components read exists in every locale", () => {
  const read = (name) =>
    readFileSync(path.join(HERE, "..", "components", name), "utf8");
  const used = new Set();
  for (const name of [
    "cookie-bot-overview.tsx",
    "cookie-bot-enrol-dialog.tsx",
    "cookie-bot-page.tsx",
  ]) {
    for (const match of read(name).matchAll(/\bt\(\s*(["'])([^"']+)\1/g)) {
      used.add(match[2]);
    }
  }
  assert.ok(used.size > 10, `expected many keys, found ${used.size}`);
  for (const [lang, keys] of locales) {
    for (const key of used) {
      // Pluralised keys are stored as _one/_other and resolved by i18next.
      const present =
        keys.has(key) || keys.has(`${key}_one`) || keys.has(`${key}_other`);
      assert.equal(
        present,
        true,
        `${lang}: component reads missing key ${key}`,
      );
    }
  }
});
