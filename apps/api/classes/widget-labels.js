// Readable time labels for dashboard widgets (Homarr, Homepage). Their templates cannot format
// dates, so every known timestamp field gets a sibling "<field>Label": "12m ago", "in 3h",
// "Tomorrow 05:00", "Thu 18 Dec". The original ISO value is left untouched.

const DATE_FIELDS = new Set(["playedAt", "lastAt", "at", "ranAt", "added", "date", "nextAt", "lastAtDate", "backupAt", "checkedAt"]);
const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

function pad(value) {
  return String(value).padStart(2, "0");
}

function dayStart(date) {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
}

function shortDate(date, now) {
  const options = { weekday: "short", day: "numeric", month: "short" };
  if (date.getFullYear() !== now.getFullYear()) options.year = "numeric";
  return date.toLocaleDateString("en-GB", options).replace(",", "");
}

function timeLabel(value, now = new Date()) {
  if (!value) return "";
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  const diff = date.getTime() - now.getTime();
  const abs = Math.abs(diff);
  const clock = `${pad(date.getHours())}:${pad(date.getMinutes())}`;
  if (diff <= 0) {
    if (abs < MINUTE) return "just now";
    if (abs < HOUR) return `${Math.floor(abs / MINUTE)}m ago`;
    if (abs < DAY) return `${Math.floor(abs / HOUR)}h ago`;
    if (abs < 7 * DAY) return `${Math.floor(abs / DAY)}d ago`;
    return shortDate(date, now);
  }
  const days = Math.round((dayStart(date) - dayStart(now)) / DAY);
  if (abs < HOUR) return `in ${Math.max(1, Math.round(abs / MINUTE))}m`;
  if (days === 0) return `Today ${clock}`;
  if (days === 1) return `Tomorrow ${clock}`;
  return shortDate(date, now);
}

function withDateLabels(payload, now = new Date()) {
  if (Array.isArray(payload)) return payload.map((entry) => withDateLabels(entry, now));
  if (!payload || typeof payload !== "object" || payload instanceof Date) return payload;
  const out = {};
  for (const [key, value] of Object.entries(payload)) {
    out[key] = value && typeof value === "object" ? withDateLabels(value, now) : value;
    if (DATE_FIELDS.has(key) && !(`${key}Label` in payload)) out[`${key}Label`] = timeLabel(value, now);
  }
  return out;
}

module.exports = { timeLabel, withDateLabels };
