import { describe, test } from "node:test";
import assert from "node:assert/strict";

import { STALE_CHUNK_KEY, STALE_CHUNK_WINDOW_MS, initStaleChunkReload, shouldReloadForStaleChunk } from "../src/lib/stale-chunk.js";

function memoryStorage(initial = {}) {
  const data = { ...initial };
  return { getItem: (key) => (key in data ? data[key] : null), setItem: (key, value) => void (data[key] = String(value)), data };
}

describe("stale chunk reload", () => {
  test("reloads once, then not again within the window", () => {
    const storage = memoryStorage();
    assert.equal(shouldReloadForStaleChunk(storage, 1000), true);
    assert.equal(storage.data[STALE_CHUNK_KEY], "1000");
    assert.equal(shouldReloadForStaleChunk(storage, 1000 + STALE_CHUNK_WINDOW_MS - 1), false);
    assert.equal(shouldReloadForStaleChunk(storage, 1000 + STALE_CHUNK_WINDOW_MS), true);
  });

  test("never reloads when storage is unavailable, so it cannot loop", () => {
    const broken = { getItem: () => { throw new Error("blocked"); }, setItem: () => {} };
    assert.equal(shouldReloadForStaleChunk(broken, 1), false);
  });

  test("the listener reloads on a preload error and can be removed", () => {
    const listeners = {};
    const target = { addEventListener: (name, fn) => (listeners[name] = fn), removeEventListener: (name) => delete listeners[name] };
    let reloads = 0;
    let prevented = 0;
    const stop = initStaleChunkReload(target, memoryStorage(), () => reloads++);
    listeners["vite:preloadError"]({ preventDefault: () => prevented++ });
    listeners["vite:preloadError"]({ preventDefault: () => prevented++ });
    assert.deepEqual({ reloads, prevented }, { reloads: 1, prevented: 1 }, "the second error inside the window is left alone");
    stop();
    assert.equal(listeners["vite:preloadError"], undefined);
  });
});
