import assert from "node:assert/strict";
import test from "node:test";
import { activityBanner } from "./cookie-bot-activity-strip.ts";

test("local activity never reports the intentionally absent remote stream", () => {
  assert.deepEqual(
    activityBanner({
      localBuild: true,
      liveCount: 0,
      streamConnected: false,
      activeRunCount: 0,
    }),
    { key: "cookieBot.live.idle", detailKey: null },
  );
  assert.deepEqual(
    activityBanner({
      localBuild: true,
      liveCount: 0,
      streamConnected: false,
      activeRunCount: 1,
    }),
    { key: null, detailKey: null },
  );
});

test("cloud activity keeps the real stream-offline warning", () => {
  assert.deepEqual(
    activityBanner({
      localBuild: false,
      liveCount: 0,
      streamConnected: false,
      activeRunCount: 0,
    }),
    {
      key: "cookieBot.live.streamOffline",
      detailKey: "cookieBot.live.streamOfflineDetail",
    },
  );
  assert.deepEqual(
    activityBanner({
      localBuild: false,
      liveCount: 1,
      streamConnected: false,
      activeRunCount: 1,
    }),
    { key: null, detailKey: "cookieBot.live.streamOfflineDetail" },
  );
});
