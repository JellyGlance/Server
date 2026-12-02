// Helpers for one or more Sonarr/Radarr (and other *arr) instances.
// Existing single-instance configs keep working: the first connected app of a
// kind is the default, which is what the old `.find()` lookups used.

const ARR_KINDS = ["sonarr", "radarr", "lidarr", "readarr", "prowlarr", "bazarr", "whisparr"];

function slugOf(app) {
  return String(app?.slug || app?.name || "")
    .trim()
    .toLowerCase();
}

function kindOf(app) {
  const slug = slugOf(app);
  return ARR_KINDS.find((kind) => slug.includes(kind)) || null;
}

function isArrKind(app, kind) {
  if (!kind) return Boolean(kindOf(app));
  return slugOf(app).includes(String(kind).toLowerCase());
}

function arrLabel(app) {
  const label = String(app?.values?.label || app?.label || "").trim();
  if (label) return label;
  return String(app?.name || app?.slug || "Arr").trim() || "Arr";
}

function isConnectedArr(app) {
  const url = String(app?.values?.url || "").trim();
  const secret = String(app?.values?.secret || "").trim();
  return Boolean(app?.connected && url && secret);
}

function listArrApps(integrations, { kind, connectedOnly = true } = {}) {
  return (integrations?.arrApps || []).filter((app) => {
    if (kind && !isArrKind(app, kind)) return false;
    if (connectedOnly) return isConnectedArr(app);
    return true;
  });
}

function defaultArrApp(integrations, kind) {
  return listArrApps(integrations, { kind, connectedOnly: true })[0] || null;
}

function findArrAppById(integrations, instanceId) {
  if (!instanceId) return null;
  return (integrations?.arrApps || []).find((app) => app.instanceId === instanceId) || null;
}

function pickArrApp(integrations, { kind, instanceId } = {}) {
  if (instanceId) {
    const exact = findArrAppById(integrations, instanceId);
    if (exact && isConnectedArr(exact) && (!kind || isArrKind(exact, kind))) return exact;
  }
  return defaultArrApp(integrations, kind);
}

async function firstArrMatch(integrations, kind, matcher) {
  const apps = listArrApps(integrations, { kind, connectedOnly: true });
  for (const app of apps) {
    const result = await matcher(app);
    if (result) return { app, result };
  }
  return null;
}

function nextDefaultLabel(name, existing = []) {
  const base = String(name || "Arr").trim() || "Arr";
  const used = new Set(existing.map((app) => arrLabel(app).toLowerCase()));
  if (!used.has(base.toLowerCase())) return base;
  let n = 2;
  while (used.has(`${base} ${n}`.toLowerCase())) n += 1;
  return `${base} ${n}`;
}

function nextInstanceId(name, existing = []) {
  const base = String(name || "arr").replace(/\s+/g, "") || "arr";
  const ids = new Set(existing.map((app) => app.instanceId).filter(Boolean));
  let suffix = 0;
  let id;
  do {
    id = suffix === 0 ? `${base}-${Date.now()}` : `${base}-${Date.now()}-${suffix}`;
    suffix += 1;
  } while (ids.has(id));
  return id;
}

function ensureUniqueInstanceIds(integrations = {}) {
  const seen = new Set();
  let changed = false;
  const arrApps = (integrations.arrApps || []).map((app, index) => {
    let id = String(app?.instanceId || "").trim();
    if (!id || seen.has(id)) {
      const name = String(app?.name || app?.slug || "arr").replace(/\s+/g, "") || "arr";
      let suffix = index;
      id = `${name}-${suffix}`;
      while (seen.has(id)) {
        suffix += 1;
        id = `${name}-${suffix}`;
      }
      changed = true;
    }
    seen.add(id);
    return id === app.instanceId ? app : { ...app, instanceId: id };
  });
  if (!changed) return integrations;
  return { ...integrations, arrApps };
}

function instanceIdsChanged(before = {}, after = {}) {
  const a = (before.arrApps || []).map((app) => app.instanceId);
  const b = (after.arrApps || []).map((app) => app.instanceId);
  if (a.length !== b.length) return true;
  return a.some((id, index) => id !== b[index]);
}

// When two apps share a slug (two Radarrs), only instanceId may match an
// existing secret. Slug fallback stays for a single-instance save, which is
// how older clients identified a row.
function matchExistingIntegration(currentList = [], incoming, nextList = []) {
  if (!incoming) return null;
  if (incoming.instanceId) {
    const byId = currentList.find((candidate) => candidate.instanceId === incoming.instanceId);
    if (byId) return byId;
  }
  const slug = String(incoming.slug || "").toLowerCase();
  if (!slug) return null;
  const sameSlugInNext = (nextList || []).filter((item) => String(item.slug || "").toLowerCase() === slug);
  if (sameSlugInNext.length > 1) return null;
  return currentList.find((candidate) => String(candidate.slug || "").toLowerCase() === slug) || null;
}

module.exports = {
  ARR_KINDS,
  slugOf,
  kindOf,
  isArrKind,
  arrLabel,
  isConnectedArr,
  listArrApps,
  defaultArrApp,
  findArrAppById,
  pickArrApp,
  firstArrMatch,
  nextDefaultLabel,
  nextInstanceId,
  ensureUniqueInstanceIds,
  instanceIdsChanged,
  matchExistingIntegration,
};
