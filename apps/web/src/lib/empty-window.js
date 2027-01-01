// Helpers for stats windows that come back empty because nobody has watched anything recently.

const DAY_MS = 24 * 60 * 60 * 1000;

export function daysSince(value, now = Date.now()) {
  const time = new Date(value).getTime();
  if (!Number.isFinite(time)) return null;
  // Rounded like timeAgo() on the Home "All quiet" banner, so both say the same number of days.
  return Math.max(0, Math.round((now - time) / DAY_MS));
}

// The smallest preset that reaches back past the last play, or the exact span when the last play is
// older than every preset. The stats API starts a window at midnight (CURRENT_DATE - (days - 1)) and
// lastPlayDays is rounded for display, so two days of margin keep the last play inside the window.
export function suggestStatsWindow(lastPlayDays, presets = [7, 30, 90]) {
  if (!Number.isFinite(lastPlayDays)) return null;
  const needed = lastPlayDays + 2;
  const preset = [...presets].sort((a, b) => a - b).find((value) => value >= needed);
  return preset || needed;
}

export function lastPlayHint(lastPlayDays) {
  if (!Number.isFinite(lastPlayDays)) return "";
  if (lastPlayDays === 0) return "The last play was today.";
  if (lastPlayDays === 1) return "The last play was yesterday.";
  return `The last play was ${lastPlayDays} days ago.`;
}
