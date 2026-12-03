const test = require("node:test");
const assert = require("node:assert/strict");

const { statusTransitions } = require("../classes/status-page");

test("an app is reported down after two failed checks, and back on the next good one", () => {
  // Newest check first.
  assert.deepEqual(statusTransitions({ a: [false, true, true] }), [], "one missed check is not an outage");
  assert.deepEqual(statusTransitions({ a: [false, false, true] }), [{ target: "a", kind: "down" }]);
  assert.deepEqual(statusTransitions({ a: [false, false, false] }), [], "still down: no repeat");
  assert.deepEqual(statusTransitions({ a: [true, false, false] }), [{ target: "a", kind: "up" }]);
  assert.deepEqual(statusTransitions({ a: [true, false, true] }), [], "a blip that never alerted does not send 'back'");
  assert.deepEqual(statusTransitions({ a: [false, false] }), [], "down since the first checks: no history of being up");
});

test("apps that change together are one message", () => {
  const { outageMessage } = require("../classes/status-page");
  assert.equal(outageMessage("down", ["Sonarr"]), "Sonarr is unreachable.");
  assert.equal(outageMessage("down", ["Sonarr", "Radarr", "Tdarr"]), "3 apps are unreachable: Sonarr, Radarr and Tdarr.");
  assert.equal(outageMessage("up", ["Sonarr", "Radarr"]), "2 apps are back: Sonarr and Radarr.");
});
