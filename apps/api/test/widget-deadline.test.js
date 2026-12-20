const test = require("node:test");
const assert = require("node:assert/strict");
const { withinDeadline } = require("../classes/command-center");

test("withinDeadline answers with the source when it is quick", async () => {
  assert.equal(await withinDeadline(Promise.resolve("live"), "fallback", 50), "live");
});

test("withinDeadline answers with the fallback when the source is slow", async () => {
  let finished = false;
  const slow = new Promise((resolve) => setTimeout(() => resolve((finished = true)), 120));
  const started = Date.now();
  assert.equal(await withinDeadline(slow, () => "fallback", 30), "fallback");
  assert.ok(Date.now() - started < 110);
  await slow;
  assert.equal(finished, true, "the slow lookup still completes to fill the cache");
});

test("withinDeadline does not surface a late rejection", async () => {
  const failing = new Promise((_, reject) => setTimeout(() => reject(new Error("late")), 40));
  assert.equal(await withinDeadline(failing, null, 10), null);
  await new Promise((resolve) => setTimeout(resolve, 60));
});
