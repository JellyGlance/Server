// When the media server can't be reached, a sync stops before it deletes or archives anything.
// Before this, a failed request read as "no users" / "no items": a full sync emptied jf_users and
// could archive whole libraries after one network blip.
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");

const api = path.join(__dirname, "..");
function stub(relative, exports) {
  const file = require.resolve(path.join(api, relative));
  require.cache[file] = { id: file, filename: file, loaded: true, exports };
}

// ---- database: existing rows, and a record of every write ------------------------------------
const existing = { jf_users: ["user-1", "user-2"], jf_library_items: ["movie-1", "movie-2", "movie-3"] };
const writes = [];
stub("db.js", {
  query: async (sql) => {
    const table = Object.keys(existing).find((name) => sql.includes(name));
    return { rows: table ? existing[table].map((Id) => ({ Id })) : [] };
  },
  insertBulk: async (table, rows) => {
    writes.push({ op: "insert", table, count: rows.length });
    return { Result: "SUCCESS", message: "" };
  },
  deleteBulk: async (table, ids) => {
    writes.push({ op: "delete", table, ids });
    return { Result: "SUCCESS", message: "" };
  },
  updateSingleFieldBulk: async (table, ids, field, value) => {
    writes.push({ op: "update", table, field, value, ids });
    return { Result: "SUCCESS", message: "" };
  },
  refreshMaterializedView: async () => {},
  materializedViews: [],
});

// ---- task log -------------------------------------------------------------------------------
const logs = [];
stub("classes/logging.js", {
  insertLog: async () => {},
  updateLog: async (uuid, lines, state) => logs.push({ lines: lines.map((line) => line.Message), state }),
});
stub("ws.js", { sendUpdate: () => {} });
stub("classes/task-manager-singleton.js", class {});
stub("classes/task-scheduler-singleton.js", class {});
stub("classes/config.js", class {
  async getConfig() {
    return { state: 2, JF_HOST: "http://jellyfin.invalid", JF_API_KEY: "k", settings: { ExcludedLibraries: [] } };
  }
});

// ---- media server: each test sets how it behaves ---------------------------------------------
const { MediaServerError, toMediaServerError } = require("../classes/media-server-error");
const refused = () => toMediaServerError(Object.assign(new Error("connect ECONNREFUSED 192.168.0.155:443"), { code: "ECONNREFUSED" }), "users");
let fake = {};
stub("classes/api-loader.js", new Proxy({}, { get: (target, prop) => fake[prop] }));

const { fullSync, partialSync } = require("../routes/sync");

function reset(behaviour) {
  writes.length = 0;
  logs.length = 0;
  fake = behaviour;
}
const destructive = () => writes.filter((write) => write.op === "delete" || (write.op === "update" && write.field === "archived"));
const lastLog = () => logs[logs.length - 1];

test("an unreachable media server leaves users alone and says why", async () => {
  reset({
    getUsers: async () => {
      throw refused();
    },
    getLibraries: async () => [],
  });
  await fullSync("Manual");
  assert.deepEqual(destructive(), []);
  assert.equal(lastLog().state, "Failed");
  const message = lastLog().lines.at(-1);
  assert.match(message, /Sync stopped/);
  assert.match(message, /ECONNREFUSED/);
  assert.match(message, /Nothing was deleted or archived/);
});

test("an empty user list is not read as 'every user was removed'", async () => {
  reset({ getUsers: async () => [], getLibraries: async () => [] });
  await fullSync("Manual");
  assert.deepEqual(destructive(), []);
  assert.equal(lastLog().state, "Failed");
  assert.match(lastLog().lines.at(-1), /returned no users/);
});

test("a failure part-way through a library stops the sync before anything is archived", async () => {
  let page = 0;
  reset({
    getUsers: async () => [{ Id: "user-1", Name: "One" }, { Id: "user-2", Name: "Two" }],
    getLibraries: async () => [{ Id: "lib-1", Name: "Movies", CollectionType: "movies" }],
    getItemsFromParentId: async ({ strict }) => {
      assert.equal(strict, true, "sync asks for strict results");
      page += 1;
      if (page === 1) return [{ Id: "movie-1", Name: "One", Type: "Movie", MediaSources: [], BackdropImageTags: [] }];
      throw new MediaServerError("Couldn't load library items from the media server (HTTP 502 Bad Gateway)", { what: "library items", status: 502 });
    },
    getItemInfo: async () => [],
  });
  await fullSync("Manual");
  assert.deepEqual(destructive(), [], "movie-2 and movie-3 were not archived");
  assert.equal(lastLog().state, "Failed");
  assert.match(lastLog().lines.at(-1), /HTTP 502/);
});

test("the recently added sync stops the same way when the library list can't be loaded", async () => {
  reset({
    getLibraries: async () => {
      throw toMediaServerError(Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" }), "libraries");
    },
    getUsers: async () => {
      throw refused();
    },
  });
  await partialSync("Manual");
  assert.deepEqual(destructive(), []);
  assert.equal(lastLog().state, "Failed");
  assert.match(lastLog().lines.at(-1), /Sync stopped/);
});

test("a server that answers normally still syncs and removes users that are really gone", async () => {
  reset({
    getUsers: async () => [{ Id: "user-1", Name: "One" }],
    getLibraries: async () => [],
  });
  await fullSync("Manual");
  assert.deepEqual(
    writes.filter((write) => write.op === "delete"),
    [{ op: "delete", table: "jf_users", ids: ["user-2"] }]
  );
  assert.match(lastLog().lines.join("\n"), /No Libraries found to sync/);
});
