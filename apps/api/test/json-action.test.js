// JSON POST twins of the plain-text action routes (utils/json-action.js).
const test = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const { jsonActionTwin } = require("../utils/json-action");

async function call(handler, body) {
  const app = express();
  app.use(express.json());
  app.post("/action", jsonActionTwin(handler));
  const server = app.listen(0);
  try {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/action`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body || {}),
    });
    return { status: response.status, body: await response.json() };
  } finally {
    server.close();
  }
}

test("a text success becomes { ok, message } and the body fills req.query", async () => {
  const result = await call((req, res) => res.send(`${req.query.task} started`), { task: "Backup" });
  assert.deepEqual(result, { status: 200, body: { ok: true, message: "Backup started" } });
});

test("a text failure keeps its status and becomes { ok: false, error }", async () => {
  const result = await call((req, res) => res.status(409).send("Already running"));
  assert.deepEqual(result, { status: 409, body: { ok: false, error: "Already running" } });
});

test("a long task that only answers when it finishes is answered at once with 202", async () => {
  let finish;
  const result = await call((req, res) => {
    finish = () => res.send("done much later");
  });
  assert.deepEqual(result, { status: 202, body: { ok: true, started: true } });
  assert.doesNotThrow(() => finish(), "the late reply is ignored");
});
