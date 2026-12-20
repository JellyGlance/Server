// After the server is updated, a page that was already open can ask for a script file that no longer exists
// (build files have new names each time). Vite reports that as "vite:preloadError". Reloading once fetches the new
// page; the guard stops a reload loop if the file is missing for another reason.
export const STALE_CHUNK_KEY = "jg-stale-chunk-reload";
export const STALE_CHUNK_WINDOW_MS = 30000;

export function shouldReloadForStaleChunk(storage, now = Date.now()) {
  try {
    const raw = storage.getItem(STALE_CHUNK_KEY);
    const last = raw === null || raw === undefined ? NaN : Number(raw);
    if (Number.isFinite(last) && now - last >= 0 && now - last < STALE_CHUNK_WINDOW_MS) return false;
    storage.setItem(STALE_CHUNK_KEY, String(now));
    return true;
  } catch {
    return false;
  }
}

export function initStaleChunkReload(target = window, storage = window.sessionStorage, reload = () => window.location.reload()) {
  const handler = (event) => {
    if (!shouldReloadForStaleChunk(storage)) return;
    event?.preventDefault?.();
    reload();
  };
  target.addEventListener("vite:preloadError", handler);
  return () => target.removeEventListener("vite:preloadError", handler);
}
