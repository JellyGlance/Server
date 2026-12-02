// Pure helpers for the Backups page: sizes, ages, the totals strip and checking the off-box form.

export function formatFileSize(sizeInBytes = 0) {
  const units = ["B", "KB", "MB", "GB", "TB"];
  let size = Number(sizeInBytes) || 0;
  let unitIndex = 0;
  while (size >= 1024 && unitIndex < units.length - 1) {
    size /= 1024;
    unitIndex += 1;
  }
  return `${size.toFixed(unitIndex === 0 ? 0 : unitIndex === 1 ? 1 : 2)} ${units[unitIndex]}`;
}

// Whole days between a date and now; null when the date is missing or not a date.
export function ageInDays(value, now = Date.now()) {
  const time = new Date(value).getTime();
  if (!value || Number.isNaN(time)) return null;
  return Math.max(0, Math.floor((now - time) / 86400000));
}

export function sortNewestFirst(files = []) {
  return [...files].sort((a, b) => new Date(b?.datecreated || 0) - new Date(a?.datecreated || 0));
}

export function summarizeBackups(files = [], tables = []) {
  const sorted = sortNewestFirst(files);
  const included = tables.filter((table) => !table.Excluded).length;
  return {
    count: sorted.length,
    totalSize: sorted.reduce((sum, file) => sum + Number(file?.size || 0), 0),
    latest: sorted[0] || null,
    tablesIncluded: included,
    tablesTotal: tables.length,
  };
}

export const EMPTY_DESTINATION = { kind: "local", url: "", username: "", secret: "", bucket: "", region: "us-east-1", prefix: "" };

export function normalizeDestination(dest = {}) {
  return {
    kind: ["webdav", "s3"].includes(String(dest?.kind || "").toLowerCase()) ? String(dest.kind).toLowerCase() : "local",
    url: dest?.url || "",
    username: dest?.username || "",
    secret: dest?.secret || "",
    bucket: dest?.bucket || "",
    region: dest?.region || "us-east-1",
    prefix: dest?.prefix || "",
  };
}

export function isDestinationDirty(current, saved) {
  const a = normalizeDestination(current);
  const b = normalizeDestination(saved);
  return Object.keys(a).some((key) => a[key] !== b[key]);
}

// Which fields of the form are missing or malformed. Empty list means the destination can be saved and tested.
export function destinationProblems(dest = {}) {
  const value = normalizeDestination(dest);
  if (value.kind === "local") return [];
  const problems = [];
  const url = value.url.trim();
  if (!url) problems.push("url");
  else if (!/^https?:\/\/[^\s/$.?#][^\s]*$/i.test(url) && value.kind === "webdav") problems.push("url");
  if (value.kind === "s3") {
    if (!value.bucket.trim()) problems.push("bucket");
    if (!value.username.trim()) problems.push("username");
    if (!value.secret.trim()) problems.push("secret");
  }
  return problems;
}

export const BACKUP_TYPES = ["json", "database", "full"];

export function countByType(files = []) {
  return files.reduce(
    (counts, file) => {
      if (file?.safety) counts.safety += 1;
      else if (BACKUP_TYPES.includes(file?.type)) counts[file.type] += 1;
      else counts.json += 1;
      return counts;
    },
    { json: 0, database: 0, full: 0, safety: 0 }
  );
}

// Real backups and the safety copies made before restores are shown in separate lists.
export function splitSafety(files = []) {
  const backups = [];
  const safety = [];
  for (const file of files) (file?.safety ? safety : backups).push(file);
  return { backups, safety };
}

// What the Contents column shows. JSON counts datasets (the tables chosen in the coverage list), the
// other types count PostgreSQL tables, so the unit is part of the answer and the two never read as equal.
export function contentsOf(file) {
  const count = Number.isFinite(file?.tables) ? file.tables : null;
  if (file?.damaged) return { kind: "damaged", count: null };
  if (count === null) return { kind: "unknown", count: null };
  if (file.type === "full") return { kind: "full", count };
  if (file.type === "database") return { kind: "tables", count };
  return { kind: "datasets", count };
}

// How the Off-box cell reads. A missing destination is a neutral "off", never a warning.
export function offboxStateOf(file, destinationKind) {
  if (file?.offbox) return file.offbox.ok ? "copied" : "failed";
  if (file?.safety) return "none";
  return destinationKind && destinationKind !== "local" ? "pending" : "off";
}

export function canCopyOffbox(file, destinationKind) {
  return Boolean(file) && !file.safety && !file.damaged && destinationKind !== "local" && Boolean(destinationKind);
}

// What the restore panel shows for a compatibility report: blockers first, then warnings.
export function compatItems(compat) {
  if (!compat) return [];
  return [
    ...(compat.blockers || []).map((code) => ({ kind: "block", code })),
    ...(compat.warnings || []).map((code) => ({ kind: "warn", code })),
  ];
}

export const RESTORE_WORD = "RESTORE";

export function canConfirmFullRestore(typed, compat) {
  return String(typed || "").trim() === RESTORE_WORD && Boolean(compat?.ok);
}

export function clampRetentionValue(value, max) {
  const number = Math.floor(Number(value));
  if (!Number.isFinite(number) || number < 0) return 0;
  return Math.min(number, max);
}

export function isRetentionDirty(current, saved) {
  return JSON.stringify(current) !== JSON.stringify(saved);
}

export const DEFAULT_RETENTION = { json: { keepLast: 5, keepDays: 0 }, database: { keepLast: 3, keepDays: 0 }, full: { keepLast: 3, keepDays: 0 } };

// ---- Schedule form ------------------------------------------------------------------------------

export const SCHEDULE_FREQUENCIES = ["daily", "weekly", "custom"];
const SCHEDULE_FIELDS = ["enabled", "frequency", "time", "weekday", "cron", "type", "offbox", "notifyOnSuccess", "notifyOnFailure"];

export const EMPTY_SCHEDULE = {
  enabled: false,
  frequency: "daily",
  time: "03:00",
  weekday: 0,
  cron: "0 3 * * *",
  type: "json",
  offbox: true,
  notifyOnSuccess: false,
  notifyOnFailure: true,
};

// Only the fields the form edits, with defaults filled in.
export function scheduleForm(schedule = {}) {
  const form = { ...EMPTY_SCHEDULE };
  for (const key of SCHEDULE_FIELDS) if (schedule?.[key] !== undefined && schedule[key] !== null) form[key] = schedule[key];
  form.weekday = Number(form.weekday) || 0;
  return form;
}

export function isScheduleDirty(current, saved) {
  const a = scheduleForm(current);
  const b = scheduleForm(saved);
  return SCHEDULE_FIELDS.some((key) => a[key] !== b[key]);
}

// Field names that cannot be saved yet. The server checks again, this is for the inline messages.
export function scheduleProblems(form = {}) {
  const value = scheduleForm(form);
  const problems = [];
  if (value.frequency === "custom") {
    if (String(value.cron).trim().split(/\s+/).filter(Boolean).length !== 5) problems.push("cron");
  } else if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(String(value.time))) {
    problems.push("time");
  }
  return problems;
}

export const NOTIFICATION_STATUSES = ["sent", "off", "disabled", "no-channel", "failed", "not-configured"];

// Key suffix for a notification status, falling back to "off" for anything unexpected.
export function notificationStatusKey(status) {
  return (NOTIFICATION_STATUSES.includes(status) ? status : "off").replace(/-/g, "_").toUpperCase();
}

export function triggerKey(trigger) {
  return ["Scheduled", "Manual", "Automatic"].includes(trigger) ? String(trigger).toUpperCase() : "MANUAL";
}
