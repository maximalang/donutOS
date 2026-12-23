import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const controller = fileURLToPath(new URL("./donut-freectl.ps1", import.meta.url));
const windows = process.platform === "win32";

function fixture(t) {
  const parent = path.resolve(tmpdir());
  const root = mkdtempSync(path.join(parent, "donut-backup-test-"));
  t.after(() => {
    assert.equal(path.dirname(root), parent);
    assert.ok(path.basename(root).startsWith("donut-backup-test-"));
    rmSync(root, { recursive: true, force: true });
  });
  const base = path.join(root, "portable [test]");
  mkdirSync(base);
  put(path.join(base, "DonutOS.exe"), "inert synthetic file, never executed");
  put(path.join(base, ".portable"), "fixture");
  return { base, snapshot: path.join(root, "snapshot [1]") };
}
function put(filename, value) {
  mkdirSync(path.dirname(filename), { recursive: true });
  writeFileSync(filename, value);
}
function run(action, base, snapshot, ...extra) {
  const proc = spawnSync("powershell.exe", [
    "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", controller,
    action, "-Base", base, "-BackupDir", snapshot, ...extra,
  ], { encoding: "utf8", windowsHide: true, timeout: 45000 });
  assert.ifError(proc.error);
  return { code: proc.status, message: proc.stdout + proc.stderr };
}
function failed(result) {
  assert.notEqual(result.code, 0, result.message);
  assert.match(result.message, /ERROR:/u, result.message);
  assert.doesNotMatch(result.message, /(?:BACKUP|RESTORE)_OK/);
}

test("a missing data tree cannot be a successful backup", { skip: !windows }, (t) => {
  const { base, snapshot } = fixture(t);
  failed(run("backup", base, snapshot));
  assert.equal(existsSync(snapshot), false);
});

test("rejects colliding and overlapping snapshot paths", { skip: !windows }, (t) => {
  const { base, snapshot } = fixture(t);
  const data = path.join(base, "data");
  put(path.join(data, "state.txt"), "fixture");
  // An existing target is never merged into, even if it is empty.
  mkdirSync(snapshot);
  failed(run("backup", base, snapshot));
  failed(run("backup", base, path.join(data, "snapshot")));
  assert.equal(existsSync(path.join(data, "snapshot")), false);
});

test("round-trip restores data at the original level and preserves installed engines", { skip: !windows }, (t) => {
  const { base, snapshot } = fixture(t);
  const file = path.join(base, "data", "[fixture]", "settings.txt");
  const engine = path.join(base, "data", "binaries", "dummy.txt");
  const localSetting = path.join(base, "config", "automation-token.txt");
  put(file, "before");
  put(engine, "installed engine fixture");
  put(path.join(base, "data", "binaries", "chromium", "chrome.exe"), "inert synthetic file");
  put(localSetting, "synthetic fixture only");
  const saved = run("backup", base, snapshot);
  assert.equal(saved.code, 0, saved.message);
  assert.match(saved.message, /BACKUP_OK/);
  assert.equal(existsSync(path.join(snapshot, "automation-token.txt")), false);
  assert.equal(existsSync(path.join(snapshot, "data", "binaries")), false);
  assert.equal(readFileSync(path.join(snapshot, "data", "[fixture]", "settings.txt"), "utf8"), "before");
  put(file, "edited");
  put(localSetting, "different local fixture");
  put(path.join(base, "data", "obsolete.txt"), "after snapshot");
  const restored = run("restore", base, snapshot);
  assert.equal(restored.code, 0, restored.message);
  assert.match(restored.message, /RESTORE_OK/);
  assert.equal(readFileSync(file, "utf8"), "before");
  assert.equal(readFileSync(engine, "utf8"), "installed engine fixture");
  assert.equal(readFileSync(localSetting, "utf8"), "different local fixture");
  assert.equal(existsSync(path.join(base, "data", "data")), false);
  assert.equal(existsSync(path.join(base, "data", "obsolete.txt")), false);
});

test("rejects a same-size alteration before touching current data", { skip: !windows }, (t) => {
  const { base, snapshot } = fixture(t);
  const localFile = path.join(base, "data", "note");
  put(localFile, "abc");
  assert.equal(run("backup", base, snapshot).code, 0);
  put(path.join(snapshot, "data", "note"), "xyz");
  put(localFile, "newer local version");
  failed(run("restore", base, snapshot));
  assert.equal(readFileSync(localFile, "utf8"), "newer local version");
  assert.equal(readdirSync(base).some((name) => name.startsWith(".donut-snapshot-")), false);
});

test("directory switch rolls back both original data and engines on a late rename failure", { skip: !windows }, (t) => {
  const { base } = fixture(t);
  const local = path.join(base, "data");
  const next = path.join(base, "prepared");
  const previous = path.join(base, "previous");
  put(path.join(local, "note"), "live data");
  put(path.join(local, "binaries", "fixture"), "live engines");
  put(path.join(next, "note"), "archived data");
  put(path.join(next, "another-file"), "new archive file");
  // Exercise the production directory exchange, with its second inbound rename
  // made to fail. The other tests invoke the unmodified public CLI end-to-end.
  const program = [
    "$ErrorActionPreference='Stop'; $tokens=@();$errors=@()",
    "$ast=[Management.Automation.Language.Parser]::ParseFile($env:SNAP_SCRIPT,[ref]$tokens,[ref]$errors)",
    "$fn=$ast.Find({param($n) $n -is [Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq 'Install-SnapshotData'},$true)",
    ". ([scriptblock]::Create($fn.Extent.Text))",
    "$n=@{moves=0}; $rename={param($from,$to) if([IO.Path]::GetDirectoryName($from) -eq $env:SNAP_NEXT){$n.moves++; if($n.moves -eq 2){throw 'injected rename refusal'}}; if([IO.Directory]::Exists($from)){[IO.Directory]::Move($from,$to)}else{[IO.File]::Move($from,$to)}}",
    "try { Install-SnapshotData $env:SNAP_LIVE $env:SNAP_NEXT $env:SNAP_PREV $rename; exit 4 } catch { if($_.Exception.Message -notmatch 'injected rename refusal'){throw}; exit 0 }",
  ].join("; ");
  const out = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", program], {
    encoding: "utf8", windowsHide: true, timeout: 45000,
    env: { ...process.env, SNAP_SCRIPT: controller, SNAP_LIVE: local, SNAP_NEXT: next, SNAP_PREV: previous },
  });
  assert.ifError(out.error);
  assert.equal(out.status, 0, out.stderr);
  assert.equal(readFileSync(path.join(local, "note"), "utf8"), "live data");
  assert.equal(readFileSync(path.join(local, "binaries", "fixture"), "utf8"), "live engines");
  assert.equal(existsSync(previous), false);
  assert.equal(existsSync(path.join(local, "another-file")), false);
});

test("unmarked old snapshots require explicit opt-in", { skip: !windows }, (t) => {
  const { base, snapshot } = fixture(t);
  put(path.join(base, "data", "note"), "current");
  put(path.join(snapshot, "data", "note"), "legacy");
  put(path.join(snapshot, "automation-token.txt"), "old fixture key");
  put(path.join(base, "config", "automation-token.txt"), "keep local key");
  failed(run("restore", base, snapshot));
  assert.equal(readFileSync(path.join(base, "data", "note"), "utf8"), "current");
  const outcome = run("restore", base, snapshot, "-AllowLegacySnapshot");
  assert.equal(outcome.code, 0, outcome.message);
  assert.equal(readFileSync(path.join(base, "data", "note"), "utf8"), "legacy");
  assert.equal(readFileSync(path.join(base, "config", "automation-token.txt"), "utf8"), "keep local key");
});

test("busy portable is not touched; a later offline restore succeeds", { skip: !windows }, (t) => {
  const { base, snapshot } = fixture(t);
  const local = path.join(base, "data", "note");
  put(local, "before");
  assert.equal(run("backup", base, snapshot).code, 0);
  put(local, "current");
  // Exclusive file reservation on an inert fixture; never start an app.
  const program = [
    "$h=[IO.File]::Open((Join-Path $env:SNAP_BASE 'DonutOS.exe'),'Open','Read','None')",
    "try { & powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File $env:SNAP_SCRIPT restore -Base $env:SNAP_BASE -BackupDir $env:SNAP_SOURCE; $code=$LASTEXITCODE } finally { $h.Dispose() }",
    "exit $code",
  ].join("; ");
  const out = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", program], {
    encoding: "utf8", windowsHide: true, timeout: 45000,
    env: { ...process.env, SNAP_SCRIPT: controller, SNAP_BASE: base, SNAP_SOURCE: snapshot },
  });
  assert.ifError(out.error);
  failed({ code: out.status, message: out.stdout + out.stderr });
  assert.equal(readFileSync(local, "utf8"), "current");
  const success = run("restore", base, snapshot);
  assert.equal(success.code, 0, success.message);
  assert.equal(readFileSync(local, "utf8"), "before");
});

test("incomplete-restore marker blocks further snapshot operations", { skip: !windows }, (t) => {
  const { base, snapshot } = fixture(t);
  put(path.join(base, "data", "note"), "current");
  put(path.join(base, ".donut-snapshot-interrupted", "restore-in-progress"), "fixture");
  failed(run("backup", base, snapshot));
  assert.equal(existsSync(snapshot), false);
  assert.equal(readFileSync(path.join(base, "data", "note"), "utf8"), "current");
});

test("public cmd launcher backs up a portable and rejects a different directory", { skip: !windows }, (t) => {
  const { base, snapshot } = fixture(t);
  put(path.join(base, "data", "note"), "from launcher");
  const cmdLauncher = controller.replace(/\.ps1$/u, ".cmd");
  const out = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command",
    "& $env:SNAP_CMD backup -Base $env:SNAP_BASE -BackupDir $env:SNAP_TARGET; exit $LASTEXITCODE",
  ], {
    encoding: "utf8", windowsHide: true, timeout: 45000,
    env: { ...process.env, SNAP_CMD: cmdLauncher, SNAP_BASE: base, SNAP_TARGET: snapshot },
  });
  assert.ifError(out.error);
  assert.equal(out.status, 0, out.stderr);
  assert.match(out.stdout, /BACKUP_OK/);
  assert.equal(readFileSync(path.join(snapshot, "data", "note"), "utf8"), "from launcher");

  const other = path.join(path.dirname(base), "not DonutOS");
  put(path.join(other, "data", "note"), "unrelated");
  failed(run("restore", other, snapshot));
  assert.equal(readFileSync(path.join(other, "data", "note"), "utf8"), "unrelated");
});
