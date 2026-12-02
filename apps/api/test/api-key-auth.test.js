// x-api-token answers: a server with no keys and a wrong key are both 401s with their own code,
// so the companion app and widget dashboards can tell "not signed in" from "not allowed" (403).
const test = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const { checkApiKey } = require("../utils/api-key-auth");

const KEYS = [
  { name: "Homepage", key: "widgets-key", scope: "widgets" },
  { name: "Phone", key: "full-key", scope: "full" },
];

test("no saved keys is a 401 that says so, not a 404", () => {
  for (const saved of [null, undefined, [], {}, [{ name: "blank", key: "" }]]) {
    const result = checkApiKey(saved, "anything");
    assert.equal(result.ok, false);
    assert.equal(result.status, 401);
    assert.equal(result.body.code, "no_api_keys");
    assert.match(result.body.message, /No API keys are configured/);
  }
});

test("a wrong key is a 401 invalid_api_key, not a 403", () => {
  const result = checkApiKey(KEYS, "nope");
  assert.deepEqual(result, { ok: false, status: 401, body: { message: "Invalid API key", code: "invalid_api_key" } });
});

test("a saved key matches and keeps its scope", () => {
  const result = checkApiKey(KEYS, "widgets-key");
  assert.equal(result.ok, true);
  assert.equal(result.match.scope, "widgets");
});

test("over HTTP the three cases answer 401, 401 and 200", async () => {
  let saved = [];
  const app = express();
  app.get("/api/widgets", (req, res) => {
    const checked = checkApiKey(saved, req.headers["x-api-token"]);
    if (!checked.ok) return res.status(checked.status).json(checked.body);
    res.json({ ok: true, scope: checked.match.scope });
  });
  const server = app.listen(0);
  try {
    const url = `http://127.0.0.1:${server.address().port}/api/widgets`;
    const call = async (key) => {
      const response = await fetch(url, { headers: { "x-api-token": key } });
      return { status: response.status, body: await response.json() };
    };
    assert.equal((await call("full-key")).status, 401);
    saved = KEYS;
    const wrong = await call("nope");
    assert.equal(wrong.status, 401);
    assert.equal(wrong.body.code, "invalid_api_key");
    const right = await call("full-key");
    assert.equal(right.status, 200);
    assert.equal(right.body.scope, "full");
  } finally {
    server.close();
  }
});
