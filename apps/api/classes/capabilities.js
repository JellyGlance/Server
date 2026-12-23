// What this server can do, for clients (the companion app) that support more than one server
// version. Sent on /api/getconfig. Add a feature name whenever a client-visible behaviour is added;
// bump API_VERSION only for a breaking change, and keep the old behaviour for at least one release.
const packageJson = require("../package.json");

const API_VERSION = 1;

const FEATURES = Object.freeze([
  // Settings > Sessions: /api/login-sessions, sid in tokens, 401 code SESSION_REVOKED.
  "loginSessions",
  // /api/server-management/status includes jellyfinTasksError.
  "jellyfinTasksError",
  // /api/requests/person and /api/requests/recommendations; extra fields on /api/requests/media-detail.
  "requestsPerson",
  "requestsRecommendations",
  // Error responses carry a machine-readable code next to the text (classes/error-codes.js).
  "errorCodes",
  // /stats/getViewsOverTime rows carry DateIso (YYYY-MM-DD) next to the en-US Key.
  "isoDates",
  // POST /api/startTask, /api/stopTask, /backup/beginBackup, /sync/beginSync answer JSON
  // ({ ok, message } or 202 { ok, started }); the GET versions are unchanged.
  "actionPosts",
  // Proxy images: 502 for media server failures (retried once server-side), 404 for no image.
  "imageProxyStatus",
  // /api/widgets/requests counts by real Seerr status, with declined and failed counts.
  "requestWidgetCounts",
  // X-List-Format: envelope turns list answers into { items, total, page, pageSize, pages } (?page, ?pageSize).
  "listEnvelope",
  // 200 with an empty body after a failed database query is answered 503 instead.
  "dbFailure503",
  // X-Client is recorded on sign-in sessions and shown in Settings > Sessions.
  "clientVersion",
  // GET/POST /api/notification-settings and /webhooks/quiet-hours are part of the app contract;
  // changing notification settings needs the settings permission.
  "notificationSettings",
  // Proxy image routes have their own rate limit (IMAGE_RATE_LIMIT_MAX).
  "imageRateLimit",
]);

function capabilities() {
  return { version: packageJson.version, apiVersion: API_VERSION, features: [...FEATURES] };
}

module.exports = { API_VERSION, FEATURES, capabilities };
