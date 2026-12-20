const test = require("node:test");
const assert = require("node:assert/strict");
const { timeLabel, withDateLabels } = require("../classes/widget-labels");

const NOW = new Date(2026, 11, 18, 12, 0, 0);

test("past times read as relative ages, older ones as a short date", () => {
  assert.equal(timeLabel(new Date(2026, 11, 18, 11, 59, 40), NOW), "just now");
  assert.equal(timeLabel(new Date(2026, 11, 18, 11, 48), NOW), "12m ago");
  assert.equal(timeLabel(new Date(2026, 11, 18, 9, 0), NOW), "3h ago");
  assert.equal(timeLabel(new Date(2026, 11, 15, 12, 0), NOW), "3d ago");
  assert.equal(timeLabel(new Date(2026, 10, 2, 12, 0), NOW), "Mon 2 Nov");
});

test("future times read as today, tomorrow or a date", () => {
  assert.equal(timeLabel(new Date(2026, 11, 18, 12, 20), NOW), "in 20m");
  assert.equal(timeLabel(new Date(2026, 11, 18, 21, 5), NOW), "Today 21:05");
  assert.equal(timeLabel(new Date(2026, 11, 19, 5, 0), NOW), "Tomorrow 05:00");
  assert.equal(timeLabel(new Date(2027, 0, 4, 5, 0), NOW), "Mon 4 Jan 2027");
});

test("missing or broken values give an empty label", () => {
  for (const value of [null, undefined, "", "soon"]) assert.equal(timeLabel(value, NOW), "");
});

test("withDateLabels adds siblings for known fields, deep, without touching the originals", () => {
  const at = new Date(2026, 11, 18, 11, 0).toISOString();
  const out = withDateLabels({ updatedAt: at, items: [{ playedAt: at, title: "x" }], nested: { lastAt: null } }, NOW);
  assert.equal(out.items[0].playedAt, at);
  assert.equal(out.items[0].playedAtLabel, "1h ago");
  assert.equal(out.nested.lastAtLabel, "");
  assert.equal("updatedAtLabel" in out, false);
});
