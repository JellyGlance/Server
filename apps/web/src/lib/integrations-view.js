// Pure helpers for the Integrations page: how an integration is classified, how Arr apps are
// grouped and how URLs are checked. Kept out of the page component so they can be unit tested.

// An integration counts as live when it was marked connected, or its last check said so.
export function isLiveConnected(app) {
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
  { id: "library", slugs: ["sonarr", "radarr", "lidarr", "readarr"] },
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
