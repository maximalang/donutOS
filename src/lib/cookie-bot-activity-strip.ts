/**
 * The status strip above the Cookie Bot activity table.
 *
 * The strip reports the *remote session stream*, which only exists in a cloud
 * build. A local build warms profiles on this machine and has no cloud session
 * to stream by design, so the stream's state is not evidence about the product
 * there: with the stream never connecting, "reconnecting" would be a permanent
 * false alarm over a table that is working fine.
 *
 * So the strip is derived from what is actually happening — live sessions, or a
 * local run in the table — and the local build never selects the cloud copy.
 * The keys are returned rather than embedded so the choice is testable without
 * rendering the tree.
 */

export type ActivityBannerKey =
  | "cookieBot.live.idle"
  | "cookieBot.live.streamOffline"
  | "cookieBot.live.streamOfflineDetail";

export interface ActivityBanner {
  /** Status line, or null when there is nothing to announce. */
  key: ActivityBannerKey | null;
  /** Explanation under it, or null. */
  detailKey: ActivityBannerKey | null;
}

export interface ActivityBannerInput {
  /** The build warms profiles on this machine; there is no remote session. */
  localBuild: boolean;
  /** Remote sessions that have not closed yet. */
  liveCount: number;
  /** Whether the remote session stream is currently delivering. */
  streamConnected: boolean;
  /** Local runs in progress, which the table shows with their counters. */
  activeRunCount: number;
}

export function activityBanner({
  localBuild,
  liveCount,
  streamConnected,
  activeRunCount,
}: ActivityBannerInput): ActivityBanner {
  if (localBuild) {
    // Local warming is intentionally not backed by a remote session stream.
    // The local run row and its counters are the progress signal instead.
    return activeRunCount > 0
      ? { key: null, detailKey: null }
      : { key: "cookieBot.live.idle", detailKey: null };
  }

  if (liveCount > 0) {
    // Cloud live rows remain visible even when the stream has disconnected;
    // the caveat is meaningful here because their progress may be stale.
    return streamConnected
      ? { key: null, detailKey: null }
      : { key: null, detailKey: "cookieBot.live.streamOfflineDetail" };
  }

  return streamConnected
    ? { key: "cookieBot.live.idle", detailKey: null }
    : {
        key: "cookieBot.live.streamOffline",
        detailKey: "cookieBot.live.streamOfflineDetail",
      };
}
