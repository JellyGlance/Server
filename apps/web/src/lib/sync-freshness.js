// Whether a background sync result is recent enough to trust a green "connected" light.
// Older than this, the last good result is shown as stale rather than live.
export const STALE_AFTER_MINUTES = 60;

export function isStaleSync(syncedAt, { now = Date.now(), maxMinutes = STALE_AFTER_MINUTES } = {}) {
  if (!syncedAt) return true;
  const at = Date.parse(syncedAt);
  return Number.isNaN(at) || now - at > maxMinutes * 60000;
}

// One status light for an app: failed beats stale beats connected.
export function syncLight({ connected, stale }) {
  if (!connected) return "is-disconnected";
  return stale ? "is-stale" : "is-connected";
}
