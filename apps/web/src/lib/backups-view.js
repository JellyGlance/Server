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
// Every kind of file in the backup folder. Settings files (.jgsettings) are made on their own with a
// passphrase, or alongside a Full backup, so schedules still choose from BACKUP_TYPES.
export const FILE_TYPES = [...BACKUP_TYPES, "settings"];

export function countByType(files = []) {
  return files.reduce(
    (counts, file) => {
      if (file?.safety) counts.safety += 1;
      else if (FILE_TYPES.includes(file?.type)) counts[file.type] += 1;
      else counts.json += 1;
      return counts;
    },
    { json: 0, database: 0, full: 0, settings: 0, safety: 0 }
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
  if (file.type === "settings") return { kind: "settings", count };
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

export const DEFAULT_RETENTION = { json: { keepLast: 5, keepDays: 0 }, database: { keepLast: 3, keepDays: 0 }, full: { keepLast: 3, keepDays: 0 }, settings: { keepLast: 5, keepDays: 0 } };

// ---- Schedule form ------------------------------------------------------------------------------

export const SCHEDULE_FREQUENCIES = ["daily", "weekly", "custom"];
const SCHEDULE_FIELDS = ["name", "enabled", "frequency", "time", "weekday", "cron", "type", "offbox", "destinations", "keepLast", "keepDays"];
const NOTIFICATION_FIELDS = ["notifyOnSuccess", "notifyOnFailure"];
export const MAX_SCHEDULE_NAME = 60;

export const EMPTY_SCHEDULE = {
  name: "",
  enabled: false,
  frequency: "daily",
  time: "03:00",
  weekday: 0,
  cron: "0 3 * * *",
  type: "json",
  offbox: true,
  destinations: null,
  keepLast: 0,
  keepDays: 0,
};

export const EMPTY_NOTIFICATIONS = { notifyOnSuccess: false, notifyOnFailure: true };

// Only the fields the form edits, with defaults filled in. A stored schedule keeps its retention in schedule.retention.
export function scheduleForm(schedule = {}) {
  const form = { ...EMPTY_SCHEDULE };
  const source = { ...(schedule || {}), keepLast: schedule?.keepLast ?? schedule?.retention?.keepLast, keepDays: schedule?.keepDays ?? schedule?.retention?.keepDays };
  for (const key of SCHEDULE_FIELDS) if (source[key] !== undefined && source[key] !== null) form[key] = source[key];
  form.weekday = Number(form.weekday) || 0;
  form.destinations = Array.isArray(form.destinations) ? [...form.destinations] : null;
  form.keepLast = Number.isFinite(Number(form.keepLast)) && String(form.keepLast).trim() !== "" ? Number(form.keepLast) : form.keepLast;
  form.keepDays = Number.isFinite(Number(form.keepDays)) && String(form.keepDays).trim() !== "" ? Number(form.keepDays) : form.keepDays;
  return form;
}

export function isScheduleDirty(current, saved) {
  const a = scheduleForm(current);
  const b = scheduleForm(saved);
  return SCHEDULE_FIELDS.some((key) => JSON.stringify(a[key]) !== JSON.stringify(b[key]));
}

// Field names that cannot be saved yet. The server checks again, this is for the inline messages.
export function scheduleProblems(form = {}) {
  const value = scheduleForm(form);
  const problems = [];
  if (String(value.name).trim().length > MAX_SCHEDULE_NAME) problems.push("name");
  if (value.frequency === "custom") {
    if (String(value.cron).trim().split(/\s+/).filter(Boolean).length !== 5) problems.push("cron");
  } else if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(String(value.time))) {
    problems.push("time");
  }
  const whole = (number, max) => Number.isInteger(Number(number)) && String(number).trim() !== "" && Number(number) >= 0 && Number(number) <= max;
  if (!whole(value.keepLast, 365)) problems.push("keepLast");
  if (!whole(value.keepDays, 3650)) problems.push("keepDays");
  return problems;
}

// The body the schedule API takes.
export function scheduleBody(form = {}) {
  const value = scheduleForm(form);
  const { keepLast, keepDays, ...rest } = value;
  return { ...rest, name: String(value.name).trim(), retention: { keepLast: Number(keepLast) || 0, keepDays: Number(keepDays) || 0 } };
}

export function notificationForm(notifications = {}) {
  const form = { ...EMPTY_NOTIFICATIONS };
  for (const key of NOTIFICATION_FIELDS) if (typeof notifications?.[key] === "boolean") form[key] = notifications[key];
  return form;
}

export function isNotificationDirty(current, saved) {
  const a = notificationForm(current);
  const b = notificationForm(saved);
  return NOTIFICATION_FIELDS.some((key) => a[key] !== b[key]);
}

// The checked "copy to" locations of a schedule form (this server is always kept, so it is not part of the list).
export function pickedTargets(locations = [], form = {}) {
  return form.offbox === false ? [] : resolveTargets(locations, form.destinations ?? null);
}

// Ticking or unticking one remote location: the new offbox and destinations values for the form.
export function toggleScheduleTarget(locations = [], form = {}, id) {
  const current = new Set(pickedTargets(locations, form));
  if (current.has(id)) current.delete(id);
  else current.add(id);
  const picked = locations.map((location) => location.id).filter((value) => current.has(value));
  if (!picked.length) return { offbox: false, destinations: null };
  const enabled = resolveTargets(locations, null);
  const all = picked.length === enabled.length && picked.every((value, index) => value === enabled[index]);
  return { offbox: true, destinations: all ? null : picked };
}

// The names a schedule copies to, remote locations first; the caller adds "this server".
export function targetNames(locations = [], schedule = {}) {
  const ids = new Set(pickedTargets(locations, schedule));
  return locations.filter((location) => ids.has(location.id)).map((location) => location.name);
}

export const NOTIFICATION_STATUSES = ["sent", "off", "disabled", "no-channel", "failed", "not-configured"];

// Key suffix for a notification status, falling back to "off" for anything unexpected.
export function notificationStatusKey(status) {
  return (NOTIFICATION_STATUSES.includes(status) ? status : "off").replace(/-/g, "_").toUpperCase();
}

export function triggerKey(trigger) {
  return ["Scheduled", "Manual", "Automatic"].includes(trigger) ? String(trigger).toUpperCase() : "MANUAL";
}

// ---- Backup locations ---------------------------------------------------------------------------

export const LOCATION_TYPES = ["smb", "nfs", "ftp", "sftp", "webdav", "s3"];
const LOCATION_PORTS = { smb: 445, ftp: 21, sftp: 22 };

// A blank add/edit form. Secrets are never sent to the browser, so they always start empty.
export function locationForm(location = {}) {
  const type = LOCATION_TYPES.includes(location?.type) ? location.type : "smb";
  return {
    id: location?.id || null,
    type,
    name: location?.name || "",
    enabled: location?.enabled !== false,
    keepLast: location?.retention?.keepLast ?? 0,
    keepDays: location?.retention?.keepDays ?? 0,
    host: location?.host || "",
    port: location?.port || LOCATION_PORTS[type] || "",
    share: location?.share || "",
    folder: location?.folder || "",
    domain: location?.domain || "",
    path: location?.path || "",
    url: location?.url || "",
    bucket: location?.bucket || "",
    region: location?.region || "us-east-1",
    prefix: location?.prefix || "",
    pathStyle: Boolean(location?.pathStyle),
    username: location?.username || "",
    password: "",
    privateKey: "",
    hasPassword: Boolean(location?.hasPassword),
    hasPrivateKey: Boolean(location?.hasPrivateKey),
    security: location?.security || "none",
    allowSelfSigned: Boolean(location?.allowSelfSigned),
    hostFingerprint: location?.hostFingerprint || "",
  };
}

// Switching type keeps the shared fields and resets the port to the new type's default.
export function changeLocationType(form, type) {
  const next = { ...form, type };
  next.port = LOCATION_PORTS[type] || "";
  if (type === "ftp" && form.security === "implicit") next.port = 990;
  return next;
}

// What goes to the server: only the fields for this type, and secrets only when typed.
export function locationPayload(form) {
  const base = { type: form.type, name: form.name.trim(), enabled: form.enabled, retention: { keepLast: clampRetentionValue(form.keepLast, 365), keepDays: clampRetentionValue(form.keepDays, 3650) } };
  const pick = (...keys) => Object.fromEntries(keys.map((key) => [key, typeof form[key] === "string" ? form[key].trim() : form[key]]));
  const secrets = {};
  if (form.password) secrets.password = form.password;
  if (form.privateKey) secrets.privateKey = form.privateKey;
  const byType = {
    smb: pick("host", "port", "share", "folder", "domain", "username"),
    nfs: pick("path"),
    ftp: pick("host", "port", "folder", "username", "security", "allowSelfSigned"),
    sftp: pick("host", "port", "folder", "username", "hostFingerprint"),
    webdav: pick("url", "username"),
    s3: pick("url", "bucket", "region", "prefix", "username", "pathStyle"),
  };
  return { ...base, ...byType[form.type], ...(form.type === "nfs" ? {} : secrets), ...(form.id ? { id: form.id } : {}) };
}

const HOST_PATTERN = /^[A-Za-z0-9._-]+$|^\[[0-9A-Fa-f:.]+\]$/;

// Fields to flag before saving. The server checks again.
export function locationProblems(form = {}) {
  const problems = [];
  const needsHost = ["smb", "ftp", "sftp"].includes(form.type);
  if (needsHost && !HOST_PATTERN.test(String(form.host || "").trim())) problems.push("host");
  if (needsHost && form.port !== "" && (Number(form.port) < 1 || Number(form.port) > 65535)) problems.push("port");
  if (needsHost && String(form.folder || "").split(/[\\/]/).includes("..")) problems.push("folder");
  if (form.type === "smb" && !String(form.share || "").trim()) problems.push("share");
  if ((form.type === "smb" || form.type === "sftp") && !String(form.username || "").trim()) problems.push("username");
  if (form.type === "sftp" && !form.password && !form.privateKey && !form.hasPassword && !form.hasPrivateKey) problems.push("password");
  if (form.type === "nfs") {
    const value = String(form.path || "").trim();
    if (!value.startsWith("/") || value === "/" || value.split("/").includes("..")) problems.push("path");
  }
  if (form.type === "webdav" || form.type === "s3") {
    if (!/^https?:\/\/[^\s/$.?#][^\s]*$/i.test(String(form.url || "").trim())) problems.push("url");
  }
  if (form.type === "s3") {
    if (!String(form.bucket || "").trim()) problems.push("bucket");
    if (!String(form.username || "").trim()) problems.push("username");
    if (!form.password && !form.hasPassword) problems.push("password");
  }
  return problems;
}

// A one-line address for the list, e.g. \\nas\backups\jellyglance or sftp://me@box:22/backups.
export function locationTarget(location = {}) {
  const folder = location.folder ? `/${String(location.folder).replace(/^\/+/, "")}` : "";
  switch (location.type) {
    case "smb":
      return `\\\\${location.host}\\${location.share}${folder.replace(/\//g, "\\")}`;
    case "nfs":
      return location.path || "";
    case "ftp":
      return `${location.security && location.security !== "none" ? "ftps" : "ftp"}://${location.host}${location.port && location.port !== 21 ? `:${location.port}` : ""}${folder}`;
    case "sftp":
      return `sftp://${location.username ? `${location.username}@` : ""}${location.host}${location.port && location.port !== 22 ? `:${location.port}` : ""}${folder}`;
    case "s3": {
      let host = location.url || "";
      try {
        host = new URL(location.url).host;
      } catch {
        // keep the raw value
      }
      return `${location.bucket || "?"}${location.prefix ? `/${location.prefix}` : ""} · ${host}`;
    }
    default:
      return location.url || "";
  }
}

// The chips on a backup row: this server first, then every remote copy we know of.
export function copyChips(file) {
  const remote = Array.isArray(file?.copies) ? file.copies : [];
  return [{ id: "local", type: "local", ok: true, name: null }, ...remote.map((copy) => ({ id: copy.id, type: copy.type, ok: Boolean(copy.ok), name: copy.name, at: copy.at || null, error: copy.error || null }))];
}

// Which remote locations a run copies to: null means every enabled one.
export function resolveTargets(locations = [], destinations = null) {
  if (!Array.isArray(destinations)) return locations.filter((location) => location.enabled !== false).map((location) => location.id);
  const known = new Set(locations.map((location) => location.id));
  return destinations.filter((id) => known.has(id));
}

// Toggling one location in a "copy to" list. Going back to exactly the enabled set returns null (all enabled).
export function toggleTarget(locations = [], destinations = null, id) {
  const current = new Set(resolveTargets(locations, destinations));
  if (current.has(id)) current.delete(id);
  else current.add(id);
  const picked = locations.map((location) => location.id).filter((value) => current.has(value));
  const enabled = resolveTargets(locations, null);
  return picked.length === enabled.length && picked.every((value, index) => value === enabled[index]) ? null : picked;
}

export function formatPercent(part, total) {
  if (!Number.isFinite(part) || !Number.isFinite(total) || total <= 0) return 0;
  return Math.max(0, Math.min(100, Math.round((part / total) * 100)));
}

// A plain-words reading of the common cron shapes, so a custom schedule is not shown as raw cron.
// Returns null for anything else; the caller then shows the expression as typed.
export function describeCron(cron) {
  const parts = String(cron || "").trim().split(/\s+/);
  if (parts.length !== 5) return null;
  const [minute, hour, dom, month, dow] = parts;
  if (dom !== "*" || month !== "*") return null;
  const num = (value, max) => (/^\d+$/.test(value) && Number(value) <= max ? Number(value) : null);
  const step = (value) => {
    const match = /^\*\/(\d+)$/.exec(value);
    return match && Number(match[1]) > 0 ? Number(match[1]) : null;
  };
  const pad = (value) => String(value).padStart(2, "0");
  if (dow === "*" && hour === "*" && step(minute)) return { kind: "minutes", count: step(minute) };
  if (dow === "*" && num(minute, 59) === 0 && step(hour)) return { kind: "hours", count: step(hour) };
  const h = num(hour, 23);
  const m = num(minute, 59);
  if (h === null || m === null) return null;
  const time = `${pad(h)}:${pad(m)}`;
  if (dow === "*") return { kind: "daily", time };
  const day = num(dow, 7);
  return day === null ? null : { kind: "weekly", weekday: day % 7, time };
}
