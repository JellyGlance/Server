// Opt-in list format (classes/list-envelope.js).
const test = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const { listEnvelope, toEnvelope } = require("../classes/list-envelope");

test("pages are worked out from page and pageSize", () => {
  const list = Array.from({ length: 7 }, (_, index) => index);
  assert.deepEqual(toEnvelope(list, { page: "2", pageSize: "3" }), { items: [3, 4, 5], total: 7, page: 2, pageSize: 3, pages: 3 });
  assert.deepEqual(toEnvelope(list, {}), { items: list, total: 7, page: 1, pageSize: 7, pages: 1 });
  assert.equal(toEnvelope(list, { page: "99", pageSize: "3" }).page, 3, "a page past the end shows the last one");
  assert.deepEqual(toEnvelope([], {}), { items: [], total: 0, page: 1, pageSize: 1, pages: 1 });
});

test("only clients that ask get the envelope", async () => {
  const app = express();
  app.use(listEnvelope);
  app.get("/array", (req, res) => res.json([1, 2, 3]));
  app.get("/results", (req, res) => res.send({ results: [1, 2], extra: true }));
  app.get("/object", (req, res) => res.json({ libraries: [] }));
  const server = app.listen(0);
  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    const get = async (route, headers = {}) => (await fetch(base + route, { headers })).json();
    const envelope = { "X-List-Format": "envelope" };
    assert.deepEqual(await get("/array"), [1, 2, 3]);
    assert.deepEqual(await get("/array", envelope), { items: [1, 2, 3], total: 3, page: 1, pageSize: 3, pages: 1 });
    assert.deepEqual(await get("/array?listFormat=envelope&pageSize=2&page=2"), { items: [3], total: 3, page: 2, pageSize: 2, pages: 2 });
    assert.deepEqual(await get("/results", envelope), { extra: true, items: [1, 2], total: 2, page: 1, pageSize: 2, pages: 1 });
    assert.deepEqual(await get("/object", envelope), { libraries: [] });
  } finally {
    server.close();
  }
});
