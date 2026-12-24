// An empty answer after a failed database query becomes a 503 (classes/request-context.js).
const test = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const { guardEmptyAfterDbFailure, markDbFailure, requestContext } = require("../classes/request-context");

async function get(handler) {
  const app = express();
  app.use(requestContext, guardEmptyAfterDbFailure);
  app.get("/x", handler);
  const server = app.listen(0);
  try {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/x`);
    return { status: response.status, text: await response.text() };
  } finally {
    server.close();
  }
}

test("rows from a failed query (undefined) answer 503", async () => {
  const result = await get(async (req, res) => {
    await new Promise((resolve) => setTimeout(resolve, 5));
    markDbFailure();
    const { rows } = [];
    res.send(rows);
  });
  assert.equal(result.status, 503);
  assert.match(result.text, /UNAVAILABLE/);
});

test("an empty answer without a failed query is left alone", async () => {
  assert.equal((await get((req, res) => res.send())).status, 200);
});

test("a real answer after a failed optional query is left alone", async () => {
  const result = await get((req, res) => {
    markDbFailure();
    res.send([]);
  });
  assert.deepEqual(result, { status: 200, text: "[]" });
});
