// Who sees which live Jellyfin sessions, for the "sessions" socket event, /proxy/getSessions
// and the Now Playing widget.
//
// - Owners, admins, roles with the Users permission, full API keys and the internal client:
//   every session, unchanged.
// - Everyone else: only the sessions of their own linked media-server user, without the
//   network and device details (IP address, device id, client capabilities). Accounts with
//   no linked media-server user (local accounts) see none.
const { canViewAllUsers, ownMediaUserId, sameUserId } = require("./stats-access");

const REDACTED_SESSION_FIELDS = ["RemoteEndPoint", "DeviceId", "Capabilities"];

function redactSession(session) {
  if (!session || typeof session !== "object") return session;
  const copy = { ...session };
  for (const field of REDACTED_SESSION_FIELDS) delete copy[field];
  return copy;
}

// viewer: { user, permissions } (an Express req, or a socket with the same fields).
function canSeeAllSessions(viewer) {
  if (!viewer) return false;
  if (viewer.internal === true || viewer.user === "internal") return true;
  return canViewAllUsers({ user: viewer.user, permissions: viewer.permissions });
}

function visibleSessions(viewer, sessions) {
  if (!Array.isArray(sessions)) return sessions;
  if (canSeeAllSessions(viewer)) return sessions;
  const own = ownMediaUserId(viewer?.user);
  if (!own) return [];
  return sessions.filter((session) => sameUserId(session?.UserId, own)).map(redactSession);
}

module.exports = { REDACTED_SESSION_FIELDS, canSeeAllSessions, redactSession, visibleSessions };
