// Helpers for one or more Sonarr/Radarr (and other *arr) instances.
// Existing single-instance configs keep working: the first connected app of a
// kind is the default, which is what the old `.find()` lookups used.

const ARR_KINDS = ["sonarr", "radarr", "lidarr", "readarr", "prowlarr", "bazarr", "whisparr"];

function slugOf(app) {
  return String(app?.slug || app?.name || "")
    .trim()
    .toLowerCase();
}

// Guess from the catalog slug or app name. Only used until an app has a stored kind.
function guessKind(app) {
  const slug = slugOf(app);
  return ARR_KINDS.find((kind) => slug.includes(kind)) || null;
}

// The kind is stored on each app when it is saved, so a custom name like "Movies 4K" or an old
// row without a slug is never misread. Older rows fall back to the slug/name guess.
function kindOf(app) {
  const stored = String(app?.kind || "").trim().toLowerCase();
  if (ARR_KINDS.includes(stored)) return stored;
  return guessKind(app);
}

function isArrKind(app, kind) {
  if (!kind) return Boolean(kindOf(app));
  const wanted = String(kind).toLowerCase();
  if (ARR_KINDS.includes(wanted)) return kindOf(app) === wanted;
  return slugOf(app).includes(wanted);
}

const MAX_TAGS = 8;

// Short free-form roles such as "4k", "anime" or "kids". Lowercase, unique, at most eight.
function normalizeTags(value) {
  const list = Array.isArray(value) ? value : typeof value === "string" ? value.split(",") : [];
  const tags = list
    .map((tag) =>
      String(tag ?? "")
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9 _-]/g, "")
        .replace(/\s+/g, "-")
        .slice(0, 24)
    )
    .filter(Boolean);
  return [...new Set(tags)].slice(0, MAX_TAGS);
}

function arrTags(app) {
  return normalizeTags(app?.values?.tags);
}

function hasTag(app, tag) {
  const wanted = normalizeTags([tag])[0];
  return Boolean(wanted) && arrTags(app).includes(wanted);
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

function listArrApps(integrations, { kind, tag, connectedOnly = true } = {}) {
  return (integrations?.arrApps || []).filter((app) => {
    if (kind && !isArrKind(app, kind)) return false;
    if (tag && !hasTag(app, tag)) return false;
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
  // Every ID already in use, so a fallback for a blank or duplicate ID never takes the ID of an
  // app further down the list (which would then be renamed in its turn).
  const reserved = new Set((integrations.arrApps || []).map((app) => String(app?.instanceId || "").trim()).filter(Boolean));
  let changed = false;
  const arrApps = (integrations.arrApps || []).map((app, index) => {
    let id = String(app?.instanceId || "").trim();
    if (!id || seen.has(id)) {
      const name = String(app?.name || app?.slug || "arr").replace(/\s+/g, "") || "arr";
      let suffix = index;
      id = `${name}-${suffix}`;
      while (seen.has(id) || reserved.has(id)) {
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

function sameList(a, b) {
  return Array.isArray(a) && a.length === b.length && a.every((value, index) => value === b[index]);
}

// Unique ids, a stored kind on every *arr row, and tags / Bazarr pairings as clean lists.
// Returns the same object when nothing changed.
function normalizeArrApps(integrations = {}) {
  const unique = ensureUniqueInstanceIds(integrations);
  let changed = unique !== integrations;
  const arrApps = (unique.arrApps || []).map((app) => {
    let next = app;
    const kind = kindOf(app);
    if (kind && app.kind !== kind) next = { ...next, kind };
    const values = app.values || {};
    if (values.tags !== undefined) {
      const tags = normalizeTags(values.tags);
      if (!sameList(values.tags, tags)) next = { ...next, values: { ...(next.values || {}), tags } };
    }
    if (values.pairedWith !== undefined) {
      const pairedWith = pairedIds(app);
      if (!sameList(values.pairedWith, pairedWith)) next = { ...next, values: { ...(next.values || {}), pairedWith } };
    }
    if (next !== app) changed = true;
    return next;
  });
  if (!changed) return integrations;
  return { ...unique, arrApps };
}

function arrAppsChanged(before = {}, after = {}) {
  if (instanceIdsChanged(before, after)) return true;
  const a = before.arrApps || [];
  const b = after.arrApps || [];
  return a.some((app, index) => (app.kind || null) !== (b[index]?.kind || null));
}

function pairedIds(app) {
  const raw = app?.values?.pairedWith;
  const list = Array.isArray(raw) ? raw : typeof raw === "string" ? raw.split(",") : [];
  return [...new Set(list.map((id) => String(id || "").trim()).filter(Boolean))];
}

// The Sonarr/Radarr instances a Bazarr serves, set on the Bazarr row. Ids that no longer exist
// are skipped; an empty list means "not paired", so the Bazarr is tried for everything.
function pairedArrApps(integrations, bazarr) {
  return pairedIds(bazarr)
    .map((id) => findArrAppById(integrations, id))
    .filter((app) => app && (isArrKind(app, "sonarr") || isArrKind(app, "radarr")));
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
  guessKind,
  kindOf,
  isArrKind,
  normalizeTags,
  arrTags,
  hasTag,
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
  normalizeArrApps,
  arrAppsChanged,
  pairedIds,
  pairedArrApps,
  matchExistingIntegration,
};
