/** The distribution marker identifies whose release/support destinations to use.
 * It never authorizes features, reads profiles or supplies account credentials. */
export type Distribution = "donutos" | "upstream" | "unknown";

export async function resolveDistribution(
  readNativeFlag: () => Promise<unknown>,
): Promise<Distribution> {
  try {
    const value = await readNativeFlag();
    return value === true
      ? "donutos"
      : value === false
        ? "upstream"
        : "unknown";
  } catch {
    return "unknown";
  }
}

const forkRepo = "https://github.com/maximalang/donutOS";
const upstreamRepo = "https://github.com/donutbrowser/donutbrowser";

export function aboutDestinations(distribution: Distribution) {
  if (distribution === "donutos") {
    return {
      repository: forkRepo,
      website: forkRepo,
      releases: `${forkRepo}/releases`,
    };
  }
  if (distribution === "upstream") {
    return {
      repository: upstreamRepo,
      website: "https://donutbrowser.com",
      releases: `${upstreamRepo}/releases`,
    };
  }
  return null; // No fallback to a different publisher when the bridge is unavailable.
}

export function releaseNotes(
  distribution: Distribution,
  version: string,
): string | null {
  const links = aboutDestinations(distribution);
  if (!links) return null;
  // Our labels free-N are CI run numbers, NOT the embedded upstream-compatible semver.
  if (distribution === "donutos" || !/^v?\d+\.\d+\.\d+$/.test(version))
    return links.releases;
  return `${links.releases}/tag/v${version.replace(/^v/, "")}`;
}

/** An explicit click, zero report data, no cross-publisher fallback. */
export function openOwnIssues(
  openExternal: (url: string) => Promise<void>,
): Promise<void> {
  return openExternal(`${forkRepo}/issues`);
}
