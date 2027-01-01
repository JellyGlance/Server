// Helpers for stats windows that come back empty because nobody has watched anything recently.

const DAY_MS = 24 * 60 * 60 * 1000;

export function daysSince(value, now = Date.now()) {
  const time = new Date(value).getTime();
  if (!Number.isFinite(time)) return null;
  // Rounded like timeAgo() on the Home "All quiet" banner, so both say the same number of days.
  return Math.max(0, Math.round((now - time) / DAY_MS));
}

// The smallest preset that reaches back past the last play, or the exact number of days (plus one)
// when the last play is older than every preset.
export function suggestStatsWindow(lastPlayDays, presets = [7, 30, 90]) {
  if (!Number.isFinite(lastPlayDays)) return null;
  const needed = lastPlayDays + 1;
  const preset = [...presets].sort((a, b) => a - b).find((value) => value >= needed);
  return preset || needed;
}

export function lastPlayHint(lastPlayDays) {
  if (!Number.isFinite(lastPlayDays)) return "";
  if (lastPlayDays === 0) return "The last play was today.";
  if (lastPlayDays === 1) return "The last play was yesterday.";
  return `The last play was ${lastPlayDays} days ago.`;
}
