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
 * off. The cloud builds genuinely run remotely, so the old strings stay for
 * them and the local ones are selected by an explicit `localBuild` flag. This
 * test fails if a locale loses the local string, if the two variants collapse
 * into one, or if a component stops passing the flag.
 */

const HERE = path.dirname(fileURLToPath(import.meta.url));
const LOCALES = path.join(HERE, "..", "i18n", "locales");
const COMPONENTS = [
  "cookie-bot-overview.tsx",
  "cookie-bot-enrol-dialog.tsx",
  "cookie-bot-page.tsx",
];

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
  .map((name) => [name.replace(/\.json$/, ""), flatten(JSON.parse(readFileSync(path.join(LOCALES, name), "utf8")))]);

test("every locale has both Cookie Bot local strings", () => {
  assert.ok(locales.length >= 11, `expected at least 11 locales, found ${locales.length}`);
  for (const [lang, keys] of locales) {
    for (const key of [
      "cookieBot.empty.hintLocal",
      "cookieBot.enrol.descriptionLocal",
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
    assert.notEqual(emptyLocal, emptyRemote, `${lang}: empty hint variants collapsed`);
    assert.notEqual(enrolLocal, enrolRemote, `${lang}: enrol description variants collapsed`);
  }
});

test("the local strings do not claim a remote host or a powered-off computer", () => {
  const remoteMarkers = [
    /remote\s+machine/i,
    /remote\s+host/i,
    /on a remote/i,
    /удалённ/i,
    /entfernten Rechner/i,
    /máquina remota/i,
    /machine distante/i,
    /リモートマシン/i,
    /원격 머신/i,
    /máquina remota/i,
    /uzak bir makine/i,
    /máy từ xa/i,
    /远程机器/i,
  ];
  for (const [lang, keys] of locales) {
    for (const key of ["cookieBot.empty.hintLocal", "cookieBot.enrol.descriptionLocal"]) {
      const value = keys.get(key);
      assert.ok(
        !remoteMarkers.some((marker) => marker.test(value)),
        `${lang}: ${key} still mentions a remote host: ${value}`,
      );
    }
  }
});

test("the components select the local copy with an explicit localBuild flag", () => {
  const read = (name) => readFileSync(path.join(HERE, "..", "components", name), "utf8");

  const overview = read("cookie-bot-overview.tsx");
  assert.match(overview, /localBuild:\s*boolean/, "overview: localBuild missing from props");
  assert.match(overview, /cookieBot\.empty\.hintLocal/, "overview: local empty hint not wired");
  assert.match(overview, /cookieBot\.empty\.hint\b/, "overview: remote empty hint not kept");

  const dialog = read("cookie-bot-enrol-dialog.tsx");
  assert.match(dialog, /localBuild:\s*boolean/, "dialog: localBuild missing from props");
  assert.match(dialog, /cookieBot\.enrol\.descriptionLocal/, "dialog: local description not wired");
  assert.match(dialog, /cookieBot\.enrol\.description\b/, "dialog: remote description not kept");

  const page = read("cookie-bot-page.tsx");
  assert.match(page, /cookieBot\.descriptionLocal/, "page: local header description not wired");
  assert.match(page, /localBuild=\{localBuild\}/, "page: localBuild not passed to the dialogs");
});