// Boots the whole demo server (demo/run.js) and checks the companion app's contract against it:
// every GET route the app calls answers 2xx with data, and changes are refused as READ_ONLY_DEMO.
// Needs Docker (or POSTGRES_* with a database name containing "demo"). Skipped unless JG_DEMO_TEST=1.
const test = require("node:test");
const assert = require("node:assert/strict");
const { COMPANION_ROUTES, parseRoute } = require("../classes/companion-routes");

const enabled = process.env.JG_DEMO_TEST === "1";
// Lists that are empty on a fresh install by design.
const EMPTY_BY_DESIGN = new Set(["/tautulli/unmatched", "/webhooks/delivery-history"]);
// Routes that start work, and the Arr artwork proxy (it needs an Arr instance).
const SKIP = /\/(startTask|stopTask|beginSync|beginBackup)$|\/Arr\/Images\//;

test("the demo server serves every companion GET route and refuses changes", { skip: !enabled, timeout: 600000 }, async () => {
  const { startDemo } = require("../demo/run");
  const port = 39456;
  const demo = await startDemo({ port, upstreamPort: 39457, dbPort: 55441, quietServer: true, log: () => {} });
  try {
    const base = demo.url;
    const { token } = await (await fetch(`${base}/auth/login`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...demo.login, client: "app" }) })).json();
    assert.ok(token, "the demo login works");
    const headers = { Authorization: `Bearer ${token}`, "X-Client": "companion/test" };
    const { fixtures } = demo;
    const sample = { id: fixtures.movies[0].Id, userId: fixtures.users[0].id, requestId: String(fixtures.requests[0].id), name: "backup_demo-library.json", instanceId: "demo-seerr", issueId: "31" };
    const queries = {
      "/api/requests/media-detail": "?sourceId=demo-seerr&mediaType=movie&mediaId=900001",
      "/api/requests/recommendations": "?sourceId=demo-seerr&mediaType=movie&mediaId=900001",
      "/api/requests/person": `?sourceId=demo-seerr&personId=${fixtures.people[0].id}`,
      "/api/requests/search": "?query=lantern",
      "/api/requests/trailer": "?sourceId=demo-seerr&mediaType=movie&mediaId=900001",
      "/api/requests/options": "?sourceId=demo-seerr&mediaType=movie",
      "/api/requests/discover/row": "?key=trending&sourceId=demo-seerr",
      "/api/requests/:requestId/detail": "?sourceId=demo-seerr",
      "/api/getHistory": "?size=10&page=1",
      "/proxy/Items/Images/Primary": `?id=${fixtures.movies[0].Id}`,
      "/proxy/Items/Images/Backdrop": `?id=${fixtures.movies[0].Id}`,
      "/proxy/Users/Images/Primary": `?id=${fixtures.users[0].id}`,
    };

    const failures = [];
    for (const entry of COMPANION_ROUTES) {
      const { method, path } = parseRoute(entry);
      if (method !== "GET" || SKIP.test(path)) continue;
      const url = path.replace(/:([A-Za-z]+)/g, (_, key) => sample[key] || "x") + (queries[path] || "");
      const response = await fetch(base + url, { headers });
      const type = response.headers.get("content-type") || "";
      let empty;
      if (type.includes("json")) {
        const body = await response.json().catch(() => null);
        empty = body == null || (Array.isArray(body) ? body.length === 0 : Object.keys(body).length === 0);
      } else {
        empty = (await response.arrayBuffer()).byteLength === 0;
      }
      if (response.status >= 300 || (empty && !EMPTY_BY_DESIGN.has(path))) failures.push(`${response.status}${empty ? " empty" : ""} GET ${url}`);
    }
    assert.deepEqual(failures, [], "every companion GET route answers with data");

    const config = await (await fetch(`${base}/api/getconfig`, { headers })).json();
    assert.ok(config.capabilities.features.includes("loginSessions"));

    for (const [method, path, body] of [
      ["POST", "/api/startTask", { task: "JellyfinSync" }],
      ["POST", "/api/requests/media", { mediaType: "movie", mediaId: 900001 }],
      ["DELETE", "/api/keys", { key: "x" }],
      ["PUT", "/api/requests/rules", {}],
      ["GET", "/sync/beginSync"],
    ]) {
      const response = await fetch(base + path, { method, headers: { ...headers, "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
      assert.equal(response.status, 403, `${method} ${path}`);
      assert.equal((await response.json()).code, "READ_ONLY_DEMO", `${method} ${path}`);
    }
  } finally {
    await demo.stop();
    await require("../db").pool.end().catch(() => {});
  }
});
