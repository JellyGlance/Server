// Sign-in sessions (classes/auth-sessions.js) against an in-memory stand-in for the database.
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");

const rows = new Map();
const settings = new Map();
let failQueries = false;
const fakePool = {
  async query(sql, params = []) {
    if (failQueries) throw new Error("database down");
    if (sql.startsWith("INSERT INTO jg_auth_sessions")) {
      const [id, user_key, user_name, auth_mode, client, user_agent, ip, expires_at, client_version] = params;
      rows.set(id, { id, user_key, user_name, auth_mode, client, user_agent, ip, expires_at, client_version, revoked_at: null, created_at: new Date(), last_seen_at: new Date() });
      return { rows: [] };
    }
    if (sql.startsWith("SELECT revoked_at FROM jg_auth_sessions")) {
      const row = rows.get(params[0]);
      return { rows: row ? [{ revoked_at: row.revoked_at }] : [] };
    }
    if (sql.startsWith("UPDATE jg_auth_sessions SET revoked_at")) {
      const matches = [...rows.values()].filter((row) => {
        if (row.revoked_at) return false;
        if (sql.includes("WHERE revoked_at IS NULL AND id = $1")) return row.id === params[0];
        if (sql.includes("id <> $2")) return row.user_key === params[0] && row.id !== params[1];
        return row.user_key === params[0];
      });
      matches.forEach((row) => (row.revoked_at = new Date()));
      return { rows: matches.map((row) => ({ id: row.id })) };
    }
    if (sql.startsWith("SELECT value FROM jg_auth_session_settings")) {
      return { rows: settings.has(params[0]) ? [{ value: settings.get(params[0]) }] : [] };
    }
    if (sql.startsWith("INSERT INTO jg_auth_session_settings")) {
      settings.set(params[0], params[1]);
      return { rows: [] };
    }
    return { rows: [] };
  },
};
const dbPath = require.resolve(path.join(__dirname, "..", "db"));
require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: { pool: fakePool } };

const sessions = require("../classes/auth-sessions");

test.beforeEach(() => {
  rows.clear();
  settings.clear();
  failQueries = false;
  sessions.resetForTests();
});

const req = { ip: "::ffff:192.0.2.10", clientVersion: "companion/1.0.10", headers: { "user-agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Firefox/140.0" } };
const owner = { id: 1, username: "admin", authMode: "local" };

test("a new sign-in is recorded and accepted", async () => {
  const sid = await sessions.createSession({ req, user: owner, client: undefined, expiresIn: "12h" });
  const row = rows.get(sid);
  assert.equal(row.user_key, "local:1");
  assert.equal(row.client, "web");
  assert.equal(row.ip, "192.0.2.10");
  assert.equal(row.client_version, "companion/1.0.10");
  assert.ok(row.expires_at > new Date());
  assert.deepEqual(await sessions.checkClaims({ user: owner, sid }), { ok: true, sid });
});

test("a signed-out session is refused straight away, even when its answer was cached", async () => {
  const sid = await sessions.createSession({ req, user: owner, expiresIn: null });
  assert.equal((await sessions.checkClaims({ user: owner, sid })).ok, true);
  assert.equal(await sessions.revokeSession(sid), 1);
  assert.equal((await sessions.checkClaims({ user: owner, sid })).ok, false);
});

test("a sid that was never issued is refused", async () => {
  assert.equal((await sessions.checkClaims({ user: owner, sid: "00000000-0000-0000-0000-000000000000" })).ok, false);
});

test("signing out other sessions keeps the current one", async () => {
  const current = await sessions.createSession({ req, user: owner });
  const other = await sessions.createSession({ req, user: owner });
  const someoneElse = await sessions.createSession({ req, user: { id: "u2", authMode: "quick-connect" } });
  assert.equal(await sessions.revokeUserSessions("local:1", { exceptSid: current }), 1);
  assert.equal((await sessions.checkClaims({ sid: current, user: owner })).ok, true);
  assert.equal((await sessions.checkClaims({ sid: other, user: owner })).ok, false);
  assert.equal((await sessions.checkClaims({ sid: someoneElse, user: {} })).ok, true);
});

test("tokens from before sessions were tracked work until older sessions are signed out", async () => {
  const issuedAt = Math.floor(Date.now() / 1000) - 60;
  assert.equal((await sessions.checkClaims({ user: owner, iat: issuedAt })).ok, true);
  await sessions.revokeLegacySessions();
  assert.equal((await sessions.checkClaims({ user: owner, iat: issuedAt })).ok, false);
  assert.equal((await sessions.checkClaims({ user: owner, iat: issuedAt + 3600 })).ok, true, "a token issued after the cut-off is fine");
});

test("the internal user never needs a session", async () => {
  failQueries = true;
  assert.deepEqual(await sessions.checkClaims({ user: "internal" }), { ok: true });
});

test("a database failure is thrown, not read as signed out", async () => {
  const sid = await sessions.createSession({ req, user: owner });
  sessions.resetForTests();
  failQueries = true;
  await assert.rejects(sessions.checkClaims({ user: owner, sid }), /database down/);
});

test("only admins with the Users permission, or a full API key, manage everyone's sessions", () => {
  assert.equal(sessions.canManageAllSessions({ user: { role: "Admin" }, permissions: { users: true } }), true);
  assert.equal(sessions.canManageAllSessions({ user: { role: "Admin" }, permissions: { users: false } }), false);
  assert.equal(sessions.canManageAllSessions({ user: { role: "Viewer" }, permissions: { users: true } }), false);
  assert.equal(sessions.canManageAllSessions({ apiKeyScope: "full" }), true);
  assert.equal(sessions.canManageAllSessions({ apiKeyScope: "widgets" }), false);
});

test("devices are described in plain words", () => {
  assert.equal(sessions.describeDevice(req.headers["user-agent"]), "Firefox on Windows");
  assert.equal(sessions.describeDevice("Mozilla/5.0 (Linux; Android 15) Chrome/140.0 Mobile Safari/537.36"), "Chrome on Android");
  assert.equal(sessions.describeDevice("Mozilla/5.0 (Macintosh; Intel Mac OS X 15_0) Version/18.0 Safari/605.1.15"), "Safari on macOS");
  assert.equal(sessions.describeDevice("okhttp/4.12.0 (Android)", "app"), "JellyGlance app on Android");
  assert.equal(sessions.describeDevice(""), "Unknown device");
});

test("token lifetimes convert to milliseconds", () => {
  assert.equal(sessions.ttlToMs("12h"), 12 * 60 * 60 * 1000);
  assert.equal(sessions.ttlToMs("7d"), 7 * 24 * 60 * 60 * 1000);
  assert.equal(sessions.ttlToMs(null), null);
});
