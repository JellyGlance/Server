// Machine-readable codes on JSON error responses (classes/error-codes.js).
const test = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const { attachErrorCodes, errorCodeFor } = require("../classes/error-codes");

test("codes are worked out from the status and the text", () => {
  assert.equal(errorCodeFor(401, { message: "Invalid token" }), "AUTH_INVALID");
  assert.equal(errorCodeFor(401, { message: "This session was signed out" }), "SESSION_REVOKED");
  assert.equal(errorCodeFor(403, { message: "This account is disabled in JellyGlance" }), "ACCOUNT_DISABLED");
  assert.equal(errorCodeFor(403, { error: "Read-only demo: Seerr changes are blocked.", readOnly: true }), "READ_ONLY_DEMO");
  assert.equal(errorCodeFor(403, { message: "Permission required: settings" }), "FORBIDDEN");
  assert.equal(errorCodeFor(429, { message: "Too many requests. Try again shortly." }), "RATE_LIMITED");
  assert.equal(errorCodeFor(503, { error: "Seerr recommendations failed" }), "SEERR_UNAVAILABLE");
  assert.equal(errorCodeFor(502, { errorMessage: "Unable to reach the media server to sign in" }), "JELLYFIN_UNREACHABLE");
  assert.equal(errorCodeFor(503, { error: "Request failed" }), "UNAVAILABLE");
  assert.equal(errorCodeFor(404, { error: "Session not found" }), "NOT_FOUND");
  assert.equal(errorCodeFor(400, { error: "userKey is required" }), "BAD_REQUEST");
});

test("error responses get a code; successes, arrays and routes' own codes are left alone", async () => {
  const app = express();
  app.use(attachErrorCodes);
  app.get("/fail", (req, res) => res.status(401).json({ message: "Invalid token" }));
  app.get("/sent", (req, res) => res.status(403).send({ error: "Read-only demo: blocked", readOnly: true }));
  app.get("/own", (req, res) => res.status(401).json({ message: "Invalid token", code: "SESSION_EXPIRED" }));
  app.get("/ok", (req, res) => res.json({ fine: true }));
  app.get("/list", (req, res) => res.status(500).json([]));
  const server = app.listen(0);
  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    const read = async (route) => (await fetch(base + route)).json();
    assert.deepEqual(await read("/fail"), { message: "Invalid token", code: "AUTH_INVALID" });
    assert.equal((await read("/sent")).code, "READ_ONLY_DEMO");
    assert.equal((await read("/own")).code, "SESSION_EXPIRED");
    assert.deepEqual(await read("/ok"), { fine: true });
    assert.deepEqual(await read("/list"), []);
  } finally {
    server.close();
  }
});
