// Letterboxd ratings are half stars from 0.5 to 5, shown the way Letterboxd shows them: ★★★½.
export function stars(rating) {
  const value = Number(rating);
  if (!Number.isFinite(value) || value <= 0) return "";
  const halves = Math.round(Math.min(value, 5) * 2);
  return "★".repeat(Math.floor(halves / 2)) + (halves % 2 ? "½" : "");
}

// "2026-11-25" (a date with no time) as a short local date, without shifting a day across time zones.
export function diaryDate(value, locale) {
  if (!value) return "";
  const [year, month, day] = String(value).split("-").map(Number);
  if (!year || !month || !day) return String(value);
  return new Intl.DateTimeFormat(locale, { day: "numeric", month: "short", year: "numeric" }).format(new Date(year, month - 1, day));
}

export const profileUrl = (username) => `https://letterboxd.com/${encodeURIComponent(username)}/`;

// The friends who logged a film, short enough for a rail card: "anna, ben +2".
export function friendNames(friends = [], shown = 2) {
  const names = friends.map((friend) => friend.username).filter(Boolean);
  if (names.length <= shown) return names.join(", ");
  return `${names.slice(0, shown).join(", ")} +${names.length - shown}`;
}
