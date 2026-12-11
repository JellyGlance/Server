// When the mascot's idle animation may run. It stops while the tab is hidden, while the mascot is scrolled out
// of view, when effects are reduced, and after IDLE_LIMIT_MS without any input (it keeps its rest pose).
export const IDLE_LIMIT_MS = 30000;

export function shouldAnimate({ enabled = true, hidden = false, visible = true, sinceInputMs = 0, limitMs = IDLE_LIMIT_MS } = {}) {
  return Boolean(enabled) && !hidden && Boolean(visible) && sinceInputMs < limitMs;
}

// Index of the animation frame for a time, or null if it is still the same frame as last time.
export function nextFrame(elapsedMs, fps, lastFrame) {
  const frame = Math.floor((Math.max(0, elapsedMs) / 1000) * fps);
  return frame === lastFrame ? null : frame;
}

// Shortly after the last input the idle settles to a calmer rate: about half the updates, which is
// still smooth for a slow breathing motion but halves the layout and paint work.
export const CALM_AFTER_MS = 6000;
export const CALM_FPS = 12;
export function minFrameGapMs(sinceInputMs) {
  return sinceInputMs >= CALM_AFTER_MS ? 1000 / CALM_FPS : 0;
}
