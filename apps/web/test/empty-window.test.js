import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { daysSince, lastPlayHint, suggestStatsWindow } from "../src/lib/empty-window.js";

describe("daysSince", () => {
  const now = new Date("2027-01-01T12:00:00Z").getTime();
  test("rounds to whole days and ignores bad dates", () => {
    assert.equal(daysSince("2026-12-01T12:00:00Z", now), 31);
    assert.equal(daysSince("2026-12-01T20:00:00Z", now), 31);
    assert.equal(daysSince("2027-01-01T11:00:00Z", now), 0);
    assert.equal(daysSince("not a date", now), null);
    assert.equal(daysSince(undefined, now), null);
  });
});

describe("suggestStatsWindow", () => {
  test("picks the smallest preset that covers the last play with calendar-day margin", () => {
    assert.equal(suggestStatsWindow(31), 90);
    assert.equal(suggestStatsWindow(5), 7);
    // 6 rounded days can be a play late on the day before the 7-day window starts at midnight.
    assert.equal(suggestStatsWindow(6), 30);
  });
  test("falls back to the exact span past every preset", () => {
    assert.equal(suggestStatsWindow(120), 122);
    assert.equal(suggestStatsWindow(null), null);
  });
});

describe("lastPlayHint", () => {
  test("reads naturally", () => {
    assert.equal(lastPlayHint(0), "The last play was today.");
    assert.equal(lastPlayHint(1), "The last play was yesterday.");
    assert.equal(lastPlayHint(31), "The last play was 31 days ago.");
    assert.equal(lastPlayHint(null), "");
  });
});
