// Live sessions by role: admins get everything, other accounts only their own sessions without
// network/device details. Covers the "sessions" socket event, /proxy/getSessions and the
// Now Playing widget.
const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const path = require("node:path");

process.env.JWT_SECRET = process.env.JWT_SECRET || "test-secret";

const ALICE = "a1a1a1a1-a1a1-a1a1-a1a1-a1a1a1a1a1a1";
const BOB = "b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2";
const SESSIONS = [
  { Id: "s1", UserId: ALICE, UserName: "Alice", DeviceId: "dev-a", DeviceName: "Living Room TV", Client: "Jellyfin Android TV", RemoteEndPoint: "81.2.69.160", Capabilities: { SupportsMediaControl: true }, NowPlayingItem: { Name: "Slow Horses", Type: "Episode" } },
  { Id: "s2", UserId: BOB, UserName: "Bob", DeviceId: "dev-b", DeviceName: "Bob's Phone", Client: "Jellyfin Mobile", RemoteEndPoint: "86.10.1.20", Capabilities: { SupportsMediaControl: true }, NowPlayingItem: { Name: "Dune: Part Two", Type: "Movie" } },
  { Id: "s3", UserId: BOB, UserName: "Bob", DeviceId: "dev-c", DeviceName: "Bob's Laptop", Client: "Jellyfin Web", RemoteEndPoint: "86.10.1.20" },
];

// No database for these routes.
const dbPath = require.resolve(path.join(__dirname, "..", "db"));
const fakeDb = { query: async () => ({ rows: [] }), connect: async () => ({ query: async () => ({ rows: [] }), release() {} }) };
require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: { ...fakeDb, pool: fakeDb } };

// Stub the media-server client before the routes load it.
const apiLoaderPath = require.resolve(path.join(__dirname, "..", "classes", "api-loader"));
const fakeApi = { getSessions: async () => SESSIONS.map((s) => ({ ...s })) };
require.cache[apiLoaderPath] = { id: apiLoaderPath, filename: apiLoaderPath, loaded: true, exports: fakeApi };

const jwt = require("jsonwebtoken");
const express = require("express");
const { io: connect } = require("socket.io-client");
const { DEFAULT_ROLE_PERMISSIONS } = require("../classes/role-permissions");
const { visibleSessions, REDACTED_SESSION_FIELDS } = require("../classes/session-visibility");

const CALLERS = {
  owner: { user: { id: 1, username: "owner", authMode: "local", role: "Owner" }, permissions: DEFAULT_ROLE_PERMISSIONS.Owner },
  admin: { user: { id: ALICE, authMode: "quick-connect", role: "Admin", jellyfinUser: { id: ALICE, isAdministrator: true } }, permissions: DEFAULT_ROLE_PERMISSIONS.Admin },
  viewer: { user: { id: BOB, authMode: "quick-connect", role: "Viewer", jellyfinUser: { id: BOB } }, permissions: DEFAULT_ROLE_PERMISSIONS.Viewer },
  oidcViewer: { user: { id: "x", authMode: "oidc", role: "Viewer", jellyfinUser: { id: BOB } }, permissions: DEFAULT_ROLE_PERMISSIONS.Viewer },
  localViewer: { user: { id: 7, username: "kid", authMode: "local", role: "Viewer" }, permissions: DEFAULT_ROLE_PERMISSIONS.Viewer },
  apiKey: { user: undefined, permissions: DEFAULT_ROLE_PERMISSIONS.Owner },
};

test("admins, owners and API keys see every session unchanged", () => {
  for (const name of ["owner", "admin", "apiKey"]) {
    assert.deepEqual(visibleSessions(CALLERS[name], SESSIONS), SESSIONS, name);
  }
  assert.deepEqual(visibleSessions({ internal: true }, SESSIONS), SESSIONS);
});

test("a viewer sees only their own sessions, without IP, device id or capabilities", () => {
  for (const name of ["viewer", "oidcViewer"]) {
    const seen = visibleSessions(CALLERS[name], SESSIONS);
    assert.deepEqual(seen.map((s) => s.Id), ["s2", "s3"], name);
    for (const session of seen) {
      for (const field of REDACTED_SESSION_FIELDS) assert.equal(field in session, false, `${name} ${field}`);
      assert.equal(session.UserName, "Bob");
      assert.ok(session.DeviceName);
    }
  }
  assert.equal(SESSIONS[1].RemoteEndPoint, "86.10.1.20", "the original list is not modified");
});

test("an account with no linked media-server user sees no sessions", () => {
  assert.deepEqual(visibleSessions(CALLERS.localViewer, SESSIONS), []);
  assert.deepEqual(visibleSessions(undefined, SESSIONS), []);
});

async function withHttp(caller, fn) {
  const app = express();
  app.use((req, res, next) => {
    req.user = caller.user;
    req.permissions = caller.permissions;
    next();
  });
  app.use("/proxy", require("../routes/proxy"));
  app.use("/api", require("../routes/command-center"));
  const server = app.listen(0);
  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    await fn(async (route) => (await fetch(base + route)).json());
  } finally {
    server.close();
  }
}

test("/proxy/getSessions follows the same rules", async () => {
  await withHttp(CALLERS.admin, async (get) => {
    const sessions = await get("/proxy/getSessions");
    assert.deepEqual(sessions.map((s) => s.Id), ["s1", "s2", "s3"]);
    assert.equal(sessions[0].RemoteEndPoint, "81.2.69.160");
  });
  await withHttp(CALLERS.viewer, async (get) => {
    const sessions = await get("/proxy/getSessions");
    assert.deepEqual(sessions.map((s) => s.Id), ["s2", "s3"]);
    assert.equal(sessions.some((s) => "RemoteEndPoint" in s), false);
  });
});

test("the Now Playing widget only counts what the caller may see", async () => {
  await withHttp(CALLERS.apiKey, async (get) => {
    const widget = await get("/api/widgets/nowplaying");
    assert.equal(widget.playing, 2);
  });
  await withHttp(CALLERS.viewer, async (get) => {
    const widget = await get("/api/widgets/nowplaying");
    assert.equal(widget.playing, 1);
    assert.deepEqual(widget.items.map((i) => i.viewer), ["Bob"]);
  });
  await withHttp(CALLERS.localViewer, async (get) => {
    const widget = await get("/api/widgets/nowplaying");
    assert.equal(widget.playing, 0);
  });
});

test("the sessions socket event is tailored per connection", async () => {
  const { setupWebSocketServer, sendUpdate, closeWebSocketServer } = require("../ws");
  const server = http.createServer();
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${server.address().port}`;
  const byId = { [String(CALLERS.admin.user.id)]: CALLERS.admin, [String(CALLERS.viewer.user.id)]: CALLERS.viewer, "7": CALLERS.localViewer };
  setupWebSocketServer(server, "", { internalUrl: url, resolveAccess: async (user) => byId[String(user.id)] });

  const sockets = [];
  const open = (caller) =>
    new Promise((resolve, reject) => {
      const token = jwt.sign({ user: caller.user }, process.env.JWT_SECRET, { algorithm: "HS256" });
      const socket = connect(url, { auth: { token }, transports: ["websocket"], reconnection: false, forceNew: true });
      sockets.push(socket);
      socket.on("connect", () => resolve(socket));
      socket.on("connect_error", reject);
    });
  const next = (socket) => new Promise((resolve) => socket.once("sessions", resolve));

  try {
    const [admin, viewer, local] = await Promise.all([open(CALLERS.admin), open(CALLERS.viewer), open(CALLERS.localViewer)]);
    const received = Promise.all([next(admin), next(viewer), next(local)]);
    await sendUpdate("sessions", SESSIONS);
    const [forAdmin, forViewer, forLocal] = await received;
    assert.deepEqual(forAdmin.map((s) => s.Id), ["s1", "s2", "s3"]);
    assert.equal(forAdmin[0].RemoteEndPoint, "81.2.69.160");
    assert.deepEqual(forViewer.map((s) => s.Id), ["s2", "s3"]);
    assert.equal(forViewer.some((s) => "RemoteEndPoint" in s || "DeviceId" in s), false);
    assert.deepEqual(forLocal, []);
  } finally {
    sockets.forEach((s) => s.close());
    await closeWebSocketServer();
    await new Promise((resolve) => server.close(resolve));
  }
});
