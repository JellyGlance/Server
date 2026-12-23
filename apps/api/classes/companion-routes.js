// Every route the JellyGlance companion app calls, as METHOD + path (Express style). This is the
// app's contract: these routes are tagged "x-companion": true in swagger.json, and
// test/companion-routes.test.js fails if one stops being defined. Changing or removing one needs a
// handoff to the app and, per the deprecation rule, the old behaviour kept for a release.
const WIDGET_SLUGS = [
  "activity", "autobrr", "automation", "backup", "calendar", "catalog", "cleanuparr", "devices", "digest", "downloads",
  "health", "homepage", "invites", "issues", "jellyfin-jobs", "jobs", "libraries", "maintainerr", "newsletter",
  "nowplaying", "recent", "repair", "requests", "sessions", "stalled", "statistics", "stitched", "storage", "today",
  "transcodes", "users", "viewers", "watch", "webhooks",
];

const COMPANION_ROUTES = [
  // Auth
  "GET /auth/isConfigured",
  "POST /auth/login",
  "POST /auth/media-server-login",
  "POST /auth/refresh",
  "POST /auth/jellyfin-quick-connect/initiate",
  "POST /auth/jellyfin-quick-connect/status",
  "POST /auth/jellyfin-quick-connect/complete",
  // Widgets
  ...WIDGET_SLUGS.map((slug) => `GET /api/widgets/${slug}`),
  "POST /api/widgets/requests/actions",
  "POST /api/widgets/sessions/stop",
  "POST /api/widgets/sessions/pause",
  "POST /api/widgets/downloads/pause",
  "POST /api/widgets/repair/refresh",
  // Stats
  ...["getAllUserActivity", "getHomeDashboard", "getLibraryCardStats", "getViewsByLibraryType", "getViewsOverTime", "getViewsByDays", "getViewsByHour", "repair-hub", "home/diskRunway", "home/lastPlayback", "home/peakHours"].map(
    (route) => `GET /stats/${route}`
  ),
  ...["getLibraryItemsWithStats", "getMostActiveUsers", "getMostPopularByType", "getMostUsedClient", "getMostViewedByType", "getMostViewedLibraries", "getPlaybackMethodStats"].map(
    (route) => `POST /stats/${route}`
  ),
  // Insights
  ...["wrapped", "taste-map", "up-next", "library-health", "streams", "devices", "achievements", "for-you", "wrapped/years"].map((route) => `GET /insights-data/${route}`),
  "PUT /insights-data/achievements/goals",
  // Library and history
  "GET /api/getHistory",
  "GET /api/getRecentlyAddedShelves",
  "GET /api/getTimelineUsers",
  ...["getActivityTimeLine", "getEpisodes", "getSeasons", "getItemDetails", "getItemHistory", "getUserHistory", "getLibraryItems"].map((route) => `POST /api/${route}`),
  "GET /api/item-glance/:id",
  "GET /api/users/:userId/media-lists",
  "POST /api/users/:userId/media/:itemId/actions",
  "GET /api/TrackedLibraries",
  "POST /api/setExcludedLibraries",
  // Jellyfin
  "GET /api/jellyfin/status",
  "GET /api/jellyfin/devices",
  "GET /api/jellyfin/plugins",
  "POST /api/jellyfin/refresh-library",
  // Server
  "GET /api/getconfig",
  "GET /api/preferences",
  "GET /api/CheckForUpdates",
  "GET /api/automation-health",
  "GET /api/home/appHealth",
  "GET /api/server-management/status",
  "POST /api/server-management/action",
  // Tasks, sync and backup (GET and the JSON POST twins)
  "GET /api/startTask",
  "POST /api/startTask",
  "GET /api/stopTask",
  "POST /api/stopTask",
  "GET /sync/beginSync",
  "POST /sync/beginSync",
  "GET /backup/beginBackup",
  "POST /backup/beginBackup",
  "GET /backup/files",
  "DELETE /backup/files/:name",
  "GET /logs/getLogs",
  // Notification settings, shared with Settings > Notifications (server-wide; changes need admin)
  "GET /api/notification-settings",
  "POST /api/notification-settings",
  "GET /webhooks/quiet-hours",
  "POST /webhooks/quiet-hours",
  // Activity monitor
  "GET /api/getActivityMonitorSettings",
  "POST /api/setActivityMonitorSettings",
  // Sessions and streams
  "POST /api/sessions/message",
  "POST /api/sessions/stop-with-message",
  "GET /proxy/getSessions",
  "GET /api/login-sessions",
  "POST /api/login-sessions/revoke-others",
  "DELETE /api/login-sessions/:id",
  // Downloads and integrations
  "GET /api/integrations/downloads",
  "GET /api/integrations/calendar",
  "POST /api/downloads/add",
  "POST /api/downloads/pause",
  "POST /api/downloads/remove",
  "POST /api/integrations/test-all",
  "POST /api/retry-grab",
  "GET /api/tdarr/transcodes",
  "POST /api/tdarr/actions",
  // Requests (Seerr)
  ...["", "/discover", "/discover/row", "/search", "/media-detail", "/recommendations", "/person", "/trailer", "/options", "/quota", "/rules", "/issues"].map((route) => `GET /api/requests${route}`),
  "GET /api/requests/:requestId/detail",
  "POST /api/requests/media",
  "POST /api/requests/:requestId/actions",
  "POST /api/requests/bulk",
  "POST /api/requests/issues/:issueId/actions",
  "PUT /api/requests/:requestId/edit",
  "PUT /api/requests/rules",
  // Issues and gaps
  "GET /incomplete-seasons/report",
  "GET /tautulli/unmatched",
  // Admin
  "GET /api/keys",
  "POST /api/keys",
  "DELETE /api/keys",
  "GET /webhooks",
  "GET /webhooks/delivery-history",
  "POST /webhooks",
  "POST /webhooks/:id/test",
  "POST /webhooks/retry/:id",
  "PUT /webhooks/:id",
  "DELETE /webhooks/:id",
  "GET /api/wizarr/summary",
  "POST /api/wizarr/invitations",
  "DELETE /api/wizarr/invitations/:id",
  // Images
  "GET /proxy/Items/Images/Primary",
  "GET /proxy/Items/Images/Backdrop",
  "GET /proxy/Users/Images/Primary",
  "GET /proxy/Arr/Images/:instanceId",
];

// Which source files define the routes under each mount (server.js).
const MOUNT_FILES = {
  "/api": ["routes/api.js", "routes/requests.js", "routes/command-center.js", "routes/letterboxd.js", "routes/login-sessions.js"],
  "/auth": ["routes/auth.js", "server.js"],
  "/stats": ["routes/stats.js"],
  "/proxy": ["routes/proxy.js"],
  "/sync": ["routes/sync.js"],
  "/backup": ["routes/backup.js"],
  "/insights-data": ["routes/insights.js"],
  "/logs": ["routes/logging.js"],
  "/webhooks": ["routes/webhooks.js"],
  "/incomplete-seasons": ["routes/incomplete-seasons.js"],
  "/tautulli": ["routes/tautulli.js"],
};

function parseRoute(entry) {
  const [method, path] = entry.split(" ");
  return { method, path };
}

// "/api/item-glance/:id" -> "/api/item-glance/{id}", as swagger-autogen writes paths.
function swaggerPath(path) {
  return path.replace(/:([A-Za-z0-9_]+)/g, "{$1}");
}

module.exports = { COMPANION_ROUTES, MOUNT_FILES, WIDGET_SLUGS, parseRoute, swaggerPath };
