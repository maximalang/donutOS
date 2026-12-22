// rclone's S3 server, the storage under both sync test harnesses
// (scripts/sync-test-harness.mjs and e2e/run.mjs).
//
// MinIO used to play this part, but MinIO withdrew its community binaries and
// every dl.min.io path now answers 410. rclone still publishes a single binary
// per platform, and `rclone serve s3` speaks enough of the API for these tests:
// path-style addressing, a static key pair, and bucket creation (a bucket is a
// directory under the served root). It has no health endpoint, so wait for its
// port to accept connections.

import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  renameSync,
  rmSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";

// Pinned so a fresh rclone release cannot change what CI runs underneath us.
export const RCLONE_VERSION = "v1.75.2";

function rcloneAsset() {
  const platform = os.platform();
  const arch = os.arch() === "arm64" ? "arm64" : "amd64";
  if (platform === "darwin") return `rclone-${RCLONE_VERSION}-osx-${arch}`;
  if (platform === "linux") return `rclone-${RCLONE_VERSION}-linux-${arch}`;
  if (platform === "win32") return `rclone-${RCLONE_VERSION}-windows-amd64`;
  throw new Error(`Unsupported platform: ${platform}-${os.arch()}`);
}

// Find the binary anywhere in an extracted tree: rclone's zips keep a
// per-platform top-level directory, and the layout is not worth pinning.
export function findFile(root, fileName) {
  const stack = [root];
  while (stack.length > 0) {
    const dir = stack.pop();
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) stack.push(full);
      else if (entry.name === fileName) return full;
    }
  }
  return null;
}

// Extract into a directory the caller owns and knows is empty. The cache
// can hold a previous partial extraction, and ExtractToDirectory refuses to
// overwrite files; a fresh tree sidesteps both. Going through ZipFile rather
// than Expand-Archive also avoids the cmdlet's three-argument
// ExtractToDirectory call, which Windows PowerShell 7 runners fail to bind.
export function extractZip(
  archive,
  destinationDir,
  { spawn = spawnSync, platform = os.platform() } = {},
) {
  const result =
    platform === "win32"
      ? spawn(
          "powershell",
          [
            "-NoProfile",
            "-NonInteractive",
            "-Command",
            "Add-Type -AssemblyName System.IO.Compression.FileSystem; [System.IO.Compression.ZipFile]::ExtractToDirectory($env:DONUT_RCLONE_ARCHIVE, $env:DONUT_RCLONE_DESTINATION)",
          ],
          {
            stdio: "inherit",
            env: {
              ...process.env,
              DONUT_RCLONE_ARCHIVE: archive,
              DONUT_RCLONE_DESTINATION: destinationDir,
            },
          },
        )
      : spawn("unzip", ["-qq", archive, "-d", destinationDir], {
          stdio: "inherit",
        });
  if (result.status !== 0) {
    throw new Error("Failed to extract the rclone archive");
  }
}

/**
 * The rclone binary cached in `cacheDir`, fetched with `download(url, dest)`
 * the first time.
 */
export async function ensureRclone(cacheDir, download, log) {
  const isWindows = os.platform() === "win32";
  const binName = isWindows ? "rclone.exe" : "rclone";
  const bin = path.join(cacheDir, binName);
  if (existsSync(bin)) {
    return bin;
  }

  log("Downloading rclone binary...");
  mkdirSync(cacheDir, { recursive: true });
  const asset = rcloneAsset();
  const archive = path.join(cacheDir, `${asset}.zip`);
  await download(
    `https://github.com/rclone/rclone/releases/download/${RCLONE_VERSION}/${asset}.zip`,
    archive,
  );

  // Extract into a fresh staging directory and lift the binary out. The
  // cache can hold a previous partial extraction, and ExtractToDirectory
  // refuses to overwrite files; a fresh tree sidesteps both that and the
  // PowerShell 7 Expand-Archive -Force overload bug.
  const staging = path.join(
    cacheDir,
    `.rclone-extract-${process.pid}-${Date.now()}`,
  );
  mkdirSync(staging, { recursive: true });
  try {
    extractZip(archive, staging);
    const stagedBin = findFile(staging, binName);
    if (!stagedBin) {
      throw new Error(`rclone archive did not contain ${binName}`);
    }
    renameSync(stagedBin, bin);
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }

  if (!existsSync(bin)) {
    throw new Error(`rclone archive did not contain ${binName}`);
  }
  if (!isWindows) {
    chmodSync(bin, 0o755);
  }
  log("rclone binary downloaded");
  return bin;
}

/** Arguments for `rclone serve s3` over `dataDir` at `address` (host:port). */
export function serveS3Args({ dataDir, address, accessKey, secretKey }) {
  return [
    "serve",
    "s3",
    dataDir,
    "--addr",
    address,
    "--auth-key",
    `${accessKey},${secretKey}`,
    "--force-path-style",
    "--vfs-cache-mode",
    "writes",
  ];
}
