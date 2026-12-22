import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import { ensureRclone, extractZip, findFile } from "./rclone.mjs";

const binName = process.platform === "win32" ? "rclone.exe" : "rclone";

test("windows extraction expands without -Force", () => {
  const calls = [];
  extractZip("archive.zip", "dest", {
    platform: "win32",
    spawn(command, args) {
      calls.push({ command, args });
      return { status: 0 };
    },
  });

  assert.equal(calls.length, 1);
  assert.equal(calls[0].command, "powershell");
  const command = calls[0].args.at(-1);
  assert.match(command, /ZipFile.*ExtractToDirectory/);
  assert.ok(
    !/Expand-Archive/.test(command),
    "the cmdlet's three-argument ExtractToDirectory binding is what Windows PowerShell 7 runners fail on",
  );
  assert.ok(!/-\s*Force\b/.test(command));
});

test("unix extraction hands the archive and destination to unzip", () => {
  const calls = [];
  extractZip("archive.zip", "dest", {
    platform: "linux",
    spawn(command, args) {
      calls.push({ command, args });
      return { status: 0 };
    },
  });

  assert.equal(calls[0].command, "unzip");
  assert.deepEqual(calls[0].args, ["-qq", "archive.zip", "-d", "dest"]);
});

test("a failed extraction is reported instead of ignoring the status", () => {
  assert.throws(
    () =>
      extractZip("archive.zip", "dest", {
        platform: "linux",
        spawn() {
          return { status: 1 };
        },
      }),
    /Failed to extract the rclone archive/,
  );
});

test("findFile looks through nested directories", () => {
  const root = mkdtempSync(path.join(tmpdir(), "rclone-fixture-"));
  const nested = path.join(root, "rclone-v1.75.2-windows-amd64");
  mkdirSync(nested, { recursive: true });
  const bin = path.join(nested, binName);
  writeFileSync(bin, "");

  assert.equal(findFile(root, binName), bin);
  assert.equal(findFile(root, "missing"), null);
});

test("ensureRclone reuses a cached binary without downloading", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "rclone-cache-"));
  const bin = path.join(dir, binName);
  writeFileSync(bin, "");

  let downloads = 0;
  const resolved = await ensureRclone(
    dir,
    async () => {
      downloads += 1;
    },
    () => {},
  );

  assert.equal(resolved, bin);
  assert.equal(downloads, 0);
});
