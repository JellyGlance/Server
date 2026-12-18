import { describe, test } from "node:test";
import assert from "node:assert/strict";

import { isStaleSync, syncLight } from "../src/lib/sync-freshness.js";

describe("sync freshness", () => {
  const now = Date.parse("2026-12-03T12:00:00Z");

  test("recent syncs are fresh, old, missing or broken ones are stale", () => {
    assert.equal(isStaleSync("2026-12-03T11:30:00Z", { now }), false);
    assert.equal(isStaleSync("2026-12-03T10:00:00Z", { now }), true);
    assert.equal(isStaleSync(null, { now }), true);
    assert.equal(isStaleSync("not a date", { now }), true);
  });

  test("a failed app is never shown as stale or connected", () => {
    assert.equal(syncLight({ connected: false, stale: false }), "is-disconnected");
    assert.equal(syncLight({ connected: true, stale: true }), "is-stale");
    assert.equal(syncLight({ connected: true, stale: false }), "is-connected");
  });
});
