// Pure helpers for the Integrations page: how an integration is classified, how Arr apps are
// grouped and how URLs are checked. Kept out of the page component so they can be unit tested.

// An integration counts as live when it was marked connected, or its last check said so.
// A newer failed health check (see markFailingChecks) wins over a stale "connected".
export function isLiveConnected(app) {
  if (app?.lastCheckFailed || app?.secretUnreadable) return false;
  if (app?.connected) return true;
  if (app?.messageType === "error") return false;
  const message = String(app?.message || "");
  return Boolean(app?.version) || /connected to/i.test(message);
}

// "connected": answering. "attention": filled in but not answering (or last check failed).
// "unset": nothing entered yet.
export function integrationState(app) {
  if (isLiveConnected(app)) return "connected";
  return String(app?.values?.url || "").trim() ? "attention" : "unset";
}

// Instance ids whose newest health check failed, from the flat Health History list.
export function failingInstanceIds(history = []) {
  const latest = new Map();
  for (const entry of Array.isArray(history) ? history : []) {
    if (!entry?.instanceId) continue;
    const seen = latest.get(entry.instanceId);
    if (!seen || new Date(entry.checkedAt || 0) > new Date(seen.checkedAt || 0)) latest.set(entry.instanceId, entry);
  }
  return new Set([...latest].filter(([, entry]) => !entry.ok).map(([id]) => id));
}

// Copies of the apps whose newest check failed, flagged so every status helper treats them as
// needing attention. For display only: the flag is never saved.
export function markFailingChecks(apps = [], failing = new Set()) {
  if (!failing.size) return apps;
  return apps.map((app) => (failing.has(app.instanceId) ? { ...app, lastCheckFailed: true } : app));
}

export function summarizeStates(apps = []) {
  const summary = { connected: 0, attention: 0, unset: 0, total: 0 };
  for (const app of apps) {
    summary[integrationState(app)] += 1;
    summary.total += 1;
  }
  return summary;
}

// "empty" while nothing is typed, "valid" for http(s) URLs, "invalid" otherwise.
export function urlStatus(value) {
  const text = String(value || "").trim();
  if (!text) return "empty";
  return /^https?:\/\/[^\s/$.?#][^\s]*$/i.test(text) ? "valid" : "invalid";
}

// Short, readable form of a saved URL for the card summary (no protocol or trailing slash).
export function displayUrl(value) {
  return String(value || "")
    .trim()
    .replace(/^https?:\/\//i, "")
    .replace(/\/+$/, "");
}

// Arr apps are shown in groups by what they do. Order inside a group follows the catalog, so
// several instances of the same app sit next to each other.
export const ARR_GROUPS = [
  { id: "library", slugs: ["sonarr", "radarr", "lidarr", "readarr", "whisparr"] },
  { id: "indexers", slugs: ["prowlarr", "bazarr"] },
  { id: "tvAlternative", slugs: ["sickchill"] },
];

export function groupArrApps(apps = []) {
  const kindOf = (app) => String(app?.slug || app?.name || "").trim().toLowerCase();
  const known = new Set(ARR_GROUPS.flatMap((group) => group.slugs));
  const groups = ARR_GROUPS.map((group) => ({
    id: group.id,
    apps: group.slugs.flatMap((slug) => apps.filter((app) => kindOf(app) === slug)),
  }));
  // Anything the catalog does not know yet still shows up, in the first group.
  const strays = apps.filter((app) => !known.has(kindOf(app)));
  if (strays.length) groups[0].apps = [...groups[0].apps, ...strays];
  return groups.filter((group) => group.apps.length > 0);
}

// What the credentials of an app look like on its row:
// "optional" the app does not need a key, "saved" a key is on the server (or the app answers),
// "missing" the app is filled in but nothing usable is saved, so it cannot connect until re-entered
// (for example when a stored key can no longer be decrypted).
export function credentialState(app, { secretOptional = false } = {}) {
  if (app?.secretUnreadable) return "missing";
  if (secretOptional) return "optional";
  if (String(app?.values?.secret || "").trim() || isLiveConnected(app)) return "saved";
  return String(app?.values?.url || "").trim() ? "missing" : "saved";
}

// Recent checks for one app, newest first. Percent healthy, latest result and, when the
// latest check failed, since when it has been failing.
export function healthSummary(entries = []) {
  const list = Array.isArray(entries) ? entries : [];
  if (!list.length) return { total: 0, percent: null, latest: null, failingSince: null };
  const ok = list.filter((entry) => entry?.ok).length;
  let failingSince = null;
  if (!list[0]?.ok) {
    for (const entry of list) {
      if (entry?.ok) break;
      failingSince = entry?.checkedAt || failingSince;
    }
  }
  return { total: list.length, percent: Math.round((ok / list.length) * 100), latest: list[0], failingSince };
}

// Oldest to newest, capped, for the small uptime strip.
export function healthTimeline(entries = [], limit = 24) {
  return [...(Array.isArray(entries) ? entries : [])]
    .sort((a, b) => new Date(a?.checkedAt || 0) - new Date(b?.checkedAt || 0))
    .slice(-limit);
}

// Configured apps first, "not configured" ones after them. Order is otherwise kept.
export function configuredFirst(apps = []) {
  const set = apps.filter((app) => integrationState(app) !== "unset");
  const unset = apps.filter((app) => integrationState(app) === "unset");
  return [...set, ...unset];
}

// Search text and status filter for the list tabs. The query matches the name, the label the user
// gave it, the address and what the app does; "all" keeps every status.
// Display names that differ from the stored name. Saved integrations keep their original name (it is
// matched on), so renames happen only here: Overseerr is shown as Seerr/Overseerr since Seerr took over.
const APP_DISPLAY_NAMES = { overseerr: "Seerr/Overseerr" };

export function appDisplayName(app) {
  const key = String(app?.slug || app?.name || "").toLowerCase();
  return APP_DISPLAY_NAMES[key] || app?.name || "";
}

export function matchesQuery(app, query) {
  const needle = String(query || "").trim().toLowerCase();
  if (!needle) return true;
  const haystack = [app?.name, appDisplayName(app), app?.values?.label, app?.values?.url, app?.purpose, app?.protocol, app?.description, app?.slug]
    .map((part) => String(part || "").toLowerCase())
    .join(" ");
  return needle.split(/\s+/).every((word) => haystack.includes(word));
}

export function filterApps(apps = [], { query = "", status = "all" } = {}) {
  return apps.filter((app) => matchesQuery(app, query) && (status === "all" || integrationState(app) === status));
}

// How many recent checks to show when a row is opened, newest first.
export function recentChecks(entries = [], limit = 6) {
  return [...(Array.isArray(entries) ? entries : [])]
    .sort((a, b) => new Date(b?.checkedAt || 0) - new Date(a?.checkedAt || 0))
    .slice(0, limit);
}
