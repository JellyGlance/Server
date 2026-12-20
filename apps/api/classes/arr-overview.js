const axios = require("axios");
const { arrLabel, arrTags, kindOf, listArrApps, pairedArrApps, pickArrApp } = require("./arr-instances");
const { getIntegrations } = require("./integration-store");
const { joinSafeHttpUrl, stripTrailingSlashes, toSafeHttpUrl } = require("../utils/security");

// One place to see every *arr instance side by side (version, health warnings, disk per root
// folder) and to compare two or more Radarrs or Sonarrs (titles in both, titles in only one,
// monitored in one but not the other).

const API_VERSION = { sonarr: "v3", radarr: "v3", whisparr: "v3", lidarr: "v1", readarr: "v1", prowlarr: "v1" };
const HAS_ROOT_FOLDERS = new Set(["sonarr", "radarr", "whisparr", "lidarr", "readarr"]);
const OVERLAP_KINDS = { radarr: { path: "/api/v3/movie", idKey: "tmdbId" }, sonarr: { path: "/api/v3/series", idKey: "tvdbId" } };
const LIST_LIMIT = 200;

function baseUrl(app) {
  return stripTrailingSlashes(toSafeHttpUrl(stripTrailingSlashes(app.values.url)));
}

function describe(app, integrations) {
  return {
    instanceId: app.instanceId,
    label: arrLabel(app),
    kind: kindOf(app),
    tags: arrTags(app),
    pairedWith: kindOf(app) === "bazarr" ? pairedArrApps(integrations, app).map((paired) => ({ instanceId: paired.instanceId, label: arrLabel(paired) })) : [],
  };
}

function errorText(error) {
  if (error?.response?.status) return `HTTP ${error.response.status}`;
  return String(error?.code || error?.message || error || "No response").slice(0, 160);
}

// Pure: the warnings an *arr reports on its health page, errors first. Bazarr sends
// { data: [{ object, issue }] } instead, which counts as warnings.
function normalizeHealth(rows) {
  const order = { error: 0, warning: 1, notice: 2 };
  const list = Array.isArray(rows) ? rows : Array.isArray(rows?.data) ? rows.data : [];
  return list
    .map((row) =>
      row?.issue
        ? { type: "warning", message: `${row.object ? `${row.object}: ` : ""}${row.issue}`.slice(0, 300), source: null }
        : { type: String(row?.type || "notice").toLowerCase(), message: String(row?.message || "").slice(0, 300), source: row?.source || null }
    )
    .filter((row) => row.message && row.type !== "ok")
    .sort((a, b) => (order[a.type] ?? 3) - (order[b.type] ?? 3));
}

// Pure: root folders with free space, and total space when the *arr reports it.
function normalizeRootFolders(rows) {
  return (Array.isArray(rows) ? rows : [])
    .filter((row) => row?.path)
    .map((row) => ({
      path: String(row.path),
      freeSpace: Number.isFinite(Number(row.freeSpace)) ? Number(row.freeSpace) : null,
      totalSpace: Number.isFinite(Number(row.totalSpace)) && Number(row.totalSpace) > 0 ? Number(row.totalSpace) : null,
      accessible: row.accessible !== false,
    }));
}

async function checkInstance(app, integrations, http = axios) {
  const info = describe(app, integrations);
  const empty = { version: null, health: [], rootFolders: [] };
  if (!String(app.values?.secret || "").trim()) {
    const error = app.secretUnreadable ? "The saved API key can't be read. Enter it again in Settings > Integrations." : "No API key is saved.";
    return { ...info, ok: false, error, ...empty };
  }
  let url;
  try {
    url = baseUrl(app);
  } catch {
    return { ...info, ok: false, error: "The saved URL is not a valid http(s) address", version: null, health: [], rootFolders: [] };
  }
  const kind = info.kind;
  const get = (path, headers) => http.get(joinSafeHttpUrl(url, path), { timeout: 10000, headers });

  if (kind === "bazarr") {
    const bazarrHeaders = { "X-API-KEY": app.values.secret, Accept: "application/json" };
    try {
      const [{ data }, health] = await Promise.all([
        get("/api/system/status", bazarrHeaders),
        get("/api/system/health", bazarrHeaders).catch(() => ({ data: [] })),
      ]);
      const status = data?.data || data || {};
      return { ...info, ok: true, error: null, version: status.bazarr_version || null, health: normalizeHealth(health.data), rootFolders: [] };
    } catch (error) {
      return { ...info, ok: false, error: `Not reachable (${errorText(error)})`, version: null, health: [], rootFolders: [] };
    }
  }

  const version = API_VERSION[kind] || "v3";
  const headers = { "X-Api-Key": app.values.secret, Accept: "application/json" };
  const [status, health, folders] = await Promise.allSettled([
    get(`/api/${version}/system/status`, headers),
    get(`/api/${version}/health`, headers),
    HAS_ROOT_FOLDERS.has(kind) ? get(`/api/${version}/rootfolder`, headers) : Promise.resolve({ data: [] }),
  ]);
  if (status.status === "rejected") {
    return { ...info, ok: false, error: `Not reachable (${errorText(status.reason)})`, version: null, health: [], rootFolders: [] };
  }
  return {
    ...info,
    ok: true,
    error: null,
    version: status.value.data?.version || null,
    health: health.status === "fulfilled" ? normalizeHealth(health.value.data) : [],
    rootFolders: folders.status === "fulfilled" ? normalizeRootFolders(folders.value.data) : [],
  };
}

// Every *arr (not Seerr) with an address saved, checked in parallel. One whose key is missing or
// can no longer be read is listed with that problem rather than left out.
async function getInstances({ http = axios } = {}) {
  const integrations = await getIntegrations();
  const apps = listArrApps(integrations, { connectedOnly: false }).filter((app) => kindOf(app) && String(app.values?.url || "").trim());
  const instances = await Promise.all(apps.map((app) => checkInstance(app, integrations, http)));
  return { instances, checkedAt: new Date().toISOString() };
}

async function getInstance(instanceId, { http = axios } = {}) {
  const integrations = await getIntegrations();
  const app = pickArrApp(integrations, { instanceId });
  if (!app || app.instanceId !== instanceId) return null;
  return checkInstance(app, integrations, http);
}

// Pure: compare the libraries of two or more instances of one kind.
// libraries = [{ instanceId, label, items: [{ tmdbId|tvdbId, title, year, monitored, hasFile }] }]
function compareLibraries(libraries, kind) {
  const idKey = OVERLAP_KINDS[kind]?.idKey || "tmdbId";
  const byId = new Map();
  for (const library of libraries) {
    for (const item of library.items || []) {
      const id = item?.[idKey];
      if (id == null || id === "" || id === 0) continue;
      const key = String(id);
      const entry = byId.get(key) || { id: key, title: item.title || "Untitled", year: item.year || null, in: [] };
      if (entry.in.some((where) => where.instanceId === library.instanceId)) continue;
      const hasFile = kind === "sonarr" ? Number(item.statistics?.episodeFileCount || 0) > 0 : Boolean(item.hasFile);
      entry.in.push({ instanceId: library.instanceId, label: library.label, monitored: item.monitored !== false, hasFile });
      byId.set(key, entry);
    }
  }
  const all = [...byId.values()].sort((a, b) => String(a.title).localeCompare(String(b.title)));
  const shared = all.filter((entry) => entry.in.length > 1);
  const mismatched = shared.filter((entry) => new Set(entry.in.map((where) => where.monitored)).size > 1);
  return {
    kind,
    instances: libraries.map((library) => {
      const only = all.filter((entry) => entry.in.length === 1 && entry.in[0].instanceId === library.instanceId);
      return {
        instanceId: library.instanceId,
        label: library.label,
        total: (library.items || []).length,
        onlyCount: only.length,
        only: only.slice(0, LIST_LIMIT).map(({ id, title, year }) => ({ id, title, year })),
        error: library.error || null,
      };
    }),
    sharedCount: shared.length,
    shared: shared.slice(0, LIST_LIMIT),
    mismatchCount: mismatched.length,
    mismatched: mismatched.slice(0, LIST_LIMIT),
    limit: LIST_LIMIT,
  };
}

async function getOverlap(kind, { http = axios } = {}) {
  if (!OVERLAP_KINDS[kind]) {
    const error = new Error("Overlap is available for radarr and sonarr");
    error.statusCode = 400;
    throw error;
  }
  const integrations = await getIntegrations();
  const apps = listArrApps(integrations, { kind });
  const libraries = await Promise.all(
    apps.map(async (app) => {
      const library = { instanceId: app.instanceId, label: arrLabel(app), items: [] };
      try {
        const { data } = await http.get(joinSafeHttpUrl(baseUrl(app), OVERLAP_KINDS[kind].path), {
          timeout: 30000,
          headers: { "X-Api-Key": app.values.secret, Accept: "application/json" },
        });
        library.items = Array.isArray(data) ? data : [];
      } catch (error) {
        library.error = errorText(error);
      }
      return library;
    })
  );
  return { ...compareLibraries(libraries, kind), enough: apps.length > 1 };
}

module.exports = { normalizeHealth, normalizeRootFolders, checkInstance, getInstances, getInstance, compareLibraries, getOverlap };
