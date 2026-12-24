// Server capabilities sent to clients on /api/getconfig (classes/capabilities.js).
const test = require("node:test");
const assert = require("node:assert/strict");
const { capabilities, API_VERSION } = require("../classes/capabilities");

test("capabilities name the version, API version and unique features", () => {
  const result = capabilities();
  assert.equal(result.version, require("../package.json").version);
  assert.equal(result.apiVersion, API_VERSION);
  assert.ok(Number.isInteger(result.apiVersion));
  assert.equal(new Set(result.features).size, result.features.length);
  for (const feature of ["loginSessions", "errorCodes", "actionPosts", "listEnvelope", "isoDates"]) assert.ok(result.features.includes(feature), feature);
});
