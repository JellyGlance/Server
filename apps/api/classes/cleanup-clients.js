// Clients used by live cleanup runs: the media server (tags, Leaving soon) and Sonarr/Radarr
// (unmonitor, delete). Items are matched to the Arr by TMDB/TVDB/IMDb id from the media server.
const mediaServer = require("./media-server-collections");
const { getIntegrations } = require("./integration-store");
const { safeHttpGet, joinSafeHttpUrl } = require("../utils/security");
const { axios } = require("./axios");
const { listArrApps } = require("./arr-instances");

function cleanUrl(url = "") {
  return String(url).trim().replace(/\/+$/, "");
}

function providerIds(item) {
  const ids = item?.ProviderIds || {};
  const pick = (key) => ids[key] || ids[key.toLowerCase()] || ids[key.toUpperCase()] || null;
  return { tmdb: pick("Tmdb"), tvdb: pick("Tvdb"), imdb: pick("Imdb") };
}

function normalizeTitle(value) {
  return String(value || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

async function arrRequest(app, method, path, { params, data } = {}) {
  const response = await axios.request({
    method,
    url: joinSafeHttpUrl(cleanUrl(app.values.url), path),
    params,
    data,
    timeout: 20000,
    headers: { "X-Api-Key": app.values.secret, "Content-Type": "application/json" },
  });
  return response.data;
}

async function arrGet(app, path, params) {
  const response = await safeHttpGet(cleanUrl(app.values.url), path, { timeout: 20000, params, headers: { "X-Api-Key": app.values.secret } });
  return response.data;
}

function httpError(message, statusCode = 400) {
  return Object.assign(new Error(message), { statusCode });
}

// Provider IDs are checked on every instance before any title match, and a title-only match
// counts only when it is the single one across all instances: the result can be deleted, so an
// ambiguous title resolves to nothing rather than to whichever instance answered first.
async function findArrMatch(apps, path, params, item, ids, arrGet) {
  if (params) {
    for (const app of apps) {
      const rows = await arrGet(app, path, params).catch(() => []);
      if (Array.isArray(rows) && rows[0]) return { app, row: rows[0] };
    }
  }
  const libraries = await Promise.all(apps.map(async (app) => ({ app, rows: await arrGet(app, path).catch(() => []) })));
  if (ids.imdb) {
    for (const { app, rows } of libraries) {
      const row = (Array.isArray(rows) ? rows : []).find((candidate) => candidate.imdbId === ids.imdb);
      if (row) return { app, row };
    }
  }
  const title = normalizeTitle(item.name);
  const titleMatches = libraries.flatMap(({ app, rows }) =>
    (Array.isArray(rows) ? rows : [])
      .filter((row) => normalizeTitle(row.title) === title && (!item.year || Number(row.year) === Number(item.year)))
      .map((row) => ({ app, row }))
  );
  return titleMatches.length === 1 ? titleMatches[0] : null;
}

async function createArrCleanupClient() {
  const integrations = await getIntegrations();
  const radarrs = listArrApps(integrations, { kind: "radarr" });
  const sonarrs = listArrApps(integrations, { kind: "sonarr" });
  const cache = new Map();

  const lookupOnApps = (apps, path, params, item, ids) => findArrMatch(apps, path, params, item, ids, arrGet);

  // Find the Radarr movie or Sonarr series for a media server item, trying every instance.
  async function resolve(item) {
    if (cache.has(item.id)) return cache.get(item.id);
    const full = await mediaServer.getFullItem(item.id).catch(() => null);
    const ids = providerIds(full);
    const isSeries = String(item.type || full?.Type || "").toLowerCase() === "series";
    let result = null;
    if (isSeries) {
      if (!sonarrs.length) throw httpError("Connect Sonarr to unmonitor or delete TV shows", 503);
      const hit = await lookupOnApps(sonarrs, "/api/v3/series", ids.tvdb ? { tvdbId: ids.tvdb } : null, item, ids);
      if (hit) result = { app: hit.app, kind: "series", id: hit.row.id, title: hit.row.title };
    } else {
      if (!radarrs.length) throw httpError("Connect Radarr to unmonitor or delete movies", 503);
      const hit = await lookupOnApps(radarrs, "/api/v3/movie", ids.tmdb ? { tmdbId: ids.tmdb } : null, item, ids);
      if (hit) result = { app: hit.app, kind: "movie", id: hit.row.id, title: hit.row.title };
    }
    if (!result) throw httpError(`“${item.name}” was not found in ${isSeries ? "Sonarr" : "Radarr"}`, 404);
    cache.set(item.id, result);
    return result;
  }

  return {
    async unmonitor(item) {
      const target = await resolve(item);
      if (target.kind === "movie") await arrRequest(target.app, "put", "/api/v3/movie/editor", { data: { movieIds: [target.id], monitored: false } });
      else await arrRequest(target.app, "put", "/api/v3/series/editor", { data: { seriesIds: [target.id], monitored: false } });
      return true;
    },
    // Ask Radarr/Sonarr to look for a better release (quality upgrade finder).
    async search(item) {
      const target = await resolve(item);
      if (target.kind === "movie") await arrRequest(target.app, "post", "/api/v3/command", { data: { name: "MoviesSearch", movieIds: [target.id] } });
      else await arrRequest(target.app, "post", "/api/v3/command", { data: { name: "SeriesSearch", seriesId: target.id } });
      return { app: target.kind === "movie" ? "Radarr" : "Sonarr", title: target.title };
    },
    async delete(item, { deleteFiles = true } = {}) {
      const target = await resolve(item);
      const path = target.kind === "movie" ? `/api/v3/movie/${target.id}` : `/api/v3/series/${target.id}`;
      await arrRequest(target.app, "delete", path, { params: { deleteFiles: Boolean(deleteFiles), addImportExclusion: false, addImportListExclusion: false } });
      return true;
    },
  };
}

function createMediaServerCleanupClient() {
  return {
    addTag: (itemId, tag) => mediaServer.addTag(itemId, tag),
    addToCollection: (itemId, collection) => mediaServer.addToCollection(itemId, collection),
  };
}

module.exports = { createArrCleanupClient, createMediaServerCleanupClient, findArrMatch };
