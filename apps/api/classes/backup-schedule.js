// Backup schedule: cron parsing, next and previous run times, validation and the notification text.
// Everything here is pure (no database, no clock unless passed in) so it can be tested directly.
// Times are in the server's local time zone (the TZ the process runs with).

const MAX_DAYS_SEARCHED = 1500;

const FIELD_RANGES = [
  { name: "minute", min: 0, max: 59 },
  { name: "hour", min: 0, max: 23 },
  { name: "day", min: 1, max: 31 },
  { name: "month", min: 1, max: 12, names: ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"], nameBase: 1 },
  { name: "weekday", min: 0, max: 7, names: ["sun", "mon", "tue", "wed", "thu", "fri", "sat"], nameBase: 0 },
];

function parseValue(token, range) {
  const lower = token.toLowerCase();
  if (range.names) {
    const index = range.names.indexOf(lower);
    if (index !== -1) return index + range.nameBase;
  }
  if (!/^\d+$/.test(token)) return NaN;
  return Number(token);
}

function parseField(text, range) {
  const values = new Set();
  for (const part of String(text).split(",")) {
    if (!part) return null;
    const [rangeText, stepText, extra] = part.split("/");
    if (extra !== undefined) return null;
    let step = 1;
    if (stepText !== undefined) {
      if (!/^\d+$/.test(stepText) || Number(stepText) < 1) return null;
      step = Number(stepText);
    }
    let low;
    let high;
    if (rangeText === "*") {
      low = range.min;
      high = range.name === "weekday" ? 6 : range.max;
    } else if (rangeText.includes("-")) {
      const [a, b, more] = rangeText.split("-");
      if (more !== undefined) return null;
      low = parseValue(a, range);
      high = parseValue(b, range);
    } else {
      low = parseValue(rangeText, range);
      high = stepText !== undefined ? range.max : low;
    }
    if (!Number.isInteger(low) || !Number.isInteger(high) || low < range.min || high > range.max || low > high) return null;
    for (let value = low; value <= high; value += step) values.add(range.name === "weekday" && value === 7 ? 0 : value);
  }
  return values.size ? values : null;
}

// Five fields: minute hour day-of-month month day-of-week. Supports *, lists, ranges, steps and month/day names.
function parseCron(expression) {
  const parts = String(expression || "").trim().split(/\s+/);
  if (parts.length !== 5 || !parts[0]) return { valid: false, error: "fields" };
  const sets = [];
  for (let i = 0; i < 5; i++) {
    const set = parseField(parts[i], FIELD_RANGES[i]);
    if (!set) return { valid: false, error: FIELD_RANGES[i].name };
    sets.push(set);
  }
  const [minutes, hours, days, months, weekdays] = sets;
  return {
    valid: true,
    minutes: [...minutes].sort((a, b) => a - b),
    hours: [...hours].sort((a, b) => a - b),
    days,
    months,
    weekdays,
    dayRestricted: parts[2] !== "*",
    weekdayRestricted: parts[4] !== "*",
  };
}

function dayMatches(cron, date) {
  if (!cron.months.has(date.getMonth() + 1)) return false;
  const dayOk = cron.days.has(date.getDate());
  const weekdayOk = cron.weekdays.has(date.getDay());
  // Standard cron: when both day fields are restricted, either may match.
  if (cron.dayRestricted && cron.weekdayRestricted) return dayOk || weekdayOk;
  return dayOk && weekdayOk;
}

function nextRun(expression, from = new Date()) {
  const cron = typeof expression === "string" ? parseCron(expression) : expression;
  if (!cron?.valid) return null;
  const start = new Date(from.getTime());
  start.setSeconds(0, 0);
  for (let offset = 0; offset < MAX_DAYS_SEARCHED; offset++) {
    const day = new Date(start.getFullYear(), start.getMonth(), start.getDate() + offset);
    if (!dayMatches(cron, day)) continue;
    for (const hour of cron.hours) {
      for (const minute of cron.minutes) {
        const candidate = new Date(day.getFullYear(), day.getMonth(), day.getDate(), hour, minute, 0, 0);
        if (candidate.getTime() > from.getTime()) return candidate;
      }
    }
  }
  return null;
}

// The latest scheduled time at or before `from`.
function previousRun(expression, from = new Date()) {
  const cron = typeof expression === "string" ? parseCron(expression) : expression;
  if (!cron?.valid) return null;
  for (let offset = 0; offset < MAX_DAYS_SEARCHED; offset++) {
    const day = new Date(from.getFullYear(), from.getMonth(), from.getDate() - offset);
    if (!dayMatches(cron, day)) continue;
    for (let h = cron.hours.length - 1; h >= 0; h--) {
      for (let m = cron.minutes.length - 1; m >= 0; m--) {
        const candidate = new Date(day.getFullYear(), day.getMonth(), day.getDate(), cron.hours[h], cron.minutes[m], 0, 0);
        if (candidate.getTime() <= from.getTime()) return candidate;
      }
    }
  }
  return null;
}

const FREQUENCIES = ["daily", "weekly", "custom"];
const TYPES = ["json", "database", "full"];
const DEFAULT_SCHEDULE = {
  enabled: false,
  frequency: "daily",
  time: "03:00",
  weekday: 0,
  cron: "0 3 * * *",
  type: "json",
  offbox: true,
  // null copies to every enabled backup location; a list of ids copies only to those.
  destinations: null,
  notifyOnSuccess: false,
  notifyOnFailure: true,
  enabledAt: null,
};

function cronFor(schedule) {
  if (schedule.frequency === "custom") return schedule.cron;
  const [hour, minute] = String(schedule.time).split(":").map(Number);
  return schedule.frequency === "weekly" ? `${minute} ${hour} * * ${schedule.weekday}` : `${minute} ${hour} * * *`;
}

// Cleans user input. errors lists the field names that were rejected ("time", "cron"); those fields keep their default.
function normalizeSchedule(input = {}, { now = new Date(), previous = null } = {}) {
  const source = input && typeof input === "object" ? input : {};
  const errors = [];
  const schedule = { ...DEFAULT_SCHEDULE };
  schedule.enabled = source.enabled === true || source.enabled === "true";
  if (source.frequency !== undefined && !FREQUENCIES.includes(source.frequency)) errors.push("frequency");
  else if (source.frequency) schedule.frequency = source.frequency;
  if (source.time !== undefined) {
    if (/^([01]\d|2[0-3]):[0-5]\d$/.test(String(source.time))) schedule.time = String(source.time);
    else errors.push("time");
  }
  if (source.weekday !== undefined) {
    const weekday = Number(source.weekday);
    if (Number.isInteger(weekday) && weekday >= 0 && weekday <= 6) schedule.weekday = weekday;
    else errors.push("weekday");
  }
  if (source.cron !== undefined) {
    const cron = String(source.cron).trim();
    if (parseCron(cron).valid) schedule.cron = cron;
    else if (schedule.frequency === "custom" || cron) errors.push("cron");
  }
  if (source.type !== undefined && !TYPES.includes(source.type)) errors.push("type");
  else if (source.type) schedule.type = source.type;
  schedule.offbox = source.offbox === undefined ? DEFAULT_SCHEDULE.offbox : source.offbox === true || source.offbox === "true";
  if (source.destinations === null || source.destinations === undefined) schedule.destinations = null;
  else if (Array.isArray(source.destinations) && source.destinations.length <= 50) schedule.destinations = [...new Set(source.destinations.map((id) => String(id).trim()).filter((id) => /^[A-Za-z0-9_-]{1,64}$/.test(id)))];
  else errors.push("destinations");
  schedule.notifyOnSuccess = source.notifyOnSuccess === true || source.notifyOnSuccess === "true";
  schedule.notifyOnFailure = source.notifyOnFailure === undefined ? DEFAULT_SCHEDULE.notifyOnFailure : source.notifyOnFailure === true || source.notifyOnFailure === "true";

  // Starting (or changing) a schedule does not catch up on earlier slots: only runs after this moment count.
  const unchanged = previous && ["enabled", "frequency", "time", "weekday", "cron"].every((key) => previous[key] === schedule[key]);
  schedule.enabledAt = schedule.enabled ? (unchanged && previous.enabledAt ? previous.enabledAt : now.toISOString()) : null;
  return { schedule, errors };
}

function describeNextRuns(schedule, from = new Date(), count = 3) {
  const runs = [];
  let cursor = from;
  for (let i = 0; i < count; i++) {
    const next = nextRun(cronFor(schedule), cursor);
    if (!next) break;
    runs.push(next);
    cursor = next;
  }
  return runs;
}

// Is a run due? The most recent scheduled slot must be later than both the last slot that was started and the moment the schedule was set up.
function evaluateDue({ schedule, now = new Date(), lastSlot = null }) {
  if (!schedule?.enabled) return { due: false, reason: "disabled" };
  const slot = previousRun(cronFor(schedule), now);
  if (!slot) return { due: false, reason: "no-slot" };
  const baseline = Math.max(lastSlot ? new Date(lastSlot).getTime() : 0, schedule.enabledAt ? new Date(schedule.enabledAt).getTime() : now.getTime());
  if (slot.getTime() <= baseline) return { due: false, reason: "not-yet", slot };
  return { due: true, reason: "due", slot };
}

// ---- Notification text ----------------------------------------------------------------------

function formatBytes(size = 0) {
  const units = ["B", "KB", "MB", "GB", "TB"];
  let value = Number(size) || 0;
  let index = 0;
  while (value >= 1024 && index < units.length - 1) {
    value /= 1024;
    index += 1;
  }
  return `${value.toFixed(index === 0 ? 0 : index === 1 ? 1 : 2)} ${units[index]}`;
}

function formatDuration(ms = 0) {
  const seconds = Math.max(0, Math.round((Number(ms) || 0) / 100) / 10);
  if (seconds < 60) return `${seconds} s`;
  const minutes = Math.floor(seconds / 60);
  return `${minutes} min ${Math.round(seconds - minutes * 60)} s`;
}

const TYPE_LABELS = { json: "Portable JSON", database: "Database dump", full: "Full backup (zip)" };

function offboxState(files = []) {
  const copies = files.map((file) => file.offbox).filter(Boolean);
  if (copies.some((copy) => copy.ok === false)) return "failed";
  if (copies.some((copy) => copy.ok === true)) return "copied";
  return "off";
}

// The event and payload sent through the existing notification channels (webhooks). Uses the task events so
// webhooks with task filters keep working; the message carries the details.
function buildBackupNotification(summary = {}, { test = false } = {}) {
  const ok = summary.ok !== false;
  const files = Array.isArray(summary.files) ? summary.files : [];
  const size = files.reduce((sum, file) => sum + Number(file.size || 0), 0);
  const offbox = offboxState(files);
  const offboxError = files.map((file) => file.offbox?.error).find(Boolean) || null;
  const trigger = summary.trigger || "Manual";
  const scheduleName = summary.scheduleName ? String(summary.scheduleName).slice(0, 60) : null;
  const who = scheduleName ? `${trigger} "${scheduleName}"` : trigger;
  const typeLabel = TYPE_LABELS[summary.type] || TYPE_LABELS.json;
  const offboxText = offbox === "copied" ? "copied off-box" : offbox === "failed" ? `off-box copy failed${offboxError ? ` (${offboxError})` : ""}` : "no off-box copy";
  const parts = ok
    ? [`Backup completed (${who}, ${typeLabel})`, size ? formatBytes(size) : null, formatDuration(summary.durationMs), offboxText]
    : [`Backup failed (${who}, ${typeLabel})`, summary.error || "see the task log", formatDuration(summary.durationMs), files.length ? offboxText : null];
  const message = `${test ? "Test notification. " : ""}${parts.filter(Boolean).join(" · ")}`;
  return {
    event: ok ? "task_completed" : "task_failed",
    payload: {
      ...(test ? { test: true } : {}),
      taskName: "Backup",
      taskKey: "Backup",
      status: ok ? "completed" : "failed",
      backupType: summary.type || "json",
      backupTypeLabel: typeLabel,
      trigger,
      scheduleId: summary.scheduleId || null,
      scheduleName,
      files: files.map((file) => file.name),
      sizeBytes: size,
      sizeText: formatBytes(size),
      durationMs: Number(summary.durationMs || 0),
      durationText: formatDuration(summary.durationMs),
      offbox,
      offboxError,
      removed: Number(summary.removed || 0),
      error: ok ? null : summary.error || "Backup failed",
      message,
    },
  };
}

module.exports = {
  parseCron,
  nextRun,
  previousRun,
  normalizeSchedule,
  cronFor,
  describeNextRuns,
  evaluateDue,
  buildBackupNotification,
  formatBytes,
  formatDuration,
  offboxState,
  DEFAULT_SCHEDULE,
};
