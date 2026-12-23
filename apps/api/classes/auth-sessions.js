// JellyGlance sign-in sessions: every web or companion app sign-in gets a row in jg_auth_sessions
// and its token carries that row's id as "sid". Signing a session out marks the row revoked, and
// authenticate() (server.js) and the live socket (ws.js) refuse a token whose session is gone.
//
// Tokens issued before sessions were tracked have no sid. They keep working until an admin uses
// "Sign out older sessions", which refuses every sid-less token issued before that moment.
const crypto = require("node:crypto");

// How long a "still signed in" answer is trusted before the database is asked again. A revoke on
// this server clears the cache at once; the delay only matters for a revoke made elsewhere.
const CHECK_CACHE_MS = 30 * 1000;
// How often a session's "last seen" time and address are written.
const TOUCH_MS = 5 * 60 * 1000;
// Revoked and expired rows are kept this long so the list can say what happened, then removed.
const RETAIN_MS = 30 * 24 * 60 * 60 * 1000;
const PRUNE_MS = 60 * 60 * 1000;
const LEGACY_CUTOFF_KEY = "legacy_revoked_at";

const checkCache = new Map();
const touchTimes = new Map();
let legacyCutoff = { value: null, checkedAt: 0 };
let lastPruneAt = 0;

// db.query() swallows errors; sessions use the pool directly so a failed lookup is never read as "no session".
function pool() {
  return require("../db").pool;
}

const ADMIN_ROLES = new Set(["Owner", "Admin"]);

function sessionUserKey(user) {
  if (!user || typeof user !== "object" || user.id == null) return "";
  return `${user.authMode || "local"}:${user.id}`;
}

function sessionUserName(user) {
  return String(user?.jellyfinUser?.name || user?.username || user?.name || "");
}

function requestIp(req) {
  return String(req?.ip || req?.socket?.remoteAddress || "").replace(/^::ffff:/, "");
}

function requestUserAgent(req) {
  return String(req?.headers?.["user-agent"] || "").slice(0, 400);
}

// "Firefox on Windows" from a user agent, or the app name for companion app sessions.
function describeDevice(userAgent = "", client = "web") {
  const ua = String(userAgent);
  const os = /Android/i.test(ua)
    ? "Android"
    : /iPhone|iPad|iPod/i.test(ua)
      ? "iOS"
      : /Windows/i.test(ua)
        ? "Windows"
        : /Mac OS X|Macintosh/i.test(ua)
          ? "macOS"
          : /CrOS/i.test(ua)
            ? "ChromeOS"
            : /Linux/i.test(ua)
              ? "Linux"
              : "";
  if (client === "app") return os ? `JellyGlance app on ${os}` : "JellyGlance app";
  const browser = /Edg\//.test(ua)
    ? "Edge"
    : /OPR\/|Opera/.test(ua)
      ? "Opera"
      : /Firefox\//.test(ua)
        ? "Firefox"
        : /Chrome\/|CriOS\//.test(ua)
          ? "Chrome"
          : /Safari\//.test(ua)
            ? "Safari"
            : "";
  if (browser && os) return `${browser} on ${os}`;
  return browser || os || (ua ? ua.slice(0, 60) : "Unknown device");
}

function ttlToMs(expiresIn) {
  if (!expiresIn) return null;
  if (typeof expiresIn === "number") return expiresIn * 1000;
  const match = /^(\d+)\s*([smhd])$/.exec(String(expiresIn).trim());
  if (!match) return null;
  const unit = { s: 1000, m: 60 * 1000, h: 60 * 60 * 1000, d: 24 * 60 * 60 * 1000 }[match[2]];
  return Number(match[1]) * unit;
}

// Records a new sign-in and returns its sid. expiresIn is the token's lifetime ("12h", "7d"), or
// empty for a sign-in that never expires (local accounts).
async function createSession({ req, user, client, expiresIn }) {
  const id = crypto.randomUUID();
  const ttl = ttlToMs(expiresIn);
  await pool().query(
    `INSERT INTO jg_auth_sessions (id, user_key, user_name, auth_mode, client, user_agent, ip, expires_at, client_version)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
    [
      id,
      sessionUserKey(user),
      sessionUserName(user),
      user?.authMode || "local",
      client === "app" ? "app" : "web",
      requestUserAgent(req),
      requestIp(req),
      ttl ? new Date(Date.now() + ttl) : null,
      String(req?.clientVersion || ""),
    ]
  );
  touchTimes.set(id, Date.now());
  pruneOldSessions();
  return id;
}

// A renewed token keeps its sid; only the end time moves.
async function renewSession(sid, expiresIn) {
  if (!sid) return;
  const ttl = ttlToMs(expiresIn);
  await pool().query(`UPDATE jg_auth_sessions SET expires_at = $2, last_seen_at = now() WHERE id = $1 AND revoked_at IS NULL`, [
    sid,
    ttl ? new Date(Date.now() + ttl) : null,
  ]);
}

async function readLegacyCutoff(now = Date.now()) {
  if (now - legacyCutoff.checkedAt < CHECK_CACHE_MS) return legacyCutoff.value;
  const { rows } = await pool().query(`SELECT value FROM jg_auth_session_settings WHERE key = $1`, [LEGACY_CUTOFF_KEY]);
  const parsed = rows[0]?.value ? Date.parse(rows[0].value) : NaN;
  legacyCutoff = { value: Number.isFinite(parsed) ? parsed : null, checkedAt: now };
  return legacyCutoff.value;
}

// Whether a verified token's sign-in is still live. Throws when the database can't be asked, so the
// caller can answer "busy" instead of signing the person out.
async function checkClaims(claims, now = Date.now()) {
  if (!claims || typeof claims !== "object") return { ok: false, reason: "invalid" };
  if (claims.user === "internal") return { ok: true };
  const sid = typeof claims.sid === "string" ? claims.sid : "";
  if (!sid) {
    const cutoff = await readLegacyCutoff(now);
    if (cutoff && (!claims.iat || claims.iat * 1000 < cutoff)) return { ok: false, reason: "revoked" };
    return { ok: true, legacy: true };
  }
  const cached = checkCache.get(sid);
  if (cached && now - cached.checkedAt < CHECK_CACHE_MS) return cached.result;
  const { rows } = await pool().query(`SELECT revoked_at FROM jg_auth_sessions WHERE id = $1`, [sid]);
  const result = rows.length && !rows[0].revoked_at ? { ok: true, sid } : { ok: false, reason: "revoked" };
  checkCache.set(sid, { result, checkedAt: now });
  return result;
}

// Notes that a session was used (at most every TOUCH_MS), for the "last active" column.
function touchSession(sid, req, now = Date.now()) {
  if (!sid || now - (touchTimes.get(sid) || 0) < TOUCH_MS) return;
  touchTimes.set(sid, now);
  pool()
    .query(
      `UPDATE jg_auth_sessions SET last_seen_at = now(), ip = $2, user_agent = COALESCE(NULLIF($3, ''), user_agent),
         client_version = COALESCE(NULLIF($4, ''), client_version) WHERE id = $1`,
      [sid, requestIp(req), requestUserAgent(req), String(req?.clientVersion || "")]
    )
    .catch((error) => console.warn("[SESSIONS] last-seen update failed:", error.message));
}

function pruneOldSessions(now = Date.now()) {
  if (now - lastPruneAt < PRUNE_MS) return;
  lastPruneAt = now;
  const before = new Date(now - RETAIN_MS);
  pool()
    .query(`DELETE FROM jg_auth_sessions WHERE (revoked_at IS NOT NULL AND revoked_at < $1) OR (expires_at IS NOT NULL AND expires_at < $1)`, [before])
    .catch((error) => console.warn("[SESSIONS] prune failed:", error.message));
}

function forgetCached(ids) {
  for (const id of ids) checkCache.delete(id);
}

function toPublicSession(row, currentSid) {
  return {
    id: row.id,
    userKey: row.user_key,
    userName: row.user_name,
    authMode: row.auth_mode,
    client: row.client,
    device: describeDevice(row.user_agent, row.client),
    userAgent: row.user_agent,
    clientVersion: row.client_version || "",
    ip: row.ip,
    createdAt: row.created_at,
    lastSeenAt: row.last_seen_at,
    expiresAt: row.expires_at,
    current: row.id === currentSid,
  };
}

// Signed-in sessions, newest activity first: one person's, or everyone's when userKey is empty.
async function listSessions({ userKey = "", currentSid = "" } = {}) {
  const params = [];
  let where = `revoked_at IS NULL AND (expires_at IS NULL OR expires_at > now())`;
  if (userKey) {
    params.push(userKey);
    where += ` AND user_key = $1`;
  }
  const { rows } = await pool().query(`SELECT * FROM jg_auth_sessions WHERE ${where} ORDER BY last_seen_at DESC LIMIT 500`, params);
  return rows.map((row) => toPublicSession(row, currentSid));
}

async function getSession(id) {
  const { rows } = await pool().query(`SELECT * FROM jg_auth_sessions WHERE id = $1`, [id]);
  return rows[0] || null;
}

async function revokeWhere(where, params) {
  const { rows } = await pool().query(`UPDATE jg_auth_sessions SET revoked_at = now() WHERE revoked_at IS NULL AND ${where} RETURNING id`, params);
  const ids = rows.map((row) => row.id);
  forgetCached(ids);
  return ids.length;
}

function revokeSession(id) {
  return revokeWhere(`id = $1`, [id]);
}

// Every session of one person, optionally keeping the one making the request.
function revokeUserSessions(userKey, { exceptSid = "" } = {}) {
  return exceptSid ? revokeWhere(`user_key = $1 AND id <> $2`, [userKey, exceptSid]) : revokeWhere(`user_key = $1`, [userKey]);
}

// Refuses every token from before sessions were tracked.
async function revokeLegacySessions(now = new Date()) {
  await pool().query(
    `INSERT INTO jg_auth_session_settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`,
    [LEGACY_CUTOFF_KEY, now.toISOString()]
  );
  legacyCutoff = { value: now.getTime(), checkedAt: Date.now() };
  return now.toISOString();
}

async function getLegacyCutoff() {
  const value = await readLegacyCutoff();
  return value ? new Date(value).toISOString() : null;
}

// Owners and Admins with the Users permission see and sign out everyone's sessions, and so does a
// full-access API key. Everyone else only manages their own.
function canManageAllSessions(req) {
  if (!req.user && req.apiKeyScope === "full") return true;
  return ADMIN_ROLES.has(req.user?.role) && Boolean(req.permissions?.users);
}

function resetForTests() {
  checkCache.clear();
  touchTimes.clear();
  legacyCutoff = { value: null, checkedAt: 0 };
  lastPruneAt = 0;
}

module.exports = {
  canManageAllSessions,
  checkClaims,
  createSession,
  describeDevice,
  getLegacyCutoff,
  getSession,
  listSessions,
  renewSession,
  resetForTests,
  revokeLegacySessions,
  revokeSession,
  revokeUserSessions,
  sessionUserKey,
  touchSession,
  ttlToMs,
};
