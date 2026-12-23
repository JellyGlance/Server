// Socket.IO handshake and relay rules in ws.js, against a real socket server on a random port.
const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");

process.env.JWT_SECRET = process.env.JWT_SECRET || "test-secret";
const path = require("node:path");
const jwt = require("jsonwebtoken");
const { io: connect } = require("socket.io-client");

// Sign-in sessions without a database: the sids in revokedSids have been signed out.
const revokedSids = new Set(["revoked-sid"]);
const authSessionsPath = require.resolve(path.join(__dirname, "..", "classes", "auth-sessions"));
require.cache[authSessionsPath] = {
  id: authSessionsPath,
  filename: authSessionsPath,
  loaded: true,
  exports: { checkClaims: async (claims) => (revokedSids.has(claims?.sid) ? { ok: false, reason: "revoked" } : { ok: true, sid: claims?.sid }) },
};
const { setupWebSocketServer, closeWebSocketServer } = require("../ws");

const SECRET = process.env.JWT_SECRET;
const VIEWER = { id: "viewer-1", username: "viewer", authMode: "local" };
const DISABLED = { id: "disabled-1", username: "gone", authMode: "local" };
const BROKEN = { id: "broken-1", username: "broken", authMode: "local" };
const CHANGING = { id: "changing-1", username: "changing", authMode: "local" };
// The role the CHANGING account has right now; tests change it while a socket stays open.
const changingAccess = { role: "Admin" };

async function resolveAccess(user) {
  if (user.id === BROKEN.id) throw new Error("database down");
  if (user.id === CHANGING.id) {
    if (changingAccess.role === "Disabled") return { user: { ...user, role: "Disabled" }, permissions: { dashboard: false } };
    const admin = changingAccess.role === "Admin";
    return { user: { ...user, role: changingAccess.role }, permissions: { dashboard: true, users: admin } };
  }
  if (user.id === DISABLED.id) return { user: { ...user, role: "Disabled" }, permissions: { dashboard: false } };
  return { user: { ...user, role: "Viewer" }, permissions: { dashboard: true, users: false } };
}

let server;
let url;
const sockets = [];

test.before(async () => {
  server = http.createServer();
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  url = `http://127.0.0.1:${server.address().port}`;
  // Recheck access on every push so role changes show up at once in these tests.
  setupWebSocketServer(server, "", { resolveAccess, internalUrl: url, accessRecheckMs: 0 });
});

test.after(async () => {
  sockets.forEach((s) => s.close());
  await closeWebSocketServer();
  await new Promise((resolve) => server.close(resolve));
});

function open(token) {
  const socket = connect(url, { auth: token === undefined ? {} : { token }, transports: ["websocket"], reconnection: false, forceNew: true });
  sockets.push(socket);
  return new Promise((resolve) => {
    socket.on("connect", () => resolve({ socket, error: null }));
    socket.on("connect_error", (error) => resolve({ socket, error: error.message }));
  });
}

const sign = (user, options = {}) => jwt.sign({ user }, SECRET, { algorithm: "HS256", ...options });

function nextEvent(socket, tag, ms = 400) {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), ms);
    socket.once(tag, (data) => {
      clearTimeout(timer);
      resolve(data);
    });
  });
}

test("a socket without a token is refused", async () => {
  const { error } = await open(undefined);
  assert.match(error, /No token provided/);
});

test("a token signed with another algorithm is refused", async () => {
  const { error } = await open(sign(VIEWER, { algorithm: "HS512" }));
  assert.match(error, /Invalid token/);
});

test("a token with no user is refused", async () => {
  const { error } = await open(jwt.sign({ nope: true }, SECRET, { algorithm: "HS256" }));
  assert.match(error, /Invalid token/);
});

test("a disabled account is refused", async () => {
  const { error } = await open(sign(DISABLED));
  assert.match(error, /disabled/);
});

test("a failed access lookup is reported as busy, not as a bad token", async () => {
  const { error } = await open(sign(BROKEN));
  assert.match(error, /busy/);
});

test("a signed-in user can connect but cannot broadcast to other clients", async () => {
  const sender = await open(sign(VIEWER));
  const listener = await open(sign({ ...VIEWER, id: "viewer-2" }));
  assert.equal(sender.error, null);
  assert.equal(listener.error, null);

  const received = nextEvent(listener.socket, "GeneralAlert");
  sender.socket.emit("message", JSON.stringify({ tag: "GeneralAlert", message: { type: "Error", message: "spoofed" } }));
  assert.equal(await received, null);
});

test("the internal client can still relay updates to everyone", async () => {
  const internal = await open(jwt.sign({ user: "internal" }, SECRET, { algorithm: "HS256" }));
  const listener = await open(sign(VIEWER));
  assert.equal(internal.error, null);

  const received = nextEvent(listener.socket, "GeneralAlert", 2000);
  internal.socket.emit("message", JSON.stringify({ tag: "GeneralAlert", message: { type: "Success", message: "Sync completed" } }));
  assert.deepEqual(await received, { type: "Success", message: "Sync completed" });
});

const LIVE = [{ Id: "s1", UserId: "someone-else", RemoteEndPoint: "203.0.113.9", DeviceId: "tv-1" }];

test("an open socket loses the full session list when its account is demoted", async () => {
  changingAccess.role = "Admin";
  const internal = await open(jwt.sign({ user: "internal" }, SECRET, { algorithm: "HS256" }));
  const client = await open(sign(CHANGING));
  assert.equal(client.error, null);

  let received = nextEvent(client.socket, "sessions", 2000);
  internal.socket.emit("message", JSON.stringify({ tag: "sessions", message: LIVE }));
  assert.equal((await received)?.length, 1, "an admin sees every session");

  changingAccess.role = "Viewer";
  received = nextEvent(client.socket, "sessions", 2000);
  internal.socket.emit("message", JSON.stringify({ tag: "sessions", message: LIVE }));
  assert.deepEqual(await received, [], "after the demotion, other people's sessions are gone");
});

test("an open socket is disconnected when its account is disabled", async () => {
  changingAccess.role = "Admin";
  const internal = await open(jwt.sign({ user: "internal" }, SECRET, { algorithm: "HS256" }));
  const client = await open(sign(CHANGING));
  assert.equal(client.error, null);

  changingAccess.role = "Disabled";
  const dropped = new Promise((resolve) => client.socket.once("disconnect", () => resolve(true)));
  const leaked = nextEvent(client.socket, "sessions", 1000);
  internal.socket.emit("message", JSON.stringify({ tag: "sessions", message: LIVE }));
  assert.equal(await leaked, null, "no sessions are sent to a disabled account");
  assert.equal(await Promise.race([dropped, new Promise((resolve) => setTimeout(() => resolve(false), 2000))]), true);
});

test("a signed-out session is refused", async () => {
  const { error } = await open(jwt.sign({ user: VIEWER, sid: "revoked-sid" }, SECRET, { algorithm: "HS256" }));
  assert.match(error, /signed out/);
});

test("an open socket is disconnected when its session is signed out", async () => {
  const internal = await open(jwt.sign({ user: "internal" }, SECRET, { algorithm: "HS256" }));
  const client = await open(jwt.sign({ user: VIEWER, sid: "live-sid" }, SECRET, { algorithm: "HS256" }));
  assert.equal(client.error, null);

  revokedSids.add("live-sid");
  const dropped = new Promise((resolve) => client.socket.once("disconnect", () => resolve(true)));
  internal.socket.emit("message", JSON.stringify({ tag: "sessions", message: LIVE }));
  assert.equal(await Promise.race([dropped, new Promise((resolve) => setTimeout(() => resolve(false), 2000))]), true);
});
