// Settings > Sessions: where people are signed in to JellyGlance (web and companion app), and
// signing those sessions out. Everyone manages their own; admins with the Users permission
// manage everyone's. ("/api/sessions" is taken by live playback sessions.)
const express = require("express");
const authSessions = require("../classes/auth-sessions");

const router = express.Router();

function ownUserKey(req) {
  return authSessions.sessionUserKey(req.user);
}

function fail(res, error, fallback) {
  console.error(`[SESSIONS] ${fallback}:`, error);
  res.status(503).json({ error: fallback });
}

router.get("/login-sessions", async (req, res) => {
  res.set("Cache-Control", "no-store");
  try {
    const canManageAll = authSessions.canManageAllSessions(req);
    const userKey = ownUserKey(req);
    const showAll = canManageAll && req.query?.scope === "all";
    if (!showAll && !userKey) {
      return res.json({ sessions: [], currentSessionId: null, canManageAll, legacyRevokedAt: null });
    }
    const [sessions, legacyRevokedAt] = await Promise.all([
      authSessions.listSessions({ userKey: showAll ? "" : userKey, currentSid: req.sessionId || "" }),
      canManageAll ? authSessions.getLegacyCutoff() : null,
    ]);
    res.json({
      sessions: sessions.map((session) => ({ ...session, mine: session.userKey === userKey })),
      currentSessionId: req.sessionId || null,
      // A token from before sessions were tracked can't be listed; the page says so.
      currentSessionTracked: Boolean(req.sessionId),
      canManageAll,
      legacyRevokedAt,
    });
  } catch (error) {
    fail(res, error, "Unable to load sessions");
  }
});

// Signs out every session of the person asking except the one they're using.
router.post("/login-sessions/revoke-others", async (req, res) => {
  try {
    const userKey = ownUserKey(req);
    if (!userKey) return res.status(400).json({ error: "This sign-in has no account to sign out" });
    const revoked = await authSessions.revokeUserSessions(userKey, { exceptSid: req.sessionId || "" });
    res.json({ revoked });
  } catch (error) {
    fail(res, error, "Unable to sign out other sessions");
  }
});

// Admin: every session of one person.
router.post("/login-sessions/revoke-user", async (req, res) => {
  if (!authSessions.canManageAllSessions(req)) return res.status(403).json({ error: "Admin role with the Users permission required" });
  const userKey = typeof req.body?.userKey === "string" ? req.body.userKey : "";
  if (!userKey) return res.status(400).json({ error: "userKey is required" });
  try {
    res.json({ revoked: await authSessions.revokeUserSessions(userKey) });
  } catch (error) {
    fail(res, error, "Unable to sign out this user");
  }
});

// Admin: refuse every token issued before sessions were tracked (they can't be listed one by one).
router.post("/login-sessions/revoke-legacy", async (req, res) => {
  if (!authSessions.canManageAllSessions(req)) return res.status(403).json({ error: "Admin role with the Users permission required" });
  try {
    res.json({ legacyRevokedAt: await authSessions.revokeLegacySessions() });
  } catch (error) {
    fail(res, error, "Unable to sign out older sessions");
  }
});

// One session; "current" is the one making the request (used by Sign out).
router.delete("/login-sessions/:id", async (req, res) => {
  try {
    const id = req.params.id === "current" ? req.sessionId : req.params.id;
    if (!id || !/^[0-9a-f-]{36}$/i.test(id)) return res.status(404).json({ error: "Session not found" });
    const session = await authSessions.getSession(id);
    const allowed = session && (session.user_key === ownUserKey(req) || authSessions.canManageAllSessions(req));
    if (!allowed) return res.status(404).json({ error: "Session not found" });
    await authSessions.revokeSession(id);
    res.json({ revoked: 1, current: id === req.sessionId });
  } catch (error) {
    fail(res, error, "Unable to sign out this session");
  }
});

module.exports = router;
