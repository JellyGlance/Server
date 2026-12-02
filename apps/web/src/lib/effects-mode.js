// "Reduce motion & effects": one switch for everything that keeps the GPU busy. Stored per browser as
// "auto" (follow the system's reduced-motion setting), "on" or "off". The resolved result is written to
// <html data-fx="reduced|full"> so CSS can drop heavy effects, and announced with EFFECTS_EVENT so the
// mascot and other scripted animation can stop.
export const EFFECTS_KEY = "jellyglance.effects";
export const EFFECTS_EVENT = "jellyglance-effects-updated";
export const EFFECTS_MODES = ["auto", "on", "off"];

export function normalizeEffectsMode(value) {
  return EFFECTS_MODES.includes(value) ? value : "auto";
}

// "on" always reduces, "off" never does, "auto" follows prefers-reduced-motion.
export function resolveReduced(mode, systemPrefersReduced) {
  const normalized = normalizeEffectsMode(mode);
  if (normalized === "on") return true;
  if (normalized === "off") return false;
  return Boolean(systemPrefersReduced);
}

const QUERY = "(prefers-reduced-motion: reduce)";

function systemPrefersReduced() {
  return typeof window !== "undefined" && Boolean(window.matchMedia?.(QUERY).matches);
}

export function getEffectsMode() {
  try {
    return normalizeEffectsMode(localStorage.getItem(EFFECTS_KEY));
  } catch {
    return "auto";
  }
}

export function isReduced() {
  return resolveReduced(getEffectsMode(), systemPrefersReduced());
}

export function applyEffectsMode() {
  const reduced = isReduced();
  document.documentElement.dataset.fx = reduced ? "reduced" : "full";
  return reduced;
}

export function setEffectsMode(mode) {
  localStorage.setItem(EFFECTS_KEY, normalizeEffectsMode(mode));
  applyEffectsMode();
  window.dispatchEvent(new Event(EFFECTS_EVENT));
}

// Call once at start up. Keeps data-fx in step with the setting, other tabs and the system preference.
export function initEffectsMode() {
  applyEffectsMode();
  const refresh = () => {
    applyEffectsMode();
    window.dispatchEvent(new Event(EFFECTS_EVENT));
  };
  window.addEventListener("storage", (event) => {
    if (event.key === EFFECTS_KEY) refresh();
  });
  window.matchMedia?.(QUERY).addEventListener?.("change", refresh);
}
