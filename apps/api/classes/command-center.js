const { mediaServerAuthHeaders } = require("./server-type");
const fs = require("fs");
const db = require("../db");
const { catalogCountSql, catalogCounts } = require("./library-types");
const { axios } = require("./axios");
const { getIntegrations, getIntegrationData, getIntegrationHealthHistory } = require("./integration-store");
const configClass = require("./config");
const jellyfinApi = require("./api-loader");
const { sessionDetails, bitrateLabel } = require("./session-details");
const WebhookManager = require("./webhook-manager");
const { getAuditLog, getWebhookDeliveryHistory, mergeSettings, updateSettings, getSettings } = require("./admin-history");
const { fetchSeerrIssueSnapshot } = require("./seerr-issues");
const NewsletterCampaigns = require("./newsletter-campaigns");
const { setDownloadPaused } = require("./download-client");
// eslint-disable-next-line no-unused-vars -- existing code, kept unchanged
const { joinSafeHttpUrl, stripTrailingSlashes, toSafeHttpUrl, safeHttpGet, safeHttpPost} = require("../utils/security");

const cleanuparr = require("./cleanuparr");
const { buildS3Request } = require("./s3-sign");
const { arrLabel, kindOf } = require("./arr-instances");
const { resolvePublicBase, posterSrc, itemHref, requestsHref } = require("./newsletter-public-url");

let lastJellyfinSeenWrite = 0;

function cleanUrl(url = "") {
  return stripTrailingSlashes(url);
}

function tokens(value = "") {
  return String(value)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .split(" ")
    .filter((part) => part.length > 2);
}

function scoreOverlap(left, right) {
  const a = new Set(tokens(left));
  const b = new Set(tokens(right));
  if (!a.size || !b.size) return 0;
  let hits = 0;
  for (const token of a) if (b.has(token)) hits += 1;
  return hits / Math.max(a.size, b.size);
}

function bestMatch(name, items, getName) {
  let winner = null;
  let best = 0.42;
  for (const item of items) {
    const score = scoreOverlap(name, getName(item));
    if (score > best) {
      best = score;
      winner = item;
    }
  }
  return winner;
}

function formatBytes(bytes = 0) {
  const value = Number(bytes || 0);
  if (!value) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  const index = Math.min(Math.floor(Math.log(value) / Math.log(1024)), units.length - 1);
  return `${(value / 1024 ** index).toFixed(index === 0 ? 0 : 1)} ${units[index]}`;
}

async function loadItem(id) {
  const result = await db
    .query(
      `SELECT i.*, l."Name" AS "LibraryName"
       FROM jf_library_items i
       LEFT JOIN jf_libraries l ON l."Id" = i."ParentId"
       WHERE i."Id" = $1
       LIMIT 1`,
      [id]
    )
    .then((res) => res.rows[0]);
  if (result) return result;
  const episode = await db
    .query(
      `SELECT e.*, i."Name" AS "SeriesName", i."ParentId"
       FROM jf_library_episodes e
       LEFT JOIN jf_library_items i ON i."Id" = e."SeriesId"
       WHERE e."EpisodeId" = $1 OR e."Id" = $1
       LIMIT 1`,
      [id]
    )
    .then((res) => res.rows[0]);
  return episode || null;
}

// Seerr instances that just failed are skipped for a while (30 s, doubling to 5 min) instead of being
// asked again on every Home or Downloads poll. Keyed by instance and address, so a fix is retried at once.
const seerrBackoff = new Map();

function connectedSeerrApps(integrations = {}) {
  return (integrations.arrApps || []).filter((app) => {
    const name = String(app.name || app.slug || "").toLowerCase();
    return app.connected && (name.includes("jellyseerr") || name.includes("overseerr") || name === "seerr");
  });
}

async function fetchSeerrSnapshot() {
  const integrations = await getIntegrations();
  const seerrApps = connectedSeerrApps(integrations);
  const requests = [];
  for (const app of seerrApps) {
    const backoffKey = `${app.instanceId}|${cleanUrl(app.values.url)}`;
    const waiting = seerrBackoff.get(backoffKey);
    if (waiting && Date.now() < waiting.until) continue;
    if (!app.values?.secret) continue; // no usable key (for example one that can no longer be decrypted)
    try {
      const response = await axios.get(`${cleanUrl(app.values.url)}/api/v1/request`, {
        timeout: 12000,
        headers: { "X-Api-Key": app.values.secret },
        // Seerr 3.x rejects unknown query parameters (skipCount gave a 400).
        params: { take: 100, skip: 0, sort: "added" },
      });
      const rows = response.data?.results || response.data || [];
      for (const row of Array.isArray(rows) ? rows : []) {
        const media = row.media || {};
        requests.push({
          id: row.id,
          title: media.title || media.name || row.title || "Request",
          status: row.status,
          mediaType: media.mediaType || row.type,
          tmdb: media.tmdbId,
          tvdb: media.tvdbId,
          requestedBy: row.requestedBy?.displayName || row.requestedBy?.jellyfinUsername || row.user?.jellyfinUsername || "",
          jellyfinItemId: media.jellyfinItemId || media.jellyfinMediaId,
          openUrl: `${cleanUrl(app.values.url)}/${media.mediaType === "tv" ? "tv" : "movie"}/${media.tmdbId || media.tvdbId || ""}`,
          source: app.name,
          sourceId: app.instanceId,
        });
      }
      seerrBackoff.delete(backoffKey);
    } catch (error) {
      if (!waiting) console.warn("[command-center] Seerr snapshot failed:", error.message, "- retrying with backoff");
      const wait = Math.min(waiting ? waiting.wait * 2 : 30000, 300000);
      seerrBackoff.set(backoffKey, { wait, until: Date.now() + wait });
    }
  }
  return requests;
}

// ---- widget artwork --------------------------------------------------------------------
// TMDB artwork is public HTTPS, so it shows on any dashboard. Jellyfin posters go through
// JellyGlance's public image proxy, rooted at JS_PUBLIC_URL / the External URL setting, or
// else the address the widget called (fine on HTTP dashboards; an HTTPS dashboard needs
// JellyGlance on HTTPS too, or the browser blocks the image as mixed content).

const SEERR_MEDIA_TTL_MS = 6 * 60 * 60 * 1000;
const seerrMediaCache = new Map();

// Arr artwork URLs come from the *arr API; keep only plain http(s) ones.
function artworkUrl(value) {
  if (!value) return "";
  try {
    return toSafeHttpUrl(String(value)) || "";
  } catch {
    return "";
  }
}

function tmdbImage(path, size = "w342") {
  return path ? `${require("./tmdb-image").tmdbImageBase()}/${size}${path}` : "";
}

// Jellyfin posters are only worth sending when the dashboard's browser can load them: a
// configured public URL (the admin vouched for it), an HTTPS request, or ?posters=1 on the
// widget URL for plain-HTTP dashboards. A plain-HTTP fallback on an HTTPS dashboard is
// blocked as mixed content and shows a broken image, so the template's logo is better.
async function widgetImageBase(requestBase = "", { forcePosters = false } = {}) {
  const settings = await getSettings().catch(() => ({}));
  const configured = resolvePublicBase({ settings });
  if (configured) return configured;
  const base = resolvePublicBase({ assetBase: requestBase });
  return base && (forcePosters || base.startsWith("https://")) ? base : "";
}

// Where a widget's poster click goes. Navigation is not mixed content, so unlike images this
// works from an HTTPS dashboard to a plain-HTTP JellyGlance.
async function widgetLinkBase(requestBase = "") {
  const settings = await getSettings().catch(() => ({}));
  return resolvePublicBase({ assetBase: requestBase, settings });
}

function jellyfinPoster(base, itemId, width = 300) {
  return base ? posterSrc(base, itemId, { width, quality: 85 }) : "";
}

// A Jellyfin profile picture through the public proxy; empty (initials in the template) when the
// user has none or the dashboard could not load it.
function jellyfinAvatar(base, userId, imageTag) {
  if (!base || !userId || !imageTag) return "";
  return `${base}/proxy/Users/Images/Primary/?id=${encodeURIComponent(userId)}&tag=${encodeURIComponent(imageTag)}&fillWidth=96&quality=85`;
}

// Title, year and artwork for one TMDB id, through the first connected Seerr. Cached, and
// failures cache as empty for a while too, so a dashboard refresh never hammers Seerr.
async function seerrMediaDetails(app, mediaType, tmdbId) {
  if (!app || !tmdbId) return null;
  const kind = mediaType === "tv" ? "tv" : "movie";
  const key = `${app.instanceId}|${kind}|${tmdbId}`;
  const cached = seerrMediaCache.get(key);
  if (cached && Date.now() - cached.at < SEERR_MEDIA_TTL_MS) return cached.value;
  let value = null;
  try {
    const response = await axios.get(`${cleanUrl(app.values.url)}/api/v1/${kind}/${encodeURIComponent(tmdbId)}`, {
      timeout: 8000,
      headers: { "X-Api-Key": app.values.secret },
    });
    const media = response.data || {};
    value = {
      title: media.title || media.name || "",
      year: String(media.releaseDate || media.firstAirDate || "").slice(0, 4) || null,
      poster: tmdbImage(media.posterPath),
      backdrop: tmdbImage(media.backdropPath, "w780"),
    };
  } catch {
    value = null;
  }
  seerrMediaCache.set(key, { at: Date.now(), value });
  if (seerrMediaCache.size > 500) seerrMediaCache.delete(seerrMediaCache.keys().next().value);
  return value;
}

// HTTPS TMDB posters for Jellyfin items, so posters show on HTTPS dashboards even when
// JellyGlance itself is plain HTTP on the LAN. Jellyfin gives the TMDB id (the series' id for
// episodes); Seerr gives the poster path. Cached per item; items without either fall back.
const itemPosterCache = new Map();
// Only what the lookup reads; the default field list (media sources, people, …) made a busy
// Jellyfin take ~20s per call.
const POSTER_LOOKUP_FIELDS = "ProviderIds,SeriesId";

async function tmdbPostersForItems(itemIds = []) {
  const ids = [...new Set(itemIds.filter(Boolean).map(String))];
  const result = new Map();
  const missing = [];
  for (const id of ids) {
    const cached = itemPosterCache.get(id);
    if (cached && Date.now() - cached.at < SEERR_MEDIA_TTL_MS) result.set(id, cached.value);
    else missing.push(id);
  }
  if (!missing.length) return result;
  const app = connectedSeerrApps(await getIntegrations().catch(() => ({})))[0];
  if (!app) return result;
  const items = await jellyfinApi.getItemsByID({ ids: missing.join(","), params: { limit: missing.length, fields: POSTER_LOOKUP_FIELDS } }).catch(() => []);
  const byId = new Map((Array.isArray(items) ? items : []).map((item) => [String(item.Id), item]));
  const seriesIds = [...new Set([...byId.values()].filter((item) => item.SeriesId && !item.ProviderIds?.Tmdb).map((item) => String(item.SeriesId)))];
  const series = seriesIds.length
    ? new Map(((await jellyfinApi.getItemsByID({ ids: seriesIds.join(","), params: { limit: seriesIds.length, fields: POSTER_LOOKUP_FIELDS } }).catch(() => [])) || []).map((item) => [String(item.Id), item]))
    : new Map();
  await Promise.all(
    missing.map(async (id) => {
      const item = byId.get(id);
      const source = item && !item.ProviderIds?.Tmdb && item.SeriesId ? series.get(String(item.SeriesId)) : item;
      const tmdbId = source?.ProviderIds?.Tmdb;
      const mediaType = source?.Type === "Movie" ? "movie" : "tv";
      const details = tmdbId ? await seerrMediaDetails(app, mediaType, tmdbId) : null;
      const value = { poster: details?.poster || "", backdrop: details?.backdrop || "" };
      // Only remember answers Jellyfin actually gave; a lookup made before the Jellyfin client
      // is ready (or while it is down) returns nothing and must be retried on the next refresh.
      if (item) itemPosterCache.set(id, { at: Date.now(), value });
      result.set(id, value);
    })
  );
  if (itemPosterCache.size > 2000) itemPosterCache.delete(itemPosterCache.keys().next().value);
  return result;
}

// TMDB first, then the Jellyfin proxy when the dashboard can load it, else empty (logo).
// resolver(id) gives the poster; resolver.backdrop(id) the TMDB backdrop (empty when unknown).
async function posterResolver(base, itemIds) {
  let partial = false;
  const tmdb = await withinDeadline(tmdbPostersForItems(itemIds).catch(() => new Map()), () => {
    partial = true;
    return new Map();
  });
  const resolve = (itemId) => (itemId && tmdb.get(String(itemId))?.poster) || jellyfinPoster(base, itemId);
  resolve.backdrop = (itemId) => (itemId && tmdb.get(String(itemId))?.backdrop) || "";
  resolve.partial = partial;
  return resolve;
}

function seerrStatusLabel(status) {
  const value = String(status ?? "").toLowerCase();
  if (value === "1" || value.includes("pend")) return "Pending";
  if (value === "2" || value.includes("approv")) return "Approved";
  if (value === "3" || value.includes("declin")) return "Declined";
  if (value === "4" || value.includes("fail")) return "Failed";
  if (value === "5" || value.includes("complet") || value.includes("avail")) return "Available";
  return status == null || status === "" ? "" : String(status);
}

function stitchName(item) {
  return item.Name || item.SeriesName || item.title || item.name || "";
}

async function buildItemGlance(itemId) {
  const item = await loadItem(itemId);
  if (!item) return null;
  const name = stitchName(item);
  const [requests, integrationData, integrations] = await Promise.all([
    fetchSeerrSnapshot(),
    getIntegrationData(),
    getIntegrations(),
  ]);
  const downloads = integrationData.downloads?.items || [];
  const request = requests.find((row) => String(row.jellyfinItemId || "") === String(itemId)) || bestMatch(name, requests, (row) => row.title);
  const download = bestMatch(name, downloads, (row) => row.name);
  const calendarHit = bestMatch(name, integrationData.calendar?.releases || [], (row) => row.title);
  const thirdParty = integrations.thirdParty || [];
  const tdarr = thirdParty.find((app) => String(app.name || "").toLowerCase().includes("tdarr"));
  const maintainerr = thirdParty.find((app) => String(app.name || "").toLowerCase().includes("maintainerr"));
  const kometa = thirdParty.find((app) => String(app.name || "").toLowerCase().includes("kometa"));
  const unpackerr = thirdParty.find((app) => String(app.name || "").toLowerCase().includes("unpackerr"));

  return {
    item: {
      id: item.Id || item.EpisodeId || itemId,
      name,
      type: item.Type,
      year: item.ProductionYear,
      library: item.LibraryName,
    },
    jellyfin: { available: true, id: item.Id || item.EpisodeId || itemId },
    request: request
      ? {
          id: request.id,
          title: request.title,
          status: request.status,
          source: request.source,
          openUrl: request.openUrl,
          mediaType: request.mediaType,
          tmdb: request.tmdb,
          tvdb: request.tvdb,
        }
      : null,
    download: download
      ? { id: download.id, name: download.name, client: download.client, state: download.state, progress: download.progress }
      : null,
    arr: calendarHit
      ? {
          title: calendarHit.title,
          service: calendarHit.service,
          date: calendarHit.date,
          hasFile: calendarHit.hasFile,
          tmdb: calendarHit.tmdbId || calendarHit.tmdb,
          tvdb: calendarHit.tvdbId || calendarHit.tvdb,
        }
      : null,
    tdarr: tdarr ? { connected: Boolean(tdarr.connected), name: tdarr.name } : null,
    maintainerr: maintainerr ? { connected: Boolean(maintainerr.connected), name: maintainerr.name } : null,
    kometa: kometa ? { connected: Boolean(kometa.connected), name: kometa.name } : null,
    unpackerr: unpackerr ? { connected: Boolean(unpackerr.connected), name: unpackerr.name } : null,
  };
}

async function stitchDownloads() {
  const [requests, integrationData] = await Promise.all([fetchSeerrSnapshot(), getIntegrationData()]);
  const downloads = cleanuparr.annotateDownloads(integrationData.downloads?.items || [], integrationData.cleanuparr);
  return downloads.map((item) => {
    const request = bestMatch(item.name, requests, (row) => row.title);
    return {
      ...item,
      request: request
        ? {
            id: request.id,
            title: request.title,
            status: request.status,
            source: request.source,
            requestedBy: request.requestedBy,
            jellyfinItemId: request.jellyfinItemId,
          }
        : null,
    };
  });
}

async function buildLibraryStorage() {
  const libraries = await db
    .query(
      `SELECT l."Id", l."Name",
              COALESCE(SUM(info."Size"), 0)::bigint AS "Size",
              COUNT(i."Id")::int AS "Items"
       FROM jf_libraries l
       LEFT JOIN jf_library_items i ON i."ParentId" = l."Id" AND i.archived = false
       LEFT JOIN jf_item_info info ON info."Id" = i."Id"
       GROUP BY l."Id", l."Name"
       ORDER BY COALESCE(SUM(info."Size"), 0) DESC`
    )
    .then((res) => res.rows);
  const calendar = (await getIntegrationData()).calendar?.releases || [];
  const upcomingBytes = calendar.filter((row) => !row.hasFile).length * 1.4 * 1024 * 1024 * 1024;
  return {
    libraries: libraries.map((row) => ({
      id: row.Id,
      name: row.Name,
      bytes: Number(row.Size || 0),
      size: formatBytes(row.Size),
      items: row.Items,
    })),
    totalBytes: libraries.reduce((sum, row) => sum + Number(row.Size || 0), 0),
    totalLabel: formatBytes(libraries.reduce((sum, row) => sum + Number(row.Size || 0), 0)),
    upcomingEstimate: formatBytes(upcomingBytes),
    upcomingCount: calendar.filter((row) => !row.hasFile).length,
  };
}

async function buildOpsDigest() {
  const [healthRow, integrationData, deliveries, audit] = await Promise.all([
    db.query('SELECT settings FROM app_config WHERE "ID"=1').then((res) => res.rows[0]?.settings || {}),
    getIntegrationData(),
    getWebhookDeliveryHistory(),
    getAuditLog(),
  ]);
  const downloads = integrationData.downloads?.items || [];
  const stuck = downloads.filter((item) => {
    const state = String(item.state || "").toLowerCase();
    return item.stalled || state.includes("fail") || state.includes("error") || state.includes("stall") || (Number(item.progress) > 0 && Number(item.progress) < 100 && state.includes("paus"));
  });
  const webhookFails = (deliveries || []).filter((row) => !row.ok).slice(0, 8);
  const recentFails = (audit || []).filter((row) => String(row.action || "").includes("fail")).slice(0, 6);
  const lockedSecrets = await require("./secret-rekey").getLockedSecretStatus().catch(() => ({ locked: 0 }));
  const items = [
    ...(lockedSecrets.locked > 0
      ? [{ type: "secrets", label: `${lockedSecrets.locked} saved key${lockedSecrets.locked === 1 ? "" : "s"} from a restored backup need unlocking`, to: "/settings/backup" }]
      : []),
    ...stuck.map((item) => ({ type: "download", label: item.stalledReason ? `${item.name}: ${item.stalledReason}` : `${item.name} is ${item.state}`, to: "/downloads" })),
    ...webhookFails.map((row) => ({ type: "webhook", label: `${row.name || "Webhook"} delivery failed`, to: "/settings/webhooks" })),
    ...recentFails.map((row) => ({ type: "audit", label: row.action, to: "/settings/health" })),
  ];
  return {
    ok: items.length === 0,
    count: items.length,
    items: items.slice(0, 12),
    generatedAt: new Date().toISOString(),
    backupAgeHint: healthRow?.lastBackup || null,
  };
}

function listWidgetCatalog() {
  return {
    jellyglance: true,
    auth: {
      header: "x-api-token",
      settings: "Settings → API Key",
    },
    snapshot: "/api/widgets/homepage",
    endpoints: [
      { path: "/api/widgets", method: "GET", summary: "Catalog of token-auth widget endpoints" },
      { path: "/api/widgets/homepage", method: "GET", summary: "Dashboard snapshot: sessions, catalog, downloads, digest, storage, invites, calendar" },
      { path: "/api/widgets/catalog", method: "GET", summary: "Movies, shows, episodes, and items added this week" },
      { path: "/api/widgets/storage", method: "GET", summary: "Library storage total and upcoming Arr estimate" },
      { path: "/api/widgets/sessions", method: "GET", summary: "Recent, today, and 24h playback counts" },
      { path: "/api/widgets/nowplaying", method: "GET", summary: "Live Jellyfin sessions playing right now" },
      { path: "/api/widgets/viewers", method: "GET", summary: "Distinct viewers today and synced user count" },
      { path: "/api/widgets/users", method: "GET", summary: "User roster with last activity" },
      { path: "/api/widgets/activity", method: "GET", summary: "Latest playback rows" },
      { path: "/api/widgets/watch", method: "GET", summary: "Watch-time totals for today, week, and all time" },
      { path: "/api/widgets/statistics", method: "GET", summary: "Top titles and users this week" },
      { path: "/api/widgets/recent", method: "GET", summary: "Recently added library titles" },
      { path: "/api/widgets/libraries", method: "GET", summary: "Per-library sizes and catalog totals" },
      { path: "/api/widgets/repair", method: "GET", summary: "Missing posters, runtime, and unmatched imports" },
      { path: "/api/widgets/downloads", method: "GET", summary: "Queue counts plus a compact item list" },
      { path: "/api/widgets/stalled", method: "GET", summary: "Stalled or failed download items" },
      { path: "/api/widgets/stitched", method: "GET", summary: "Cached download queue without a live Seerr call" },
      { path: "/api/widgets/calendar", method: "GET", summary: "Arr releases today and upcoming" },
      { path: "/api/widgets/today", method: "GET", summary: "Arr releases due today" },
      { path: "/api/widgets/requests", method: "GET", summary: "Seerr request counts by status" },
      { path: "/api/widgets/issues", method: "GET", summary: "Seerr issue counts by status" },
      { path: "/api/widgets/invites", method: "GET", summary: "Cached Wizarr invite links" },
      { path: "/api/widgets/autobrr", method: "GET", summary: "Cached autobrr release hits" },
      { path: "/api/widgets/cleanuparr", method: "GET", summary: "Cleanuparr strikes, removals and health" },
      { path: "/api/widgets/transcodes", method: "GET", summary: "Tdarr active, queued, and error counts" },
      { path: "/api/widgets/maintainerr", method: "GET", summary: "Maintainerr cleanup counts and reclaimable size" },
      { path: "/api/widgets/automation", method: "GET", summary: "Latest integration health results" },
      { path: "/api/widgets/devices", method: "GET", summary: "Known Jellyfin client devices" },
      { path: "/api/widgets/health", method: "GET", summary: "Digest, live Jellyfin ping, and backup hint" },
      { path: "/api/widgets/digest", method: "GET", summary: "Ops digest items that need attention" },
      { path: "/api/widgets/backup", method: "GET", summary: "Last backup hint and destination kind" },
      { path: "/api/widgets/webhooks", method: "GET", summary: "Recent webhook deliveries" },
      { path: "/api/widgets/jobs", method: "GET", summary: "Latest Glance task runs" },
      { path: "/api/widgets/jellyfin-jobs", method: "GET", summary: "Live Jellyfin scheduled tasks" },
      { path: "/api/widgets/newsletter", method: "GET", summary: "Last newsletter send and next digest" },
      { path: "/api/widgets/sessions/stop", method: "POST", summary: "Stop a live Jellyfin session (widgets-write)" },
      { path: "/api/widgets/downloads/pause", method: "POST", summary: "Pause or resume a download (widgets-write)" },
      { path: "/api/widgets/requests/actions", method: "POST", summary: "Approve, decline, or retry a Seerr request (widgets-write)" },
      { path: "/api/widgets/repair/refresh", method: "POST", summary: "Refresh a Jellyfin item (widgets-write)" },
      { path: "/api/ops-digest", method: "GET", summary: "Ops items that need attention" },
      { path: "/api/library-storage", method: "GET", summary: "Per-library sizes and upcoming estimate" },
      { path: "/api/downloads/stitched", method: "GET", summary: "Download queue matched to Seerr requests" },
      { path: "/api/jellyfin/status", method: "GET", summary: "Live Jellyfin reachability and version" },
      { path: "/api/item-glance/:id", method: "GET", summary: "One title across Jellyfin, Seerr, Arr, and downloads" },
    ],
  };
}

function queryCount(sql) {
  return db
    .query(sql)
    .then((result) => Number(result.rows[0]?.count || 0))
    .catch(() => 0);
}

function isStalledDownload(item) {
  const state = String(item.state || "").toLowerCase();
  return Boolean(item.stalled || state.includes("fail") || state.includes("error") || state.includes("stall"));
}

function sameCalendarDay(value, now = new Date()) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return false;
  return date.getFullYear() === now.getFullYear() && date.getMonth() === now.getMonth() && date.getDate() === now.getDate();
}

function compactDownload(item) {
  return {
    id: item.id || item.hash || item.nzoId || "",
    name: item.name || item.title || "Download",
    state: item.state || "",
    progress: Number(item.progress || 0),
    stalled: isStalledDownload(item),
    paused: /paus|stop/i.test(String(item.state || "")),
  };
}

function compactRelease(row) {
  return {
    title: row.seriesTitle || row.title || "Release",
    subtitle: row.subtitle || "",
    service: row.instanceLabel || row.service || "",
    network: row.network || "",
    date: row.date || null,
    hasFile: Boolean(row.hasFile),
    poster: artworkUrl(row.posterUrl),
    backdrop: artworkUrl(row.backdropUrl),
  };
}

async function loadPlaybackCounts() {
  const [sessionsRecent, sessionsToday, sessionsDay, viewersToday, users] = await Promise.all([
    queryCount(`SELECT count(*)::int AS count FROM jf_playback_activity WHERE "ActivityDateInserted" > NOW() - INTERVAL '15 minutes'`),
    queryCount(`SELECT count(*)::int AS count FROM jf_playback_activity WHERE "ActivityDateInserted" >= CURRENT_DATE`),
    queryCount(`SELECT count(*)::int AS count FROM jf_playback_activity WHERE "ActivityDateInserted" > NOW() - INTERVAL '24 hours'`),
    queryCount(`SELECT count(DISTINCT "UserId")::int AS count FROM jf_playback_activity WHERE "ActivityDateInserted" >= CURRENT_DATE`),
    queryCount(`SELECT count(*)::int AS count FROM jf_users`),
  ]);
  return { sessionsRecent, sessionsToday, sessionsDay, viewersToday, users };
}

// A backdrop for widget banners: the first of the given Jellyfin ids TMDB knows a backdrop for.
async function bannerFor(itemIds = []) {
  const ids = itemIds.filter(Boolean).slice(0, 6);
  if (!ids.length) return "";
  const resolve = await posterResolver("", ids).catch(() => null);
  return (resolve && ids.map((id) => resolve.backdrop(id)).find(Boolean)) || "";
}

async function buildHomepageWidgets() {
  const [playback, addedWeek, catalog, digest, storage, integrationData, settings] = await Promise.all([
    loadPlaybackCounts(),
    queryCount(`SELECT count(*)::int AS count FROM jf_library_items WHERE archived = false AND "DateCreated" > NOW() - INTERVAL '7 days'`),
    db
      .query(
        `SELECT
            COALESCE(sum(CASE WHEN "CollectionType" = 'movies' THEN "Library_Count" ELSE 0 END), 0)::int AS movies,
            COALESCE(sum(CASE WHEN "CollectionType" = 'tvshows' THEN "Library_Count" ELSE 0 END), 0)::int AS shows,
            COALESCE(sum(CASE WHEN "CollectionType" = 'tvshows' THEN "Episode_Count" ELSE 0 END), 0)::int AS episodes,
            ${catalogCountSql({ quoted: false })},
            COALESCE(count(*) FILTER (WHERE archived = false), 0)::int AS libraries
         FROM js_library_stats_overview`
      )
      .then((result) => result.rows[0] || {})
      .catch(() => ({})),
    buildOpsDigest(),
    buildLibraryStorage(),
    getIntegrationData(),
    getSettings().catch(() => ({})),
  ]);
  const downloads = integrationData.downloads?.items || [];
  const upcoming = (integrationData.calendar?.releases || []).filter((row) => !row.hasFile);
  const lastSeen = settings.JellyfinLastSeen || {};
  const seenAt = lastSeen.at ? new Date(lastSeen.at).getTime() : 0;
  const jellyfinOk = Boolean(lastSeen.version) && (Date.now() - seenAt < 36 * 60 * 60 * 1000 || !seenAt);
  return {
    jellyglance: true,
    sessionsRecent: playback.sessionsRecent,
    sessionsToday: playback.sessionsToday,
    sessionsDay: playback.sessionsDay,
    viewersToday: playback.viewersToday,
    users: playback.users,
    libraries: Number(catalog.libraries || storage.libraries?.length || 0),
    movies: Number(catalog.movies || 0),
    shows: Number(catalog.shows || 0),
    episodes: Number(catalog.episodes || 0),
    ...catalogCounts(catalog, { quoted: false }),
    addedWeek,
    downloads: downloads.filter((item) => Number(item.progress || 0) < 100).length,
    downloadTotal: downloads.length,
    stalled: downloads.filter(isStalledDownload).length,
    digest: digest.count,
    digestOk: Boolean(digest.ok),
    storage: storage.totalLabel,
    storageBytes: Number(storage.totalBytes || 0),
    invites: (integrationData.invites?.items || []).length,
    calendarUpcoming: upcoming.length,
    calendarToday: upcoming.filter((row) => sameCalendarDay(row.date)).length,
    autobrr: (integrationData.autobrr?.hits || []).length,
    jellyfinOk,
    jellyfinName: lastSeen.name || "",
    jellyfinVersion: lastSeen.version || "",
    backupAt: digest.backupAgeHint || null,
    banner: await bannerFor((await latestFromJellyfin().catch(() => [])).map((row) => row.posterId)),
    updatedAt: new Date().toISOString(),
  };
}

async function buildSessionWidgets() {
  const playback = await loadPlaybackCounts();
  return {
    jellyglance: true,
    recent: playback.sessionsRecent,
    today: playback.sessionsToday,
    last24h: playback.sessionsDay,
    viewersToday: playback.viewersToday,
    users: playback.users,
    updatedAt: new Date().toISOString(),
  };
}

async function buildDownloadWidgets() {
  const downloads = (await getIntegrationData()).downloads?.items || [];
  const active = downloads.filter((item) => Number(item.progress || 0) < 100);
  return {
    jellyglance: true,
    active: active.length,
    stalled: downloads.filter(isStalledDownload).length,
    total: downloads.length,
    items: active.slice(0, 8).map(compactDownload),
    updatedAt: new Date().toISOString(),
  };
}

async function buildCalendarWidgets() {
  const [integrationData, storage] = await Promise.all([getIntegrationData(), buildLibraryStorage()]);
  const upcoming = (integrationData.calendar?.releases || [])
    .filter((row) => !row.hasFile)
    .slice()
    .sort((left, right) => new Date(left.date || 0) - new Date(right.date || 0));
  return {
    jellyglance: true,
    upcoming: upcoming.length,
    today: upcoming.filter((row) => sameCalendarDay(row.date)).length,
    estimate: storage.upcomingEstimate || "",
    items: upcoming.slice(0, 8).map(compactRelease),
    banner: upcoming.slice(0, 8).map(compactRelease).map((row) => row.backdrop).find(Boolean) || "",
    updatedAt: new Date().toISOString(),
  };
}

async function buildLibraryWidgets() {
  const storage = await buildLibraryStorage();
  return {
    jellyglance: true,
    totalLabel: storage.totalLabel,
    totalBytes: Number(storage.totalBytes || 0),
    upcomingCount: Number(storage.upcomingCount || 0),
    upcomingEstimate: storage.upcomingEstimate || "",
    libraries: storage.libraries || [],
    updatedAt: new Date().toISOString(),
  };
}

async function buildHealthWidgets() {
  const [digest, status] = await Promise.all([buildOpsDigest(), getJellyfinStatus().catch(() => ({ ok: false }))]);
  return {
    jellyglance: true,
    digestOk: Boolean(digest.ok),
    digest: digest.count,
    items: (digest.items || []).slice(0, 8),
    jellyfinOk: Boolean(status.ok),
    jellyfinName: status.name || "",
    jellyfinVersion: status.version || "",
    backupAt: digest.backupAgeHint || null,
    updatedAt: new Date().toISOString(),
  };
}

async function buildRequestWidgets(options = {}) {
  // eslint-disable-next-line no-unused-vars
  const { partial, ...payload } = await cachedWidget(`requests|${options.requestBase || ""}`, () => buildRequestPayload(options));
  return { ...payload, banner: payload.items.map((row) => row.backdrop).find(Boolean) || "" };
}

async function buildRequestPayload(options = {}) {
  const [rows, integrations, links] = await Promise.all([
    fetchSeerrSnapshot().catch(() => []),
    getIntegrations().catch(() => ({})),
    widgetLinkBase(options.requestBase),
  ]);
  const appsById = new Map(connectedSeerrApps(integrations).map((app) => [app.instanceId, app]));
  // Seerr request statuses: 1 pending, 2 approved, 3 declined, 4 failed, 5 completed (available).
  // Counted with the same mapping as the row labels, so 3 is no longer counted as available.
  const counts = { total: rows.length, pending: 0, approved: 0, available: 0, declined: 0, failed: 0, other: 0 };
  const countKey = { Pending: "pending", Approved: "approved", Available: "available", Declined: "declined", Failed: "failed" };
  for (const row of rows) {
    counts[countKey[seerrStatusLabel(row.status)] || "other"] += 1;
  }
  // Seerr's request list has no titles, only TMDB ids: resolve the shown rows for a title and poster.
  let partial = false;
  const items = await Promise.all(
    rows.slice(0, 8).map(async (row) => {
      const details = await withinDeadline(seerrMediaDetails(appsById.get(row.sourceId), row.mediaType, row.tmdb), () => {
        partial = true;
        return null;
      });
      return {
        id: row.id,
        sourceId: row.sourceId || "",
        title: details?.title || row.title,
        year: details?.year || null,
        mediaType: row.mediaType === "tv" ? "tv" : "movie",
        status: row.status,
        statusLabel: seerrStatusLabel(row.status),
        source: row.source || "",
        requestedBy: row.requestedBy || "",
        poster: details?.poster || "",
        backdrop: details?.backdrop || "",
        link: requestsHref(links, row.id),
      };
    })
  );
  return {
    jellyglance: true,
    ...counts,
    items,
    partial,
    updatedAt: new Date().toISOString(),
  };
}

function widgetPayload(extra) {
  return { jellyglance: true, ...extra, updatedAt: new Date().toISOString() };
}

function hoursFromSeconds(seconds) {
  return Number((Number(seconds || 0) / 3600).toFixed(1));
}

function latestHealthById(history = []) {
  const latest = [];
  const seen = new Set();
  for (const row of history) {
    const id = row.instanceId || row.name;
    if (!id || seen.has(id)) continue;
    seen.add(id);
    latest.push(row);
  }
  return latest;
}

function findThirdParty(integrations, needle) {
  return (integrations.thirdParty || []).find((app) => String(app.name || app.slug || "").toLowerCase().includes(needle));
}

// eslint-disable-next-line no-unused-vars -- existing code, kept unchanged
function compactHealth(app, history) {
  const latest = history.find((row) => row.instanceId && row.instanceId === app?.instanceId) || history.find((row) => row.name && app?.name && row.name === app.name);
  return {
    connected: Boolean(app?.connected),
    name: app?.name || "",
    ok: latest ? Boolean(latest.ok) : Boolean(app?.connected),
    message: latest?.message || (app?.connected ? "Connected" : "Not connected"),
    checkedAt: latest?.checkedAt || null,
  };
}

async function loadCatalogCounts() {
  const [addedWeek, catalog] = await Promise.all([
    queryCount(`SELECT count(*)::int AS count FROM jf_library_items WHERE archived = false AND "DateCreated" > NOW() - INTERVAL '7 days'`),
    db
      .query(
        `SELECT
            COALESCE(sum(CASE WHEN "CollectionType" = 'movies' THEN "Library_Count" ELSE 0 END), 0)::int AS movies,
            COALESCE(sum(CASE WHEN "CollectionType" = 'tvshows' THEN "Library_Count" ELSE 0 END), 0)::int AS shows,
            COALESCE(sum(CASE WHEN "CollectionType" = 'tvshows' THEN "Episode_Count" ELSE 0 END), 0)::int AS episodes,
            ${catalogCountSql({ quoted: false })},
            COALESCE(count(*) FILTER (WHERE archived = false), 0)::int AS libraries
         FROM js_library_stats_overview`
      )
      .then((result) => result.rows[0] || {})
      .catch(() => ({})),
  ]);
  return {
    movies: Number(catalog.movies || 0),
    shows: Number(catalog.shows || 0),
    episodes: Number(catalog.episodes || 0),
    ...catalogCounts(catalog, { quoted: false }),
    libraries: Number(catalog.libraries || 0),
    addedWeek,
  };
}

const countLabel = (value) => Number(value || 0).toLocaleString("en-GB");

// Catalog: the totals plus what makes them readable on a dashboard — formatted numbers, the
// other media types, total video runtime, what arrived lately, and the newest posters.
async function buildCatalogWidgets(options = {}) {
  const [counts, extra, newest] = await Promise.all([
    loadCatalogCounts(),
    db
      .query(
        `SELECT
            (SELECT count(*) FROM jf_library_items WHERE archived = false AND "Type" = 'Audio')::int AS songs,
            (SELECT count(*) FROM jf_library_items WHERE archived = false AND "Type" = 'MusicAlbum')::int AS albums,
            (SELECT COALESCE(sum("RunTimeTicks"), 0) FROM jf_library_items WHERE archived = false AND "Type" = 'Movie')::float8 AS "movieTicks",
            (SELECT COALESCE(sum("RunTimeTicks"), 0) FROM jf_library_episodes WHERE archived = false)::float8 AS "episodeTicks",
            (SELECT count(*) FROM jf_library_items WHERE archived = false AND "Type" = 'Movie' AND "DateCreated" > NOW() - INTERVAL '7 days')::int AS "moviesWeek",
            (SELECT count(*) FROM jf_library_episodes WHERE archived = false AND "DateCreated" > NOW() - INTERVAL '7 days')::int AS "episodesWeek",
            (SELECT count(*) FROM jf_library_items WHERE archived = false AND "Type" IN ('Movie', 'Series') AND "DateCreated" > NOW() - INTERVAL '30 days')::int
              + (SELECT count(*) FROM jf_library_episodes WHERE archived = false AND "DateCreated" > NOW() - INTERVAL '30 days')::int AS "addedMonth"`
      )
      .then((result) => result.rows[0] || {})
      .catch(() => ({})),
    latestFromJellyfin().catch(() => []),
  ]);
  const movieHours = Math.round(Number(extra.movieTicks || 0) / 36e9);
  const tvHours = Math.round(Number(extra.episodeTicks || 0) / 36e9);
  const hours = movieHours + tvHours;
  const base = await widgetImageBase(options.requestBase, { forcePosters: options.forcePosters });
  const shelf = newest.filter((item) => item.type === "Movie" || item.type === "Series").slice(0, 6);
  const poster = await posterResolver(base, shelf.map((row) => row.posterId));
  const links = await widgetLinkBase(options.requestBase);
  const others = [
    ["Songs", extra.songs],
    ["Albums", extra.albums],
    ["Books", counts.books],
    ["Music videos", counts.musicVideos],
    ["Home videos", counts.homeVideos],
    ["Photos", counts.photos],
  ]
    .filter(([, value]) => Number(value) > 0)
    .map(([label, value]) => ({ label, value: Number(value), valueLabel: countLabel(value) }));
  return widgetPayload({
    ...counts,
    moviesLabel: countLabel(counts.movies),
    showsLabel: countLabel(counts.shows),
    episodesLabel: countLabel(counts.episodes),
    songs: Number(extra.songs || 0),
    albums: Number(extra.albums || 0),
    others,
    runtimeHours: hours,
    runtimeLabel: hours >= 48 ? `${countLabel(Math.round(hours / 24))} days` : `${countLabel(hours)} hours`,
    runtimeHoursLabel: countLabel(hours),
    movieHours,
    tvHours,
    movieHoursLabel: countLabel(movieHours),
    tvHoursLabel: countLabel(tvHours),
    moviePercent: hours ? Math.round((movieHours / hours) * 100) : 0,
    tvPercent: hours ? 100 - Math.round((movieHours / hours) * 100) : 0,
    banner: shelf.map((row) => poster.backdrop(row.posterId)).find(Boolean) || "",
    moviesWeek: Number(extra.moviesWeek || 0),
    episodesWeek: Number(extra.episodesWeek || 0),
    addedMonth: Number(extra.addedMonth || 0),
    newest: shelf.map(({ posterId, ...row }) => ({ title: row.title, year: row.year, type: row.type, poster: poster(posterId), link: itemHref(links, posterId) })),
  });
}

async function buildStorageWidgets() {
  const storage = await buildLibraryStorage();
  return widgetPayload({
    totalLabel: storage.totalLabel,
    totalBytes: Number(storage.totalBytes || 0),
    upcomingCount: Number(storage.upcomingCount || 0),
    upcomingEstimate: storage.upcomingEstimate || "",
    libraryCount: (storage.libraries || []).length,
    libraries: (storage.libraries || [])
      .slice()
      .sort((left, right) => right.bytes - left.bytes)
      .slice(0, 6)
      .map((row) => ({
        name: row.name,
        size: row.size,
        percent: storage.totalBytes ? Math.max(1, Math.round((row.bytes / storage.totalBytes) * 100)) : 0,
      })),
  });
}

async function buildViewerWidgets() {
  const playback = await loadPlaybackCounts();
  return widgetPayload({
    viewersToday: playback.viewersToday,
    users: playback.users,
    today: playback.sessionsToday,
  });
}

async function buildUserWidgets(options = {}) {
  const base = await widgetImageBase(options.requestBase, { forcePosters: options.forcePosters });
  const [total, admins, activeToday, items] = await Promise.all([
    queryCount(`SELECT count(*)::int AS count FROM jf_users`),
    queryCount(`SELECT count(*)::int AS count FROM jf_users WHERE "IsAdministrator" = true`),
    queryCount(`SELECT count(*)::int AS count FROM jf_users WHERE "LastActivityDate" >= CURRENT_DATE`),
    db
      .query(
        `SELECT "Id" AS id, "Name" AS name, "LastActivityDate" AS "lastAt", "IsAdministrator" AS admin, "PrimaryImageTag" AS "imageTag"
         FROM jf_users
         ORDER BY "LastActivityDate" DESC NULLS LAST
         LIMIT 8`
      )
      .then((result) => result.rows)
      .catch(() => []),
  ]);
  return widgetPayload({
    users: total,
    admins,
    activeToday,
    items: items.map((row) => ({
      name: row.name || "User",
      lastAt: row.lastAt || null,
      admin: Boolean(row.admin),
      avatar: jellyfinAvatar(base, row.id, row.imageTag),
    })),
  });
}

async function buildActivityWidgets(options = {}) {
  const base = await widgetImageBase(options.requestBase, { forcePosters: options.forcePosters });
  const items = await db
    .query(
      `SELECT a."UserName" AS viewer, a."UserId" AS "userId", u."PrimaryImageTag" AS "imageTag",
              a."NowPlayingItemName" AS title, a."SeriesName" AS series, a."NowPlayingItemId" AS "itemId",
              a."PlayMethod" AS method, a."Client" AS client, a."DeviceName" AS device, a."PlaybackDuration" AS seconds,
              a."ActivityDateInserted" AS "playedAt"
       FROM jf_playback_activity a
       LEFT JOIN jf_users u ON u."Id" = a."UserId"
       ORDER BY a."ActivityDateInserted" DESC
       LIMIT 8`
    )
    .then((result) => result.rows)
    .catch(() => []);
  const poster = await posterResolver(base, items.map((row) => row.itemId));
  const links = await widgetLinkBase(options.requestBase);
  return widgetPayload({
    count: items.length,
    items: items.map((row) => ({
      viewer: row.viewer || "User",
      title: row.title || "Playback",
      series: row.series || "",
      method: row.method || "",
      client: row.client || "",
      device: row.device || "",
      minutes: Math.round(Number(row.seconds || 0) / 60),
      playedAt: row.playedAt || null,
      poster: poster(row.itemId),
      link: itemHref(links, row.itemId),
      avatar: jellyfinAvatar(base, row.userId, row.imageTag),
    })),
    banner: items.map((row) => poster.backdrop(row.itemId)).find(Boolean) || "",
  });
}

async function buildWatchWidgets() {
  const [today, week, all] = await Promise.all([
    db
      .query(`SELECT COALESCE(sum("PlaybackDuration"), 0)::bigint AS seconds FROM jf_playback_activity WHERE "ActivityDateInserted" >= CURRENT_DATE`)
      .then((result) => Number(result.rows[0]?.seconds || 0))
      .catch(() => 0),
    db
      .query(`SELECT COALESCE(sum("PlaybackDuration"), 0)::bigint AS seconds FROM jf_playback_activity WHERE "ActivityDateInserted" > NOW() - INTERVAL '7 days'`)
      .then((result) => Number(result.rows[0]?.seconds || 0))
      .catch(() => 0),
    db
      .query(`SELECT COALESCE(sum("PlaybackDuration"), 0)::bigint AS seconds FROM jf_playback_activity`)
      .then((result) => Number(result.rows[0]?.seconds || 0))
      .catch(() => 0),
  ]);
  return widgetPayload({
    hoursToday: hoursFromSeconds(today),
    hoursWeek: hoursFromSeconds(week),
    hoursAll: hoursFromSeconds(all),
    secondsToday: today,
    secondsWeek: week,
    secondsAll: all,
  });
}

const RECENT_TYPES = new Set(["Movie", "Series", "Episode", "Season", "BoxSet"]);

// Newest titles straight from Jellyfin (Items/Latest groups new episodes under their show), so
// the shelf only shows things that still exist; the synced table is the fallback when Jellyfin
// is unreachable.
// Stale-while-revalidate for slow widget sources (Seerr's request list, popularity queries):
// fresh for `freshMs`, then the last value is served at once while one refresh runs behind it.
const widgetCaches = new Map();

// A cold cache must not hold a dashboard up for a slow source (Homarr loads a board's widgets
// in one batch, so one slow widget stalls them all). The first call waits at most this long,
// answers with what is at hand, and the lookup carries on to fill the cache for the next poll.
const COLD_DEADLINE_MS = 2500;

function withinDeadline(promise, fallback, ms = COLD_DEADLINE_MS) {
  promise.catch(() => {});
  let timer;
  const late = new Promise((resolve) => {
    timer = setTimeout(() => resolve(typeof fallback === "function" ? fallback() : fallback), ms);
    timer.unref?.();
  });
  return Promise.race([promise, late]).finally(() => clearTimeout(timer));
}

function cachedWidget(key, load, freshMs = 60 * 1000) {
  const entry = widgetCaches.get(key) || { at: 0, value: undefined, pending: null };
  widgetCaches.set(key, entry);
  const refresh = () => {
    if (!entry.pending) {
      entry.pending = Promise.resolve()
        .then(load)
        .then((value) => {
          Object.assign(entry, { at: Date.now(), value });
          return value;
        })
        .finally(() => {
          entry.pending = null;
        });
    }
    return entry.pending;
  };
  if (entry.value !== undefined) {
    if (entry.value?.partial || Date.now() - entry.at > freshMs) refresh().catch(() => {});
    return Promise.resolve(entry.value);
  }
  return refresh();
}

const LATEST_FRESH_MS = 60 * 1000;
const latestCache = { at: 0, value: null, pending: null };

// Stale-while-revalidate: dashboards poll every ~30s and a busy Jellyfin can take many seconds
// to answer Items/Latest, so serve the last list at once and refresh it in the background.
async function latestFromJellyfin() {
  const refresh = () => {
    if (!latestCache.pending) {
      latestCache.pending = fetchLatestFromJellyfin()
        .then((value) => {
          if (value.length) Object.assign(latestCache, { at: Date.now(), value });
          return value;
        })
        .finally(() => {
          latestCache.pending = null;
        });
    }
    return latestCache.pending;
  };
  if (latestCache.value) {
    if (Date.now() - latestCache.at > LATEST_FRESH_MS) refresh().catch(() => {});
    return latestCache.value;
  }
  return withinDeadline(refresh(), () => latestFromDatabase());
}

async function fetchLatestFromJellyfin() {
  const items = await jellyfinApi.getRecentlyAdded({ limit: 40, fields: "DateCreated" }).catch(() => []);
  return (Array.isArray(items) ? items : [])
    .filter((item) => RECENT_TYPES.has(item.Type))
    .slice(0, 12)
    .map((item) => ({
      id: item.Id,
      posterId: item.SeriesId || item.Id,
      title: item.SeriesName || item.Name || "Title",
      episode: item.SeriesName && item.Name !== item.SeriesName ? item.Name : "",
      type: item.Type === "Episode" || item.Type === "Season" ? "Series" : item.Type,
      year: item.ProductionYear || null,
      rating: item.CommunityRating ? Number(Number(item.CommunityRating).toFixed(1)) : null,
      added: item.DateCreated || null,
    }));
}

async function latestFromDatabase() {
  const rows = await db
    .query(
      `SELECT "Id" AS id, "Name" AS title, "Type" AS type, "ProductionYear" AS year, "DateCreated" AS added,
              "CommunityRating" AS rating
       FROM jf_library_items
       WHERE archived = false
       ORDER BY "DateCreated" DESC NULLS LAST
       LIMIT 12`
    )
    .then((result) => result.rows)
    .catch(() => []);
  return rows.map((row) => ({
    id: row.id,
    posterId: row.id,
    title: row.title || "Title",
    episode: "",
    type: row.type || "",
    year: row.year || null,
    rating: row.rating ? Number(Number(row.rating).toFixed(1)) : null,
    added: row.added || null,
  }));
}

async function buildRecentWidgets(options = {}) {
  const base = await widgetImageBase(options.requestBase, { forcePosters: options.forcePosters });
  const live = await latestFromJellyfin();
  const items = live.length ? live : await latestFromDatabase();
  const poster = await posterResolver(base, items.map((row) => row.posterId));
  const links = await widgetLinkBase(options.requestBase);
  return widgetPayload({
    count: items.length,
    items: items.map(({ posterId, ...row }) => ({ ...row, poster: poster(posterId), link: itemHref(links, posterId) })),
    banner: items.map((row) => poster.backdrop(row.posterId)).find(Boolean) || "",
  });
}

async function buildStalledWidgets() {
  const downloads = (await getIntegrationData()).downloads?.items || [];
  const items = downloads.filter(isStalledDownload);
  return widgetPayload({
    stalled: items.length,
    items: items.slice(0, 8).map(compactDownload),
  });
}

async function buildStitchedWidgets() {
  const downloads = (await getIntegrationData()).downloads?.items || [];
  const active = downloads.filter((item) => Number(item.progress || 0) < 100);
  return widgetPayload({
    active: active.length,
    stalled: downloads.filter(isStalledDownload).length,
    total: downloads.length,
    items: downloads.slice(0, 8).map((item) => ({
      ...compactDownload(item),
      client: item.client || item.source || "",
    })),
  });
}

async function buildTodayWidgets() {
  const upcoming = ((await getIntegrationData()).calendar?.releases || [])
    .filter((row) => !row.hasFile && sameCalendarDay(row.date))
    .slice()
    .sort((left, right) => new Date(left.date || 0) - new Date(right.date || 0));
  return widgetPayload({
    today: upcoming.length,
    items: upcoming.slice(0, 8).map(compactRelease),
    banner: upcoming.slice(0, 8).map(compactRelease).map((row) => row.backdrop).find(Boolean) || "",
  });
}

async function buildInviteWidgets() {
  const invites = (await getIntegrationData()).invites || {};
  const items = invites.items || [];
  const active = items.filter((row) => {
    const status = String(row.status || "").toLowerCase();
    return status !== "used" && status !== "expired";
  });
  return widgetPayload({
    invites: items.length,
    active: active.length,
    items: items.slice(0, 8).map((row) => ({
      code: row.code || "",
      status: row.status || "",
      source: row.sourceName || "",
      expires: row.expires || null,
    })),
  });
}

async function buildAutobrrWidgets() {
  const hits = (await getIntegrationData()).autobrr?.hits || [];
  return widgetPayload({
    autobrr: hits.length,
    items: hits.slice(0, 8).map((row) => ({
      name: row.name || "Release",
      filter: row.filter || "",
      indexer: row.indexer || "",
      action: row.action || "",
    })),
  });
}

async function buildCleanuparrWidgets() {
  const snapshot = await cleanuparr.fetchCleanuparrSnapshot({ hours: 24 });
  return widgetPayload({
    cleanuparr: snapshot.totals.strikes,
    strikes: snapshot.totals.strikes,
    removals: snapshot.totals.removals,
    cleaned: snapshot.totals.cleaned,
    events: snapshot.totals.events,
    unhealthy: snapshot.totals.unhealthy,
    needsAttention: snapshot.totals.needsAttention + snapshot.totals.interventions,
    // What makes up needsAttention, so the number can be explained.
    attention: { failedJobs: snapshot.totals.failedJobs || 0, failingJobs: snapshot.totals.failingJobs || [], unhealthy: snapshot.totals.unhealthy, interventions: snapshot.totals.interventions },
    items: snapshot.recentEvents.slice(0, 8).map((event) => ({
      name: event.item || event.title,
      event: event.eventType,
      severity: event.severity,
      needsIntervention: Boolean(event.needsIntervention),
    })),
  });
}

async function buildTranscodeWidgets() {
  const integrations = await getIntegrations().catch(() => ({}));
  const tdarr = findThirdParty(integrations, "tdarr");
  if (!tdarr?.connected || !cleanUrl(tdarr.values?.url)) {
    return widgetPayload({
      connected: false,
      status: "Offline",
      ok: false,
      name: tdarr?.name || "",
      active: 0,
      queued: 0,
      errored: 0,
      items: [],
    });
  }
  const url = cleanUrl(tdarr.values.url);
  const headers = {
    Accept: "application/json",
    "Content-Type": "application/json",
    ...(tdarr.values?.secret ? { "x-api-key": tdarr.values.secret } : {}),
  };
  const [statusResponse, statsResponse, nodesResponse] = await Promise.all([
    axios.get(`${url}/api/v2/status`, { timeout: 8000, headers }).catch(() => null),
    axios
      .post(`${url}/api/v2/cruddb`, { data: { collection: "StatisticsJSONDB", mode: "getById", docID: "statistics" } }, { timeout: 8000, headers })
      .catch(() => ({ data: {} })),
    axios.get(`${url}/api/v2/get-nodes`, { timeout: 8000, headers }).catch(() => ({ data: {} })),
  ]);
  const statistics = Array.isArray(statsResponse.data) ? statsResponse.data[0] || {} : statsResponse.data || {};
  const queued =
    Number(statistics.table1ViewableCount ?? statistics.table1Count ?? 0) + Number(statistics.table4ViewableCount ?? statistics.table4Count ?? 0);
  const errored =
    Number(statistics.table3ViewableCount ?? statistics.table3Count ?? 0) + Number(statistics.table6ViewableCount ?? statistics.table6Count ?? 0);
  const nodes = nodesResponse.data?.data && typeof nodesResponse.data.data === "object" ? nodesResponse.data.data : nodesResponse.data || {};
  const items = [];
  for (const node of Object.values(nodes || {})) {
    if (!node || typeof node !== "object") continue;
    const workers = node.workers || node.Workers || {};
    const list = Array.isArray(workers) ? workers : Object.values(workers);
    for (const worker of list) {
      const file = String(worker?.file || worker?.filePath || worker?.originalFile || "").trim();
      if (!file) continue;
      items.push({
        name: file.split(/[\\/]/).pop(),
        node: node.nodeName || node.name || "",
      });
    }
  }
  const statusOk = Boolean(statusResponse?.data);
  return widgetPayload({
    connected: true,
    status: statusOk ? "Online" : "Down",
    ok: statusOk,
    name: tdarr.name || "Tdarr",
    active: items.length,
    queued,
    errored,
    items: items.slice(0, 8),
  });
}

async function buildMaintainerrWidgets() {
  const integrations = await getIntegrations().catch(() => ({}));
  const app = findThirdParty(integrations, "maintainerr");
  if (!app?.connected || !cleanUrl(app.values?.url)) {
    return widgetPayload({
      connected: false,
      ok: false,
      name: app?.name || "",
      scheduled: 0,
      collections: 0,
      reclaimable: "0 B",
      items: [],
    });
  }
  const url = cleanUrl(app.values.url);
  const secret = String(app.values?.secret || "").trim();
  const headers = {
    Accept: "application/json",
    ...(secret
      ? {
          "X-Api-Key": secret,
          "x-api-key": secret,
          Authorization: /^bearer\s+/i.test(secret) ? secret : `Bearer ${secret}`,
        }
      : {}),
  };
  const fetchJson = (pathName) =>
    axios
      .get(`${url}${pathName}`, { timeout: 12000, headers })
      .then((response) => response.data)
      .catch(() => null);
  const [health, overlay, storage] = await Promise.all([
    fetchJson("/api/health"),
    fetchJson("/api/collections/overlay-data"),
    fetchJson("/api/storage-metrics"),
  ]);
  const raw = overlay && typeof overlay === "object" ? overlay : {};
  const collections = Array.isArray(raw.collections) ? raw.collections : Array.isArray(raw.activeCollections) ? raw.activeCollections : [];
  const nestedItems = collections.flatMap((collection) =>
    Array.isArray(collection?.items) ? collection.items : Array.isArray(collection?.media) ? collection.media : []
  );
  const allItems = Array.isArray(raw.items)
    ? raw.items
    : Array.isArray(raw.media)
      ? raw.media
      : Array.isArray(raw.queue)
        ? raw.queue
        : Array.isArray(raw.scheduledItems)
          ? raw.scheduledItems
          : nestedItems;
  const scheduled = allItems.filter((item) => {
    const status = String(item?.status || item?.state || item?.action || item?.pendingAction || "").toLowerCase();
    return status.includes("schedul") || status.includes("delet") || Boolean(item?.action || item?.pendingAction);
  });
  const reclaimable = Number(storage?.reclaimableBytes || storage?.reclaimable_bytes || raw.reclaimableBytes || 0);
  const items = (scheduled.length ? scheduled : allItems).slice(0, 8).map((item) => ({
    title: item.title || item.name || item.mediaTitle || "Title",
    status: item.status || item.state || item.action || "",
  }));
  return widgetPayload({
    connected: true,
    ok: health ? health.status !== "error" : true,
    name: app.name || "Maintainerr",
    scheduled: scheduled.length || Number(raw.scheduledCount || raw.itemsCount || 0),
    collections: collections.length,
    reclaimable: formatBytes(reclaimable),
    items,
  });
}

async function buildAutomationWidgets() {
  const [integrations, history] = await Promise.all([getIntegrations().catch(() => ({})), getIntegrationHealthHistory().catch(() => [])]);
  const connected = [...(integrations.arrApps || []), ...(integrations.clients || []), ...(integrations.thirdParty || [])].filter((item) => item.connected);
  const latest = latestHealthById(history);
  const failing = latest.filter((row) => !row.ok);
  return widgetPayload({
    connected: connected.length,
    checked: latest.length,
    failing: failing.length,
    ok: failing.length === 0,
    items: latest.slice(0, 8).map((row) => ({
      name: row.name || "Integration",
      type: row.type || "",
      ok: Boolean(row.ok),
      message: row.message || "",
    })),
  });
}

async function buildDeviceWidgets() {
  const settings = await getSettings().catch(() => ({}));
  const known = Array.isArray(settings.KnownJellyfinDevices) ? settings.KnownJellyfinDevices : [];
  return widgetPayload({
    devices: known.length,
    items: known.slice(-8).reverse().map((id) => ({ id })),
  });
}

async function buildDigestWidgets() {
  const digest = await buildOpsDigest();
  return widgetPayload({
    digestOk: Boolean(digest.ok),
    digest: digest.count,
    backupAt: digest.backupAgeHint || null,
    items: (digest.items || []).slice(0, 8).map((row) => ({
      type: row.type || "",
      label: row.label || "",
    })),
  });
}

async function buildBackupWidgets() {
  const settings = await getSettings().catch(() => ({}));
  const remotes = await require("./backup-copy").store().list().then((result) => result.list.filter((item) => item.enabled !== false)).catch(() => []);
  return widgetPayload({
    backupAt: settings.lastBackup || null,
    kind: remotes.length === 0 ? "local" : remotes.length === 1 ? remotes[0].type : "multiple",
    configured: remotes.length > 0,
    locations: remotes.length,
  });
}

async function buildWebhookWidgets() {
  const deliveries = await getWebhookDeliveryHistory().catch(() => []);
  const failed = deliveries.filter((row) => !row.ok);
  return widgetPayload({
    total: deliveries.length,
    failed: failed.length,
    ok: failed.length === 0,
    items: deliveries.slice(0, 8).map((row) => ({
      name: row.name || "Webhook",
      ok: Boolean(row.ok),
      at: row.timestamp || null,
    })),
  });
}

async function buildJobWidgets() {
  const items = await db
    .query(
      `WITH latest_tasks AS (
         SELECT DISTINCT ON ("Name")
           "Name" AS name,
           "Result" AS result,
           "Duration" AS duration,
           "TimeRun" AS "ranAt"
         FROM public.jf_logging
         ORDER BY "Name", "TimeRun" DESC
       )
       SELECT * FROM latest_tasks
       ORDER BY "ranAt" DESC
       LIMIT 8`
    )
    .then((result) => result.rows)
    .catch(() => []);
  const failed = items.filter((row) => String(row.result || "").toLowerCase().includes("fail")).length;
  return widgetPayload({
    jobs: items.length,
    failed,
    ok: failed === 0,
    items: items.map((row) => ({
      name: row.name || "Task",
      result: row.result || "",
      duration: row.duration || "",
      ranAt: row.ranAt || null,
    })),
  });
}

function playingTitle(session = {}) {
  const item = session.NowPlayingItem || {};
  if (item.Type === "Episode" && item.SeriesName) {
    return `${item.SeriesName} · ${item.Name || ""}`.trim();
  }
  return item.Name || session.NowPlayingItemName || "Playback";
}

// "23m left" for a playing session.
function sessionRemaining(session = {}) {
  const runtime = Number(session.NowPlayingItem?.RunTimeTicks || 0);
  const position = Number(session.PlayState?.PositionTicks || 0);
  if (!runtime || position > runtime) return "";
  const minutes = Math.round((runtime - position) / 6e8);
  return minutes >= 60 ? `${Math.floor(minutes / 60)}h ${minutes % 60}m left` : `${minutes}m left`;
}

function sessionProgress(session = {}) {
  const runtime = Number(session.NowPlayingItem?.RunTimeTicks || 0);
  const position = Number(session.PlayState?.PositionTicks || 0);
  return runtime > 0 ? Math.max(0, Math.min(100, Math.round((position / runtime) * 100))) : 0;
}

async function buildNowPlayingWidgets(options = {}) {
  const base = await widgetImageBase(options.requestBase, { forcePosters: options.forcePosters });
  const all = await jellyfinApi.getSessions().catch(() => []);
  const sessions = typeof options.filterSessions === "function" ? options.filterSessions(Array.isArray(all) ? all : []) : all;
  const playing = (Array.isArray(sessions) ? sessions : []).filter((session) => session?.NowPlayingItem);
  const posterId = (session) => session.NowPlayingItem?.SeriesId || session.NowPlayingItem?.Id;
  const poster = await posterResolver(base, playing.slice(0, 8).map(posterId));
  const links = await widgetLinkBase(options.requestBase);
  return widgetPayload({
    playing: playing.length,
    transcoding: playing.filter((session) => {
      const method = String(session.PlayMethod || session.PlayState?.PlayMethod || "").toLowerCase();
      if (method.includes("transcode")) return true;
      if (method.includes("direct")) return false;
      return session.TranscodingInfo?.IsVideoDirect === false;
    }).length,
    paused: playing.filter((session) => session.PlayState?.IsPaused).length,
    remote: playing.filter((session) => sessionDetails(session).location === "Remote").length,
    bandwidthLabel: bitrateLabel(playing.reduce((sum, session) => sum + sessionDetails(session).bitrate, 0)),
    items: playing.slice(0, 8).map((session) => ({
      ...sessionDetails(session),
      sessionId: session.Id || "",
      viewer: session.UserName || session.LastUserName || "User",
      title: playingTitle(session),
      client: session.Client || session.ApplicationVersion || "",
      device: session.DeviceName || "",
      method: session.PlayMethod || session.PlayState?.PlayMethod || "",
      progress: sessionProgress(session),
      avatar: jellyfinAvatar(base, session.UserId, session.UserPrimaryImageTag),
      paused: Boolean(session.PlayState?.IsPaused),
      remaining: sessionRemaining(session),
      poster: poster(posterId(session)),
      link: itemHref(links, posterId(session)),
    })),
    banner: playing.slice(0, 8).map((session) => poster.backdrop(posterId(session))).find(Boolean) || "",
  });
}

async function buildRepairWidgets() {
  const [counts, unmatched, orphaned, samples] = await Promise.all([
    db
      .query(
        `SELECT
            count(*) FILTER (WHERE COALESCE("PrimaryImageHash", '') = '')::int AS posters,
            count(*) FILTER (WHERE COALESCE("ImageTagsLogo", '') = '')::int AS logos,
            count(*) FILTER (WHERE COALESCE("RunTimeTicks", 0) = 0)::int AS runtime
         FROM jf_library_items
         WHERE archived = false`
      )
      .then((result) => result.rows[0] || {})
      .catch(() => ({})),
    queryCount(`SELECT count(*)::int AS count FROM jf_playback_activity WHERE imported = true AND "Id" LIKE 'tautulli:%' AND "NowPlayingItemId" LIKE 'tautulli:%'`),
    queryCount(
      `SELECT count(*)::int AS count
       FROM jf_playback_activity a
       LEFT JOIN jf_library_items i ON i."Id" = a."NowPlayingItemId"
       LEFT JOIN jf_library_episodes e ON e."EpisodeId" = a."EpisodeId"
       WHERE a."NowPlayingItemId" IS NOT NULL
         AND a."NowPlayingItemId" NOT LIKE 'tautulli:%'
         AND i."Id" IS NULL
         AND (a."EpisodeId" IS NULL OR e."EpisodeId" IS NULL)`
    ),
    db
      .query(
        `SELECT "Id" AS "itemId", "Name" AS title,
            CASE
              WHEN COALESCE("PrimaryImageHash", '') = '' THEN 'poster'
              WHEN COALESCE("RunTimeTicks", 0) = 0 THEN 'runtime'
              ELSE 'logo'
            END AS issue
         FROM jf_library_items
         WHERE archived = false
           AND (
             COALESCE("PrimaryImageHash", '') = ''
             OR COALESCE("RunTimeTicks", 0) = 0
             OR COALESCE("ImageTagsLogo", '') = ''
           )
         ORDER BY "Name"
         LIMIT 8`
      )
      .then((result) => result.rows)
      .catch(() => []),
  ]);
  const posters = Number(counts.posters || 0);
  const logos = Number(counts.logos || 0);
  const runtime = Number(counts.runtime || 0);
  const issues = posters + logos + runtime + unmatched + orphaned;
  return widgetPayload({
    posters,
    logos,
    runtime,
    unmatched,
    orphaned,
    issues,
    ok: issues === 0,
    items: Array.isArray(samples) ? samples : [],
  });
}

async function buildStatisticsWidgets(options = {}) {
  // eslint-disable-next-line no-unused-vars
  const { partial, ...payload } = await cachedWidget(`statistics|${options.requestBase || ""}|${options.forcePosters ? 1 : 0}`, () => buildStatisticsPayload(options), 5 * 60 * 1000);
  return payload;
}

// Fills the slow caches (Jellyfin's newest titles, TMDB posters, Seerr request details) right
// after start-up, so the first dashboard load doesn't pay for them.
async function warmWidgetCaches() {
  const latest = await latestFromJellyfin().catch(() => []);
  await Promise.allSettled([tmdbPostersForItems(latest.map((row) => row.posterId)), buildRequestPayload(), buildStatisticsPayload()]);
  return { latest: latestCache.value?.length || 0, posters: itemPosterCache.size, seerr: seerrMediaCache.size };
}

async function buildStatisticsPayload(options = {}) {
  const base = await widgetImageBase(options.requestBase, { forcePosters: options.forcePosters });
  const [movies, shows, users] = await Promise.all([
    db
      .query(`SELECT unique_viewers, "Name" AS title, "Id" AS id FROM fs_most_popular_items($1,$2) LIMIT 5`, [6, "Movie"])
      .then((result) => result.rows)
      .catch(() => []),
    db
      .query(`SELECT unique_viewers, "Name" AS title, "Id" AS id FROM fs_most_popular_items($1,$2) LIMIT 5`, [6, "Series"])
      .then((result) => result.rows)
      .catch(() => []),
    db
      .query(`SELECT "Name" AS name, "Plays" AS plays FROM fs_most_active_user($1) LIMIT 5`, [6])
      .then((result) => result.rows)
      .catch(() => []),
  ]);
  const poster = await posterResolver(base, [...movies, ...shows].map((row) => row.id));
  const links = await widgetLinkBase(options.requestBase);
  const items = [...movies, ...shows]
    .map((row) => ({
      id: row.id,
      title: row.title || "Title",
      viewers: Number(row.unique_viewers || 0),
      poster: poster(row.id),
      link: itemHref(links, row.id),
    }))
    .sort((left, right) => right.viewers - left.viewers)
    .slice(0, 8);
  return widgetPayload({
    titles: items.length,
    users: users.length,
    topTitle: items[0]?.title || "",
    topUser: users[0]?.name || "",
    items: items.map(({ id, ...row }) => row),
    people: users.map((row) => ({ name: row.name || "User", plays: Number(row.plays || 0) })),
    banner: items.map((row) => poster.backdrop(row.id)).find(Boolean) || "",
    partial: poster.partial,
  });
}

async function buildIssueWidgets() {
  const snapshot = await fetchSeerrIssueSnapshot().catch(() => ({ total: 0, open: 0, resolved: 0, items: [] }));
  return widgetPayload({
    total: Number(snapshot.total || 0),
    open: Number(snapshot.open || 0),
    resolved: Number(snapshot.resolved || 0),
    ok: Number(snapshot.open || 0) === 0,
    items: snapshot.items || [],
  });
}

async function buildNewsletterWidgets() {
  const settings = await getSettings().catch(() => ({}));
  const newsletter = settings.Newsletter || {};
  const history = Array.isArray(newsletter.history) ? newsletter.history : [];
  const [campaigns, sent] = await Promise.all([
    NewsletterCampaigns.listCampaigns({ includePersonal: true }).catch(() => []),
    NewsletterCampaigns.listHistory({ limit: 1 }).catch(() => []),
  ]);
  const last = history[0] || sent[0] || null;
  const scheduled = campaigns.filter((campaign) => campaign.enabled && campaign.frequency && campaign.frequency !== "manual");
  const next = scheduled
    .map((campaign) => {
      const lastSent = campaign.lastSentAt ? new Date(campaign.lastSentAt).getTime() : 0;
      const wait = campaign.frequency === "monthly" ? 28 * 24 * 3600 * 1000 : 7 * 24 * 3600 * 1000;
      return {
        name: campaign.name || "Campaign",
        frequency: campaign.frequency,
        nextAt: new Date((lastSent || Date.now()) + wait).toISOString(),
      };
    })
    .sort((left, right) => new Date(left.nextAt) - new Date(right.nextAt))[0];
  return widgetPayload({
    enabled: Boolean(newsletter.enabled || scheduled.length),
    lastAt: last?.timestamp || last?.sentAt || null,
    lastOk: last ? last.ok !== false && last.status !== "failed" : true,
    frequency: newsletter.frequency || scheduled[0]?.frequency || "manual",
    nextAt: next?.nextAt || null,
    nextName: next?.name || "",
    campaigns: campaigns.length,
  });
}

async function buildJellyfinJobWidgets() {
  const config = await new configClass().getConfig();
  if (config.error || !config.JF_HOST) {
    return widgetPayload({ jobs: 0, running: 0, failed: 0, ok: false, items: [] });
  }
  try {
    const response = await axios.get(`${cleanUrl(config.JF_HOST)}/ScheduledTasks`, {
      timeout: 12000,
      headers: { ...mediaServerAuthHeaders(config.JF_API_KEY) },
    });
    const tasks = Array.isArray(response.data) ? response.data : [];
    const running = tasks.filter((task) => String(task.State || "").toLowerCase().includes("run"));
    const failed = tasks.filter((task) => String(task.LastExecutionResult?.Status || "").toLowerCase().includes("fail"));
    const items = [...running, ...tasks.filter((task) => !running.includes(task))].slice(0, 8).map((task) => ({
      name: task.Name || "Task",
      state: task.State || "",
      result: task.LastExecutionResult?.Status || "",
    }));
    return widgetPayload({
      jobs: tasks.length,
      running: running.length,
      failed: failed.length,
      ok: failed.length === 0,
      items,
    });
  } catch (error) {
    return widgetPayload({ jobs: 0, running: 0, failed: 0, ok: false, items: [], error: error.message });
  }
}

async function rememberDevices(devices = []) {
  // Checked against the list as stored now (not the cached config), so two checks at once
  // neither report the same device twice nor drop each other's additions.
  const { fresh, next } = await updateSettings((settings) => {
    const known = Array.isArray(settings.KnownJellyfinDevices) ? settings.KnownJellyfinDevices : [];
    const knownSet = new Set(known);
    const fresh = devices.filter((device) => device.id && !knownSet.has(device.id));
    if (!fresh.length) return { fresh, next: known };
    settings.KnownJellyfinDevices = [...known, ...fresh.map((device) => device.id)].slice(-400);
    return { fresh, next: settings.KnownJellyfinDevices };
  });
  if (!fresh.length) return { fresh: [], known: next.length };
  const webhookManager = new WebhookManager();
  for (const device of fresh.slice(0, 8)) {
    await webhookManager.triggerEventWebhooks("device_authorized", {
      integrationEvent: "New Jellyfin client",
      deviceName: device.name,
      appName: device.appName,
      lastUserName: device.lastUserName,
      message: `${device.name || device.appName || "New device"} appeared on Jellyfin`,
    });
  }
  return { fresh, known: next.length };
}

async function getJellyfinStatus() {
  const lastSeen = (await getSettings().catch(() => ({}))).JellyfinLastSeen || {};
  const checkedAt = new Date().toISOString();
  try {
    const info = await jellyfinApi.systemInfo();
    const ok = Boolean(info && (info.Id || info.Version));
    if (!ok) {
      // Keep the last known name/version so status widgets still identify the server while it is down.
      return { ok: false, error: "Jellyfin did not return system info", name: lastSeen.name || "Jellyfin", version: lastSeen.version || "", lastSeen, checkedAt };
    }
    const seen = {
      name: info.ServerName || "Jellyfin",
      version: info.Version || "",
      at: checkedAt,
    };
    if (seen.version !== lastSeen.version || Date.now() - lastJellyfinSeenWrite > 60 * 60 * 1000) {
      await mergeSettings({ JellyfinLastSeen: seen });
      lastJellyfinSeenWrite = Date.now();
    }
    return { ok: true, name: seen.name, version: seen.version, lastSeen: seen, checkedAt };
  } catch (error) {
    return { ok: false, error: error.message || "Jellyfin unreachable", name: lastSeen.name || "Jellyfin", version: lastSeen.version || "", lastSeen, checkedAt };
  }
}

const DESTINATION_TEST_FILE = "jellyglance-connection-test.txt";

function contentTypeFor(filename) {
  if (/\.json$/i.test(filename)) return "application/json";
  if (/\.gz$/i.test(filename)) return "application/gzip";
  if (/\.zip$/i.test(filename)) return "application/zip";
  return "application/octet-stream";
}

// Sends one object to the configured destination (WebDAV/HTTP PUT or S3-compatible PUT).
// body is a string or Buffer, or { filePath, size, sha256 } to stream a large file without loading it.
async function sendToDestination(dest, filename, body) {
  const kind = String(dest.kind || "local").toLowerCase();
  const isFile = Boolean(body && typeof body === "object" && body.filePath);
  const data = isFile ? fs.createReadStream(body.filePath) : body;
  const sizeHeaders = isFile ? { "Content-Length": body.size } : {};
  const timeout = isFile ? 0 : 120000;
  if (kind === "webdav" || kind === "http") {
    const target = joinSafeHttpUrl(cleanUrl(dest.url), encodeURIComponent(filename));
    await axios.put(target, data, {
      timeout,
      auth: dest.username ? { username: dest.username, password: dest.secret || "" } : undefined,
      headers: {
        "Content-Type": contentTypeFor(filename),
        ...sizeHeaders,
        ...(dest.secret && !dest.username ? { Authorization: dest.secret } : {}),
      },
      maxBodyLength: Infinity,
      maxContentLength: Infinity,
    });
  } else if (kind === "s3") {
    const request = buildS3Request("PUT", dest, filename, isFile ? { sha256: body.sha256 } : body);
    await axios.put(toSafeHttpUrl(request.url), data, {
      timeout,
      headers: { "Content-Type": "application/octet-stream", ...sizeHeaders, ...request.headers },
      maxBodyLength: Infinity,
      maxContentLength: Infinity,
    });
  } else {
    throw new Error("No off-box destination is configured");
  }
}

async function deleteFromDestination(dest, filename) {
  const kind = String(dest.kind || "local").toLowerCase();
  if (kind === "webdav" || kind === "http") {
    const target = joinSafeHttpUrl(cleanUrl(dest.url), encodeURIComponent(filename));
    await axios.delete(target, {
      timeout: 30000,
      auth: dest.username ? { username: dest.username, password: dest.secret || "" } : undefined,
      headers: dest.secret && !dest.username ? { Authorization: dest.secret } : {},
    });
  } else if (kind === "s3") {
    const request = buildS3Request("DELETE", dest, filename, "");
    await axios.delete(toSafeHttpUrl(request.url), { timeout: 30000, headers: request.headers });
  }
}

// Writes a tiny marker file and removes it again, so a wrong URL or key shows up before the first real copy.
async function testBackupDestination(dest = {}) {
  const kind = String(dest.kind || "local").toLowerCase();
  if (kind === "local") return { ok: true, local: true, message: "Backups stay on this server." };
  if (!String(dest.url || "").trim()) return { ok: false, message: "Enter the destination address first." };
  const startedAt = Date.now();
  try {
    await sendToDestination(dest, DESTINATION_TEST_FILE, `JellyGlance connection test ${new Date().toISOString()}\n`);
    let cleanedUp = true;
    try {
      await deleteFromDestination(dest, DESTINATION_TEST_FILE);
    } catch {
      cleanedUp = false;
    }
    return { ok: true, ms: Date.now() - startedAt, cleanedUp, message: cleanedUp ? "Connected. A test file was written and removed." : "Connected. The test file could not be removed." };
  } catch (error) {
    const status = error?.response?.status;
    return { ok: false, ms: Date.now() - startedAt, status: status || null, message: status ? `The destination answered ${status}.` : error?.code || error?.message || "Unable to reach the destination." };
  }
}

// Last results of the off-box copy, newest 60, keyed by file name. The list on the Backups page reads this.
function describeFile(filePath) {
  return new Promise((resolve, reject) => {
    const hash = require("crypto").createHash("sha256");
    let size = 0;
    fs.createReadStream(filePath)
      .on("data", (chunk) => {
        size += chunk.length;
        hash.update(chunk);
      })
      .on("error", reject)
      .on("end", () => resolve({ filePath, size, sha256: hash.digest("hex") }));
  });
}

// Copies a finished backup to the backup locations (ids null = every enabled one). Kept here for older callers.
async function uploadBackupRemote(filePath, refLog, ids = null) {
  return require("./backup-copy").store().copyFile(filePath, { ids, refLog });
}

function integrationSlug(integration) {
  return String(integration?.name || integration?.slug || "").toLowerCase();
}

async function pingNotifiarr(integration) {
  const url = cleanUrl(integration.values?.url) || "https://notifiarr.com";
  const secret = integration.values?.secret;
  if (!secret) return { ok: false, error: "API key required" };
  const paths = ["/api/v1/user/me", "/api/v1/user", "/api"];
  let lastError = "Unable to reach Notifiarr";
  for (const apiPath of paths) {
    try {
      const response = await safeHttpGet(url, apiPath, {
        timeout: 10000,
        headers: { "X-API-Key": secret, "X-Api-Key": secret },
        validateStatus: () => true,
      });
      if (response.status < 500) {
        const details = response.data?.details || response.data || {};
        return {
          ok: response.status < 400,
          version: details.username || details.user || "Notifiarr",
          message: response.status < 400 ? "Notifiarr API reachable" : `HTTP ${response.status}`,
        };
      }
      lastError = `HTTP ${response.status}`;
    } catch (error) {
      lastError = error.message;
    }
  }
  return { ok: false, error: lastError };
}

async function pingRecyclarr(integration) {
  const url = cleanUrl(integration.values?.url);
  if (!url) return { ok: false, error: "URL required" };
  try {
    const response = await safeHttpGet(url, "", {
      timeout: 10000,
      headers: integration.values?.secret
        ? { Authorization: `Bearer ${integration.values.secret}`, "X-Api-Key": integration.values.secret }
        : {},
      validateStatus: () => true,
    });
    return {
      ok: response.status < 500,
      version: "Recyclarr",
      message: response.status < 400 ? "Health ping succeeded" : `HTTP ${response.status}`,
    };
  } catch (error) {
    return { ok: false, error: error.message };
  }
}

async function pingAutobrr(integration) {
  const url = cleanUrl(integration.values?.url);
  const secret = integration.values?.secret;
  if (!url || !secret) return { ok: false, error: "URL and API token required" };
  try {
    const response = await safeHttpGet(url, "/api/healthz/liveness", {
      timeout: 10000,
      headers: { "X-API-Token": secret },
      validateStatus: () => true,
    });
    if (response.status < 400) {
      return { ok: true, version: "autobrr", message: "autobrr is live" };
    }
    const fallback = await safeHttpGet(url, "/api/config", {
      timeout: 10000,
      headers: { "X-API-Token": secret },
      validateStatus: () => true,
    });
    return {
      ok: fallback.status < 400,
      version: "autobrr",
      message: fallback.status < 400 ? "autobrr API reachable" : `HTTP ${fallback.status}`,
    };
  } catch (error) {
    return { ok: false, error: error.message };
  }
}

async function fetchAutobrrHits() {
  const integrations = await getIntegrations();
  const apps = (integrations.thirdParty || []).filter((item) => item.connected && integrationSlug(item).includes("autobrr"));
  const hits = [];
  for (const app of apps) {
    const url = cleanUrl(app.values?.url);
    const secret = app.values?.secret;
    if (!url || !secret) continue;
    try {
      const response = await safeHttpGet(url, "/api/release", {
        timeout: 12000,
        headers: { "X-API-Token": secret },
        params: { limit: 25, offset: 0 },
      });
      const rows = response.data?.data || response.data || [];
      for (const row of Array.isArray(rows) ? rows : []) {
        hits.push({
          id: `${app.instanceId}-${row.ID || row.id || row.Name}`,
          name: row.Name || row.name || row.TorrentName || "Release",
          filter: row.FilterName || row.filter || row.Filter || "",
          indexer: row.Indexer || row.indexer || "",
          action: row.ActionStatus || row.action || row.Status || "",
          size: row.Size || row.size || "",
          timestamp: row.Timestamp || row.timestamp || row.CreatedAt || null,
          source: app.name,
        });
      }
    } catch (error) {
      console.warn("[command-center] autobrr hits failed:", error.message);
    }
  }
  hits.sort((left, right) => new Date(right.timestamp || 0) - new Date(left.timestamp || 0));
  return hits.slice(0, 40);
}

async function pingThirdParty(integration) {
  const slug = integrationSlug(integration);
  if (slug.includes("notifiarr")) return pingNotifiarr(integration);
  if (slug.includes("recyclarr")) return pingRecyclarr(integration);
  if (slug.includes("autobrr")) return pingAutobrr(integration);
  if (slug.includes("cleanuparr")) return cleanuparr.pingCleanuparr(integration);
  const url = cleanUrl(integration.values?.url);
  if (!url) return { ok: false, error: "URL required" };
  try {
    const response = await safeHttpGet(url, "", {
      timeout: 10000,
      headers: integration.values?.secret ? { "X-Api-Key": integration.values.secret, Authorization: `Bearer ${integration.values.secret}` } : {},
      validateStatus: () => true,
    });
    return { ok: response.status < 500, version: String(response.status), message: `HTTP ${response.status}` };
  } catch (error) {
    return { ok: false, error: error.message };
  }
}

function arrHeaders(app) {
  return { "X-Api-Key": app.values?.secret };
}

async function findArrMovie(app, { title, tmdb }) {
  const url = cleanUrl(app.values?.url);
  if (!url) return null;
  try {
    if (tmdb) {
      const response = await axios.get(`${url}/api/v3/movie`, { timeout: 12000, headers: arrHeaders(app), params: { tmdbId: tmdb } });
      const rows = Array.isArray(response.data) ? response.data : [];
      if (rows[0]) return rows[0];
    }
    const response = await axios.get(`${url}/api/v3/movie`, { timeout: 15000, headers: arrHeaders(app) });
    const rows = Array.isArray(response.data) ? response.data : [];
    return bestMatch(title, rows, (row) => row.title);
  } catch (error) {
    console.warn("[command-center] Radarr lookup failed:", error.message);
    return null;
  }
}

async function findArrSeries(app, { title, tvdb }) {
  const url = cleanUrl(app.values?.url);
  if (!url) return null;
  try {
    if (tvdb) {
      const response = await axios.get(`${url}/api/v3/series`, { timeout: 12000, headers: arrHeaders(app), params: { tvdbId: tvdb } });
      const rows = Array.isArray(response.data) ? response.data : [];
      if (rows[0]) return rows[0];
    }
    const response = await axios.get(`${url}/api/v3/series`, { timeout: 15000, headers: arrHeaders(app) });
    const rows = Array.isArray(response.data) ? response.data : [];
    return bestMatch(title, rows, (row) => row.title);
  } catch (error) {
    console.warn("[command-center] Sonarr lookup failed:", error.message);
    return null;
  }
}

async function resolveRetryItem(payload = {}) {
  const itemId = payload.itemId || payload.Id;
  let title = payload.title || payload.name || "";
  let mediaType = String(payload.mediaType || payload.type || "").toLowerCase();
  let tmdb = payload.tmdb || payload.tmdbId;
  let tvdb = payload.tvdb || payload.tvdbId;
  if (!itemId) return { title, mediaType, tmdb, tvdb, itemId: "" };

  const item = await loadItem(itemId).catch(() => null);
  if (item) {
    title = title || item.Name || item.SeriesName || "";
    const itemType = String(item.Type || "").toLowerCase();
    if (!mediaType && (itemType.includes("series") || item.SeriesName || item.EpisodeId)) mediaType = "series";
    if (!mediaType && itemType.includes("movie")) mediaType = "movie";
  }

  try {
    const live = await jellyfinApi.getItemsByID({ ids: [itemId] });
    const jfItem = Array.isArray(live) ? live[0] : null;
    const providers = jfItem?.ProviderIds || {};
    tvdb = tvdb || providers.Tvdb || providers.TVDB || providers.tvdb;
    tmdb = tmdb || providers.Tmdb || providers.TMDB || providers.tmdb;
    title = title || jfItem?.Name || "";
    if (!mediaType && String(jfItem?.Type || "").toLowerCase() === "series") mediaType = "series";
    if (!mediaType && String(jfItem?.Type || "").toLowerCase() === "movie") mediaType = "movie";
  } catch {
    /* keep local title */
  }

  return { title, mediaType, tmdb, tvdb, itemId };
}

async function retryFailedGrab(payload = {}) {
  const resolved = await resolveRetryItem(payload);
  const title = resolved.title;
  const mediaType = resolved.mediaType;
  const tmdb = resolved.tmdb;
  const tvdb = resolved.tvdb;
  const requestId = payload.requestId || payload.request?.id;
  const sourceId = payload.sourceId || payload.request?.sourceId;
  const steps = [];
  const integrations = await getIntegrations();
  const arrApps = (integrations.arrApps || []).filter((app) => app.connected);

  if (requestId) {
    const seerrApps = arrApps.filter((app) => {
      const name = integrationSlug(app);
      return name.includes("jellyseerr") || name.includes("overseerr") || name === "seerr";
    });
    const seerr = sourceId ? seerrApps.find((app) => app.instanceId === sourceId) : seerrApps[0];
    if (seerr) {
      try {
        await axios.post(
          `${cleanUrl(seerr.values.url)}/api/v1/request/${encodeURIComponent(requestId)}/retry`,
          {},
          { timeout: 15000, headers: { "X-Api-Key": seerr.values.secret } }
        );
        steps.push({ ok: true, service: seerr.name, action: "seerr-retry" });
      } catch (error) {
        steps.push({ ok: false, service: seerr.name, action: "seerr-retry", error: error.message });
      }
    }
  }

  const explicitSeries = mediaType.includes("tv") || mediaType.includes("series") || mediaType.includes("show");
  const explicitMovie = mediaType.includes("movie");
  const wantMovie = explicitSeries && !explicitMovie ? false : explicitMovie && !explicitSeries ? true : Boolean(tmdb) || (!tvdb && !mediaType);
  const wantSeries = explicitSeries || Boolean(tvdb) || !wantMovie;

  for (const app of arrApps) {
    const kind = kindOf(app);
    if (wantMovie && kind === "radarr") {
      const movie = await findArrMovie(app, { title, tmdb });
      if (movie?.id) {
        try {
          await axios.post(
            `${cleanUrl(app.values.url)}/api/v3/command`,
            { name: "MoviesSearch", movieIds: [movie.id] },
            { timeout: 15000, headers: arrHeaders(app) }
          );
          steps.push({ ok: true, service: arrLabel(app), action: "MoviesSearch", id: movie.id, title: movie.title });
        } catch (error) {
          steps.push({ ok: false, service: arrLabel(app), action: "MoviesSearch", error: error.message });
        }
      }
    }
    if (wantSeries && kind === "sonarr") {
      const series = await findArrSeries(app, { title, tvdb });
      if (series?.id) {
        try {
          await axios.post(
            `${cleanUrl(app.values.url)}/api/v3/command`,
            { name: "MissingEpisodeSearch", seriesId: series.id },
            { timeout: 15000, headers: arrHeaders(app) }
          );
          steps.push({ ok: true, service: arrLabel(app), action: "MissingEpisodeSearch", id: series.id, title: series.title });
        } catch (error) {
          steps.push({ ok: false, service: arrLabel(app), action: "MissingEpisodeSearch", error: error.message });
        }
      }
    }
  }

  const ok = steps.some((step) => step.ok);
  if (!ok && wantSeries && !wantMovie) {
    const sonarrApps = arrApps.filter((app) => kindOf(app) === "sonarr");
    if (!sonarrApps.length) {
      return { ok: false, error: "Sonarr is not connected", steps, title };
    }
    if (!steps.some((step) => step.action === "MissingEpisodeSearch")) {
      return { ok: false, error: "Series not found in Sonarr", steps, title };
    }
  }

  return { ok, steps, title };
}

async function stopWidgetSession(sessionId) {
  return jellyfinApi.stopSession(sessionId);
}

async function setWidgetSessionPaused(sessionId, paused) {
  return jellyfinApi.sendPlaystateCommand(sessionId, paused ? "Pause" : "Unpause");
}

async function pauseWidgetDownload(id, paused) {
  return setDownloadPaused(id, paused);
}

async function runWidgetRequestAction({ requestId, sourceId, action }) {
  const integrations = await getIntegrations();
  const seerrApps = (integrations.arrApps || []).filter((app) => {
    const name = integrationSlug(app);
    return name.includes("jellyseerr") || name.includes("overseerr") || name === "seerr";
  });
  const app = sourceId ? seerrApps.find((row) => row.instanceId === sourceId) : seerrApps[0];
  if (!app) {
    const error = new Error("Seerr source not found");
    error.statusCode = 404;
    throw error;
  }
  if (!["approve", "decline", "retry"].includes(action)) {
    const error = new Error("Unsupported request action");
    error.statusCode = 400;
    throw error;
  }
  const response = await axios.post(
    `${cleanUrl(app.values.url)}/api/v1/request/${encodeURIComponent(requestId)}/${action}`,
    {},
    { timeout: 10000, headers: { "X-Api-Key": app.values.secret } }
  );
  return { ok: true, source: app.name, action, status: response.status, data: response.data };
}

async function refreshWidgetItem(itemId, recursive = true) {
  return jellyfinApi.refreshItem(itemId, { recursive });
}

module.exports = {
  buildItemGlance,
  stitchDownloads,
  buildLibraryStorage,
  buildOpsDigest,
  listWidgetCatalog,
  buildHomepageWidgets,
  buildSessionWidgets,
  buildDownloadWidgets,
  buildCalendarWidgets,
  buildLibraryWidgets,
  buildHealthWidgets,
  buildRequestWidgets,
  buildCatalogWidgets,
  buildStorageWidgets,
  buildViewerWidgets,
  buildUserWidgets,
  buildActivityWidgets,
  buildWatchWidgets,
  buildRecentWidgets,
  buildStalledWidgets,
  buildStitchedWidgets,
  buildTodayWidgets,
  buildInviteWidgets,
  buildAutobrrWidgets,
  buildCleanuparrWidgets,
  buildTranscodeWidgets,
  buildMaintainerrWidgets,
  buildAutomationWidgets,
  buildDeviceWidgets,
  buildDigestWidgets,
  buildBackupWidgets,
  buildWebhookWidgets,
  buildJobWidgets,
  buildNowPlayingWidgets,
  buildRepairWidgets,
  buildStatisticsWidgets,
  buildIssueWidgets,
  buildNewsletterWidgets,
  buildJellyfinJobWidgets,
  rememberDevices,
  uploadBackupRemote,
  testBackupDestination,
  sendToDestination,
  deleteFromDestination,
  describeFile,
  pingThirdParty,
  fetchAutobrrHits,
  retryFailedGrab,
  stopWidgetSession,
  warmWidgetCaches,
  withinDeadline,
  setWidgetSessionPaused,
  pauseWidgetDownload,
  runWidgetRequestAction,
  refreshWidgetItem,
  getJellyfinStatus,
  formatBytes,
};
