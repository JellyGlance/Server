// Backup locations: the list of places a finished backup is copied to, besides this server's own backup folder.
// Pure helpers (validation, migration, copy records, retention) live here; the I/O is in backup-copy.js and the
// protocol code in backup-adapters.js.
const { randomUUID } = require("crypto");
const path = require("path");

const SETTINGS_KEY = "BackupDestinations";
const COPIES_KEY = "BackupCopies";
const LEGACY_KEY = "BackupDestination";
const LEGACY_LOG_KEY = "BackupOffbox";

const LOCATION_TYPES = ["webdav", "s3", "smb", "nfs", "ftp", "sftp"];
const SECRET_FIELDS = ["password", "privateKey"];
const FTP_SECURITY = ["none", "explicit", "implicit"];
const COPY_RECORD_LIMIT = 400;
const MAX_LOCATIONS = 20;
const BLOCKED_HOSTS = new Set(["169.254.169.254", "metadata.google.internal", "metadata.goog"]);
const DEFAULT_PORTS = { smb: 445, ftp: 21, sftp: 22 };
const TYPE_NAMES = { webdav: "WebDAV", s3: "S3", smb: "SMB share", nfs: "NFS / mounted folder", ftp: "FTP", sftp: "SFTP" };

const FIELDS = {
  webdav: ["url", "username"],
  s3: ["url", "bucket", "region", "prefix", "username", "pathStyle"],
  smb: ["host", "port", "share", "folder", "domain", "username"],
  nfs: ["path"],
  ftp: ["host", "port", "folder", "username", "security", "allowSelfSigned"],
  sftp: ["host", "port", "folder", "username", "hostFingerprint"],
};

const text = (value, max = 300) => String(value ?? "").trim().slice(0, max);
const bool = (value) => value === true || value === "true";

function clampInt(value, max) {
  const number = Math.floor(Number(value));
  if (!Number.isFinite(number) || number < 0) return 0;
  return Math.min(number, max);
}

function validHost(host) {
  if (!host || host.length > 253) return false;
  if (BLOCKED_HOSTS.has(host.toLowerCase())) return false;
  return /^[A-Za-z0-9._-]+$/.test(host) || /^\[[0-9A-Fa-f:.]+\]$/.test(host);
}

function validHttpUrl(value) {
  try {
    const parsed = new URL(value);
    if (!["http:", "https:"].includes(parsed.protocol)) return false;
    if (parsed.username || parsed.password) return false;
    return validHost(parsed.hostname);
  } catch {
    return false;
  }
}

// A remote sub-folder. Keeps a leading "/" (absolute on SFTP/FTP), drops a trailing one, refuses "..".
function normalizeFolder(value) {
  const raw = text(value, 400).replace(/\\/g, "/").replace(/\/{2,}/g, "/");
  if (!raw) return { ok: true, value: "" };
  const parts = raw.split("/").filter(Boolean);
  if (parts.some((part) => part === ".." || part === "." || /["\0;]/.test(part))) return { ok: false, value: "" };
  return { ok: true, value: `${raw.startsWith("/") ? "/" : ""}${parts.join("/")}` };
}

function normalizeFingerprint(value) {
  const raw = text(value, 120).replace(/^SHA256:/i, "").replace(/=+$/, "");
  return raw ? `SHA256:${raw}` : "";
}

// Cleans one location from the form. saved is the stored version (for an edit), so blank secret fields keep
// their saved value. encrypt turns a new secret into its stored form. backupDir is refused as an NFS path.
function normalizeLocation(input = {}, { saved = null, encrypt = (value) => value, backupDir = null, idFactory = randomUUID } = {}) {
  const source = input && typeof input === "object" ? input : {};
  const errors = [];
  const type = LOCATION_TYPES.includes(source.type) ? source.type : saved?.type || null;
  if (!type) {
    errors.push("type");
    return { location: null, errors };
  }
  const location = {
    id: saved?.id || idFactory(),
    type,
    name: text(source.name, 60) || saved?.name || TYPE_NAMES[type],
    enabled: source.enabled === undefined ? (saved ? saved.enabled !== false : true) : bool(source.enabled),
    retention: {
      keepLast: clampInt(source.retention?.keepLast ?? saved?.retention?.keepLast ?? 0, 365),
      keepDays: clampInt(source.retention?.keepDays ?? saved?.retention?.keepDays ?? 0, 3650),
    },
  };

  for (const field of FIELDS[type]) {
    const value = source[field] !== undefined ? source[field] : saved?.type === type ? saved[field] : undefined;
    if (field === "port") location.port = value === undefined || value === "" ? DEFAULT_PORTS[type] : clampInt(value, 65535) || DEFAULT_PORTS[type];
    else if (field === "pathStyle" || field === "allowSelfSigned") location[field] = bool(value);
    else if (field === "security") location.security = FTP_SECURITY.includes(value) ? value : "none";
    else if (field === "region") location.region = text(value, 60) || "us-east-1";
    else if (field === "hostFingerprint") location.hostFingerprint = normalizeFingerprint(value);
    else location[field] = text(value);
  }

  if (type === "webdav" || type === "s3") {
    location.url = location.url.replace(/\/+$/, "");
    if (!validHttpUrl(location.url)) errors.push("url");
    if (type === "s3" && !location.bucket) errors.push("bucket");
    if (type === "s3" && !/^[A-Za-z0-9._-]{0,255}$/.test(location.bucket)) errors.push("bucket");
  }
  if (["smb", "ftp", "sftp"].includes(type)) {
    if (!validHost(location.host)) errors.push("host");
    if (location.port < 1) errors.push("port");
    const folder = normalizeFolder(location.folder);
    if (!folder.ok) errors.push("folder");
    location.folder = folder.value;
    if (type !== "ftp" && !location.username) errors.push("username");
  }
  if (type === "smb") {
    if (!/^[^\\/"*:<>?|;]{1,80}$/.test(location.share)) errors.push("share");
    if (location.domain && !/^[A-Za-z0-9._-]{1,64}$/.test(location.domain)) errors.push("domain");
  }
  if (type === "nfs") {
    const resolved = location.path ? path.posix.normalize(location.path.replace(/\\/g, "/")).replace(/\/+$/, "") : "";
    location.path = resolved;
    const insideBackups = backupDir && (resolved === backupDir || resolved.startsWith(`${backupDir.replace(/\/+$/, "")}/`));
    if (!resolved.startsWith("/") || resolved === "" || resolved.split("/").includes("..") || insideBackups) errors.push("path");
  }

  for (const field of SECRET_FIELDS) {
    const allowed = field === "password" ? type !== "nfs" : type === "sftp";
    if (!allowed) continue;
    const incoming = typeof source[field] === "string" ? source[field] : "";
    if (source[`clear_${field}`] === true) location[field] = "";
    else if (incoming) location[field] = encrypt(field === "privateKey" ? incoming.trim() : incoming);
    else location[field] = saved?.type === type ? saved[field] || "" : "";
  }
  if (type === "sftp" && !location.password && !location.privateKey) errors.push("password");
  if (type === "s3" && !location.password) errors.push("password");

  return { location, errors: [...new Set(errors)] };
}

// What the browser sees: never a secret, only whether one is saved.
function publicLocation(location) {
  if (!location) return null;
  const out = {};
  for (const [key, value] of Object.entries(location)) {
    if (SECRET_FIELDS.includes(key)) out[`has${key[0].toUpperCase()}${key.slice(1)}`] = Boolean(value);
    else out[key] = value;
  }
  return out;
}

function withSecrets(location, decrypt = (value) => value) {
  const out = { ...location };
  for (const field of SECRET_FIELDS) if (out[field]) out[field] = decrypt(out[field]) || "";
  return out;
}

// Hides any secret that a library echoed into an error message.
function scrubMessage(message, location = {}) {
  let out = String(message || "").slice(0, 400);
  for (const field of SECRET_FIELDS) {
    const secret = location[field];
    if (secret && secret.length >= 3) out = out.split(secret).join("***");
  }
  return out.slice(0, 200);
}

function readList(settings = {}) {
  return Array.isArray(settings[SETTINGS_KEY]) ? settings[SETTINGS_KEY].filter((item) => item && LOCATION_TYPES.includes(item.type)) : null;
}

// The single WebDAV/S3 destination from before becomes the first entry of the list, and its copy log follows it.
// changed is true when something has to be written back (the old keys are then cleared).
function migrateLegacy(settings = {}, { encrypt = (value) => value, id = "migrated" } = {}) {
  const existing = readList(settings);
  if (existing) return { locations: existing, copies: settings[COPIES_KEY] || {}, changed: false };
  const legacy = settings[LEGACY_KEY] && typeof settings[LEGACY_KEY] === "object" ? settings[LEGACY_KEY] : {};
  const kind = String(legacy.kind || "local").toLowerCase();
  const locations = [];
  const copies = {};
  if ((kind === "webdav" || kind === "http" || kind === "s3") && String(legacy.url || "").trim()) {
    const type = kind === "s3" ? "s3" : "webdav";
    const location = {
      id,
      type,
      name: TYPE_NAMES[type],
      enabled: true,
      retention: { keepLast: 0, keepDays: 0 },
      url: text(legacy.url).replace(/\/+$/, ""),
      username: text(legacy.username),
      password: legacy.secret ? encrypt(String(legacy.secret)) : "",
    };
    if (type === "s3") Object.assign(location, { bucket: text(legacy.bucket), region: text(legacy.region) || "us-east-1", prefix: text(legacy.prefix), pathStyle: bool(legacy.pathStyle) });
    locations.push(location);
    const log = settings[LEGACY_LOG_KEY] && typeof settings[LEGACY_LOG_KEY] === "object" ? settings[LEGACY_LOG_KEY] : {};
    for (const [file, entry] of Object.entries(log)) {
      if (!entry || typeof entry !== "object") continue;
      copies[file] = { [id]: { ok: Boolean(entry.ok), at: entry.at || null, error: entry.error || null, name: location.name, type } };
    }
  }
  return { locations, copies, changed: true };
}

function recordCopy(copies = {}, filename, location, result, at = new Date().toISOString()) {
  const next = { ...copies, [filename]: { ...(copies[filename] || {}), [location.id]: { ok: Boolean(result.ok), at, error: result.ok ? null : scrubMessage(result.error || "Copy failed"), name: location.name, type: location.type } } };
  const newest = (entry) => Math.max(0, ...Object.values(entry).map((item) => new Date(item?.at || 0).getTime() || 0));
  const kept = Object.entries(next).sort((a, b) => newest(b[1]) - newest(a[1])).slice(0, COPY_RECORD_LIMIT);
  return Object.fromEntries(kept);
}

// Rebuilds the records instead of deleting by name, so a request-supplied name never becomes
// a property write (and "__proto__" and friends can't reach the prototype).
function forgetCopy(copies = {}, filename, locationId) {
  if (!Object.hasOwn(copies, filename) || !Object.hasOwn(copies[filename] || {}, locationId)) return copies;
  const rest = Object.entries(copies[filename]).filter(([key]) => key !== locationId);
  return Object.fromEntries(
    Object.entries(copies).flatMap(([key, value]) => (key !== filename ? [[key, value]] : rest.length ? [[key, Object.fromEntries(rest)]] : []))
  );
}

function forgetLocation(copies = {}, locationId) {
  let next = copies;
  for (const filename of Object.keys(copies)) next = forgetCopy(next, filename, locationId);
  return next;
}

// Where a file's copies are, for the list on the Backups page. Locations that were removed are left out.
function copiesForFile(copies = {}, filename, locations = []) {
  const entry = copies[filename] || {};
  return locations.filter((location) => entry[location.id]).map((location) => ({ id: location.id, name: location.name, type: location.type, ok: Boolean(entry[location.id].ok), at: entry[location.id].at || null, error: entry[location.id].error || null }));
}

// The old single "offbox" field, kept so notifications and older clients still read one state.
function summarizeCopies(list = []) {
  if (!list.length) return null;
  const failed = list.find((item) => !item.ok);
  const newest = list.reduce((a, b) => (new Date(b.at || 0) > new Date(a.at || 0) ? b : a));
  return { ok: !failed, at: newest.at || null, kind: list.length === 1 ? list[0].type : "multiple", error: failed?.error || null };
}

// Which locations a run copies to. ids === undefined/null means every enabled location; an explicit list may
// name a disabled location (a one-off manual copy), but unknown ids are ignored.
function selectTargets(locations = [], ids = null) {
  if (ids === null || ids === undefined) return locations.filter((location) => location.enabled !== false);
  const wanted = new Set((Array.isArray(ids) ? ids : String(ids).split(",")).map((id) => String(id).trim()).filter(Boolean));
  return locations.filter((location) => wanted.has(location.id));
}

// Files to delete at one location after a new copy: only files this server copied there successfully.
// keepLast keeps the newest N; keepDays removes copies older than N days. 0 means no limit.
function retentionVictims(copies = {}, location, now = new Date()) {
  const keepLast = Number(location?.retention?.keepLast) || 0;
  const keepDays = Number(location?.retention?.keepDays) || 0;
  if (!keepLast && !keepDays) return [];
  const mine = Object.entries(copies)
    .filter(([, entry]) => entry?.[location.id]?.ok)
    .map(([filename, entry]) => ({ filename, at: new Date(entry[location.id].at || 0).getTime() || 0 }))
    .sort((a, b) => b.at - a.at);
  const cutoff = keepDays ? now.getTime() - keepDays * 86400000 : null;
  return mine.filter((item, index) => (keepLast && index >= keepLast) || (cutoff !== null && item.at < cutoff)).map((item) => item.filename);
}

module.exports = {
  SETTINGS_KEY,
  COPIES_KEY,
  LEGACY_KEY,
  LEGACY_LOG_KEY,
  LOCATION_TYPES,
  SECRET_FIELDS,
  MAX_LOCATIONS,
  TYPE_NAMES,
  normalizeLocation,
  normalizeFolder,
  normalizeFingerprint,
  publicLocation,
  withSecrets,
  scrubMessage,
  readList,
  migrateLegacy,
  recordCopy,
  forgetCopy,
  forgetLocation,
  copiesForFile,
  summarizeCopies,
  selectTargets,
  retentionVictims,
};
