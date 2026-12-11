// Smart request routing: ordered rules that decide whether a request made through JellyGlance
// is approved straight into Sonarr/Radarr (via Seerr) or held for manual review.
// The first enabled rule that matches wins. Unmatched requests keep the existing
// per-person / auto-approve-everyone behaviour, which holds by default.

const ACTIONS = new Set(["approve", "hold"]);
const MEDIA_TYPES = new Set(["any", "movie", "tv"]);
const MAX_ROUTES = 50;

function cleanList(value, max = 50) {
  const list = Array.isArray(value) ? value : typeof value === "string" ? value.split(",") : [];
  return [...new Set(list.map((item) => String(item ?? "").trim()).filter(Boolean))].slice(0, max);
}

// Where a matching request goes: one Seerr server (a Radarr or Sonarr instance as Seerr knows it)
// and root folder, picked from /requests/folder-options. Movie and TV servers differ, so a target
// only applies to requests of its own media type.
function normalizeTarget(target) {
  if (!target || typeof target !== "object") return null;
  const mediaType = target.mediaType === "tv" ? "tv" : target.mediaType === "movie" ? "movie" : null;
  const serverId = Number.parseInt(target.serverId, 10);
  if (!mediaType || !Number.isFinite(serverId) || serverId < 0) return null;
  const rootFolder = String(target.rootFolder || "").trim().slice(0, 512);
  return {
    mediaType,
    sourceId: String(target.sourceId || "").trim().slice(0, 120) || null,
    serverId,
    serverName: String(target.serverName || "").trim().slice(0, 120) || null,
    rootFolder: rootFolder || null,
    is4k: target.is4k === true,
  };
}

function normalizeRoute(route = {}, index = 0) {
  const id = String(route.id || "").replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 40) || `route-${index + 1}`;
  return {
    id,
    name: String(route.name || "").trim().slice(0, 80) || `Rule ${index + 1}`,
    enabled: route.enabled !== false,
    users: cleanList(route.users),
    genres: cleanList(route.genres),
    mediaType: MEDIA_TYPES.has(route.mediaType) ? route.mediaType : "any",
    action: ACTIONS.has(route.action) ? route.action : "hold",
    target: normalizeTarget(route.target),
  };
}

// Pure: the target to use for this request, or null. Seerr ids are per Seerr app, so a target
// saved against another Seerr than the one filing the request is ignored.
function targetFor(route, { mediaType, sourceId } = {}) {
  const target = route?.target;
  if (!target || target.mediaType !== mediaType) return null;
  if (target.sourceId && sourceId && String(target.sourceId) !== String(sourceId)) return null;
  return target;
}

function normalizeRoutes(routes) {
  if (!Array.isArray(routes)) return [];
  const seen = new Set();
  return routes.slice(0, MAX_ROUTES).map((route, index) => {
    const next = normalizeRoute(route, index);
    while (seen.has(next.id)) next.id = `${next.id}-${index}`;
    seen.add(next.id);
    return next;
  });
}

const lower = (value) => String(value || "").trim().toLowerCase();

// Pure: does this route match the request context?
// ctx = { userKey, mediaType: "movie"|"tv", genres: string[] }
function routeMatches(route, ctx = {}) {
  if (!route || route.enabled === false) return false;
  if (route.mediaType && route.mediaType !== "any" && route.mediaType !== ctx.mediaType) return false;
  if (route.users?.length && !route.users.includes(String(ctx.userKey || ""))) return false;
  if (route.genres?.length) {
    const wanted = new Set(route.genres.map(lower));
    if (!(ctx.genres || []).some((genre) => wanted.has(lower(genre)))) return false;
  }
  // A rule with no user, genre or type condition would match everything; treat it as a catch-all.
  return true;
}

// Pure: returns { action: "approve"|"hold"|null, route } — null means no rule matched.
function decide(routes, ctx) {
  for (const route of routes || []) {
    if (routeMatches(route, ctx)) return { action: route.action, route };
  }
  return { action: null, route: null };
}

// Pure: should a matched target place this request? A server picked by hand wins. The requests
// page says so with placementChosen (its form is prefilled, so a serverId alone means nothing);
// other callers count as choosing when they name a server.
function useTarget(target, body = {}) {
  if (!target) return false;
  const chosen = typeof body.placementChosen === "boolean" ? body.placementChosen : body.serverId != null && body.serverId !== "";
  return !chosen;
}

module.exports = { useTarget, normalizeTarget, normalizeRoute, normalizeRoutes, routeMatches, decide, targetFor, MAX_ROUTES };
