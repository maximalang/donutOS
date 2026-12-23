import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";
import {
  aboutDestinations,
  openOwnIssues,
  releaseNotes,
  resolveDistribution,
} from "./donut-distribution.ts";

const file = (name) => readFileSync(new URL(name, import.meta.url), "utf8");
const own = "https://github.com/maximalang/donutOS";
test("owned About destinations follow the actual project and CI release labels, not the upstream semver", () => {
  assert.deepEqual(aboutDestinations("donutos"), {
    repository: own,
    website: own,
    releases: own + "/releases",
  });
  for (const label of [
    "0.36.0",
    "v0.36.0",
    "free-28",
    "dev-123",
    "nightly-0.36.0",
    "arbitrary/name",
  ]) {
    assert.equal(releaseNotes("donutos", label), own + "/releases");
  }
  assert.equal(
    releaseNotes("upstream", "v0.36.0"),
    "https://github.com/donutbrowser/donutbrowser/releases/tag/v0.36.0",
  );
  assert.equal(
    releaseNotes("upstream", "nightly-any"),
    "https://github.com/donutbrowser/donutbrowser/releases",
  );
  assert.equal(aboutDestinations("unknown"), null);
  assert.equal(releaseNotes("unknown", "0.36.0"), null);
});
test("owned help opens only an unparameterized Issues list, and a failed opener has no fallback", async () => {
  const launches = [];
  await openOwnIssues(async (...args) => {
    launches.push(args);
  });
  assert.deepEqual(launches, [[own + "/issues"]]);
  await assert.rejects(
    openOwnIssues(async () => {
      throw Error("opener unavailable");
    }),
  );
});
test("unknown/failed native marker does not select a different publisher", async () => {
  for (const get of [
    async () => undefined,
    async () => "true",
    async () => {
      throw Error("offline");
    },
  ]) {
    assert.equal(await resolveDistribution(get), "unknown");
  }
  assert.equal(await resolveDistribution(async () => true), "donutos");
  assert.equal(await resolveDistribution(async () => false), "upstream");
});
test("all real menu entries reach one safe dialog; fork check never claims newest", () => {
  const page = file("../app/page.tsx"),
    about = file("../components/about-dialog.tsx"),
    dialog = file("../components/feedback-dialog.tsx");
  assert.equal(page.match(/<FeedbackDialog\s/g)?.length, 1);
  assert.match(
    dialog,
    /if \(distribution === "upstream"\) return <UpstreamFeedbackDialog/,
  );
  const ownForm = dialog.slice(
    dialog.indexOf("export function FeedbackDialog"),
    dialog.indexOf("function UpstreamFeedbackDialog"),
  );
  assert.match(ownForm, /onClick=\{\(\) => \{\s+void openOwnIssues/);
  assert.doesNotMatch(
    ownForm,
    /preview_feedback_logs|send_feedback|props\.accountEmail|navigator\.clipboard/,
  );
  assert.doesNotMatch(
    dialog,
    /raw\.githubusercontent\.com|TRIAGE_PLAYBOOK_URL/,
  );
  const auto = about.slice(
    about.indexOf("// Opening About checks for an update"),
    about.indexOf("  useEffect(() => () =>"),
  );
  assert.match(auto, /distribution !== "upstream"/);
  assert(auto.indexOf("return;") < auto.indexOf("void runCheck()"));
  assert(
    about.indexOf('state = "manual"') < about.indexOf('state = "current"'),
  );
  assert.doesNotMatch(
    about,
    /https:\/\/donutbrowser\.com|github\.com\/donutbrowser\/donutbrowser/,
  );
});
test("the native shared delivery gate runs before payload, session and network; the UI declines before diagnostic reads", () => {
  const s = file("../../src-tauri/src/feedback.rs");
  assert.match(
    s,
    /fn require_feedback_delivery\(\) -> Result<\(\), String> \{\s+if cfg!\(feature = "free"\) \{\s+return Err/,
  );
  assert.match(
    s,
    /pub async fn send\(feedback: Feedback\)[^{]+\{\s*(?:\/\/[^\n]*\n\s*)?require_feedback_delivery\(\)\?;\s+let body/,
  );
  assert.match(
    s,
    /pub async fn send_feedback\([^{]+\{\s*(?:\/\/[^\n]*\n\s*)?require_feedback_delivery\(\)\?;\s+let kind/,
  );
});
test("published MCP describes local diagnostics without third-party prompts and refuses feedback before upstream", () => {
  const s = file("../../src-tauri/src/mcp_server.rs");
  const tool = s.slice(
    s.indexOf('name: "send_feedback".to_string()'),
    s.indexOf('name: "get_diagnostics".to_string()'),
  );
  assert.match(tool, /Unavailable in this DonutOS distribution/);
  const diag = s.slice(
    s.indexOf('name: "get_diagnostics".to_string()'),
    s.indexOf("async fn handle_initialize("),
  );
  assert.doesNotMatch(diag, /TRIAGE\.md|send_feedback|include_logs/);
  const pre = s.slice(
    s.indexOf("async fn handle_send_feedback("),
    s.indexOf("async fn handle_upstream_feedback("),
  );
  assert(
    pre.indexOf("require_feedback_delivery()") <
      pre.indexOf("handle_upstream_feedback(caller"),
  );
  assert.doesNotMatch(
    pre,
    /log_excerpt\(|agent_send_allowed\(|arguments\.get\(/,
  );
});
test("the manual-status and destination failure text exists in every shipped UI language", () => {
  for (const name of readdirSync(
    new URL("../i18n/locales/", import.meta.url),
  ).filter((s) => s.endsWith(".json"))) {
    const j = JSON.parse(file("../i18n/locales/" + name));
    assert.doesNotMatch(
      j.feedback.triage.prompt,
      /https?:|\{\{url\}\}|TRIAGE\.md/i,
    );
    for (const k of [
      "manualReleases",
      "browseReleases",
      "supportUnavailable",
      "openIssues",
      "supportNoUpload",
    ])
      assert(j.about[k]?.length > 4, name + "/" + k);
  }
});
