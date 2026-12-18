// POST /auth/refresh: renews an expiring sign-in with the account's current role.
const test = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const { rateLimit } = require("express-rate-limit");
const jwt = require("jsonwebtoken");
const { refreshSession } = require("../classes/session-refresh");

const SECRET = "test-secret";

// Stands in for server.js authenticate: verifies the token and puts the current role on req.user.
function fakeAuthenticate(currentRole) {
  return (req, res, next) => {
    const token = String(req.headers.authorization || "").replace(/^Bearer /, "");
    try {
      const decoded = jwt.verify(token, SECRET, { algorithms: ["HS256"] });
      req.user = decoded.user === "internal" ? "internal" : { ...decoded.user, role: currentRole, permissions: { dashboard: true } };
      next();
    } catch {
      res.status(401).json({ message: "Invalid token" });
    }
  };
}

async function post(token, role = "Admin", body) {
  const app = express();
  app.use(express.json());
  // Rate limited like the real route (server.js mounts it behind apiRateLimit).
  app.post("/auth/refresh", rateLimit({ windowMs: 60 * 1000, limit: 100 }), fakeAuthenticate(role), refreshSession(SECRET));
  const server = app.listen(0);
  try {
    const { port } = server.address();
    const response = await fetch(`http://127.0.0.1:${port}/auth/refresh`, {
      method: "POST",
      headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body ? { "Content-Type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: response.status, body: await response.json().catch(() => null), cache: response.headers.get("cache-control") };
  } finally {
    server.close();
  }
}

const mediaUser = { id: "abc123def456", username: "alice", authMode: "quick-connect", role: "Viewer", jellyfinUser: { id: "abc123def456", name: "Alice" } };

test("an expiring session gets a fresh 12 hour token with the current role", async () => {
  const old = jwt.sign({ user: mediaUser }, SECRET, { algorithm: "HS256", expiresIn: "1h" });
  const { status, body, cache } = await post(old, "Admin");
  assert.equal(status, 200);
  assert.equal(cache, "no-store");
  const claims = jwt.verify(body.token, SECRET, { algorithms: ["HS256"] });
  const ttl = claims.exp - Math.floor(Date.now() / 1000);
  assert.ok(ttl > 11.9 * 3600 && ttl <= 12 * 3600, `ttl ${ttl}`);
  assert.equal(claims.user.role, "Admin");
  assert.deepEqual(body.user, { id: "abc123def456", name: "Alice", role: "Admin", permissions: { dashboard: true } });
});

test("an expired token is refused", async () => {
  const expired = jwt.sign({ user: mediaUser, exp: Math.floor(Date.now() / 1000) - 60 }, SECRET, { algorithm: "HS256" });
  assert.equal((await post(expired)).status, 401);
});

test("sessions that never expire and the internal user are not renewed", async () => {
  const local = jwt.sign({ user: { id: 1, username: "owner", authMode: "local", role: "Owner" } }, SECRET, { algorithm: "HS256" });
  assert.equal((await post(local)).status, 400);
  const internal = jwt.sign({ user: "internal" }, SECRET, { algorithm: "HS256", expiresIn: "1h" });
  assert.equal((await post(internal)).status, 400);
});

function ttlOf(token) {
  return jwt.verify(token, SECRET, { algorithms: ["HS256"] }).exp - Math.floor(Date.now() / 1000);
}

test("app sessions renew as 7 days, and a browser session can move over when the app asks", async () => {
  const appToken = jwt.sign({ user: mediaUser, client: "app" }, SECRET, { algorithm: "HS256", expiresIn: "1d" });
  const renewed = await post(appToken);
  assert.equal(renewed.status, 200);
  assert.ok(ttlOf(renewed.body.token) > 6.9 * 86400);
  assert.equal(jwt.decode(renewed.body.token).client, "app");

  const browserToken = jwt.sign({ user: mediaUser }, SECRET, { algorithm: "HS256", expiresIn: "1h" });
  const moved = await post(browserToken, "Admin", { client: "app" });
  assert.ok(ttlOf(moved.body.token) > 6.9 * 86400);
  const unknown = await post(browserToken, "Admin", { client: "something-else" });
  assert.ok(ttlOf(unknown.body.token) <= 12 * 3600);
});
