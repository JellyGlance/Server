// /stats/getLibraryItemsWithStats: bad input is rejected once, page sizes are capped, and the
// page count matches the rows actually returned. Runs the real router on a fake database.
const test = require("node:test");
const assert = require("node:assert/strict");

process.env.JWT_SECRET = process.env.JWT_SECRET || "test-secret";

const LIBRARY = "lib-movies";
const ITEMS = Array.from({ length: 1200 }, (_, i) => ({ Id: `item-${i}`, Name: `Movie ${i}`, ParentId: LIBRARY, times_played: i % 7 }));
let failNext = false;

function fakeClientQuery(sql, params = []) {
  if (failNext) {
    failNext = false;
    throw new Error("relation js_library_items_with_playcount_playtime is being refreshed");
  }
  const rows = ITEMS.filter((item) => item.ParentId === params[0]);
  if (/SELECT COUNT\(\*\)/i.test(sql)) return { rows: [{ count: rows.length }] };
  const limit = Number(sql.match(/LIMIT (\d+)/)[1]);
  const offset = Number(sql.match(/OFFSET (\d+)/)[1]);
  return { rows: rows.slice(offset, offset + limit) };
}

const dbPath = require.resolve("../db");
require.cache[dbPath] = {
  id: dbPath,
  filename: dbPath,
  loaded: true,
  exports: {
    query: async () => ({ rows: [] }),
    pool: {
      query: async () => ({ rows: [] }),
      connect: async () => ({ query: async (sql, params) => fakeClientQuery(sql, params), release() {} }),
    },
  },
};

const originalLog = console.log;
const originalError = console.error;
const express = require("express");
const statsRouter = require("../routes/stats");
const { DEFAULT_ROLE_PERMISSIONS } = require("../classes/role-permissions");

async function withServer(fn) {
  const app = express();
  app.use(express.json());
  app.use((req, res, next) => {
    req.user = { id: 1, username: "owner", authMode: "local", role: "Owner" };
    req.permissions = DEFAULT_ROLE_PERMISSIONS.Owner;
    next();
  });
  app.use("/stats", statsRouter);
  const server = app.listen(0);
  try {
    const { port } = server.address();
    await fn(async (query, body) => {
      const response = await fetch(`http://127.0.0.1:${port}/stats/getLibraryItemsWithStats${query}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(3000),
      });
      return { status: response.status, json: await response.json().catch(() => null) };
    });
  } finally {
    server.close();
  }
}

test("a missing library id gets one 400 and no query", async () => {
  await withServer(async (post) => {
    const { status, json } = await post("", {});
    assert.equal(status, 400);
    assert.deepEqual(json, { error: "Invalid Library Id" });
  });
});

test("an oversized page is capped at 500 and the page count says how many pages there are", async () => {
  await withServer(async (post) => {
    const { status, json } = await post("?size=100000&page=1", { libraryid: LIBRARY });
    assert.equal(status, 200);
    assert.equal(json.size, 500);
    assert.equal(json.results.length, 500);
    assert.equal(json.pages, 3);

    const last = await post("?size=100000&page=3", { libraryid: LIBRARY });
    assert.equal(last.json.results.length, 200);
  });
});

test("no size means the largest page, and the web's size=50 is unchanged", async () => {
  await withServer(async (post) => {
    const all = await post("", { libraryid: LIBRARY });
    assert.equal(all.json.size, 500);
    const web = await post("?size=50&page=2", { libraryid: LIBRARY });
    assert.equal(web.json.size, 50);
    assert.equal(web.json.pages, 24);
    assert.equal(web.json.results[0].Id, "item-50");
  });
});

test("a database error still gets an answer instead of leaving the request hanging", async () => {
  console.log = () => {};
  console.error = () => {};
  try {
    await withServer(async (post) => {
      failNext = true;
      const { status, json } = await post("?size=50", { libraryid: LIBRARY });
      assert.equal(status, 200);
      assert.deepEqual(json.results, []);
    });
  } finally {
    console.log = originalLog;
    console.error = originalError;
  }
});
