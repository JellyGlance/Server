// The list of backup schedules: model, validation, migration of the old single schedule, which schedules are due,
// where each backup came from, and per-schedule retention. Pure (no database, no clock unless passed in), so it can be
// tested directly. The cron maths lives in backup-schedule.js; running and saving is in backup-run.js.
const { randomUUID } = require("crypto");
const { normalizeSchedule, cronFor, evaluateDue, nextRun } = require("./backup-schedule");

const LIST_KEY = "BackupSchedules";
const STATES_KEY = "BackupSchedulesState";
const NOTIFY_KEY = "BackupNotifications";
const ORIGINS_KEY = "BackupOrigins";
const LEGACY_KEY = "BackupSchedule";
const MAX_SCHEDULES = 20;
const ORIGIN_RECORD_LIMIT = 400;
const MIGRATED_ID = "migrated";
const TYPE_NAMES = { json: "JSON", database: "Database", full: "Full" };
const FREQUENCY_NAMES = { daily: "Daily", weekly: "Weekly", custom: "Custom" };

const text = (value, max = 60) => String(value ?? "").trim().slice(0, max);

function clampInt(value, max) {
  const number = Math.floor(Number(value));
  if (!Number.isFinite(number) || number < 0) return 0;
  return Math.min(number, max);
}

function defaultName(entry = {}) {
  return `${FREQUENCY_NAMES[entry.frequency] || "Daily"} ${TYPE_NAMES[entry.type] || "JSON"}`;
}

function normalizeNotifications(input = {}) {
  const source = input && typeof input === "object" ? input : {};
  const flag = (value, fallback) => (value === undefined || value === null ? fallback : value === true || value === "true");
  return { notifyOnSuccess: flag(source.notifyOnSuccess, false), notifyOnFailure: flag(source.notifyOnFailure, true) };
}

// Cleans one schedule from the form. saved is the stored version (for an edit): fields not sent keep their value.
// errors lists the field names that were rejected; nothing is saved when it is not empty.
function normalizeEntry(input = {}, { saved = null, now = new Date(), idFactory = randomUUID } = {}) {
  const source = input && typeof input === "object" ? input : {};
  const merged = { ...(saved || {}), ...source };
  const { schedule, errors } = normalizeSchedule(merged, { now, previous: saved });
  const retention = source.retention !== undefined ? source.retention : saved?.retention;
  const retentionSource = retention && typeof retention === "object" ? retention : {};
  const entry = {
    id: saved?.id || text(source.id, 64).replace(/[^A-Za-z0-9_-]/g, "") || idFactory(),
    name: "",
    enabled: schedule.enabled,
    frequency: schedule.frequency,
    time: schedule.time,
    weekday: schedule.weekday,
    cron: schedule.cron,
    type: schedule.type,
    offbox: schedule.offbox,
    destinations: schedule.destinations,
    retention: { keepLast: clampInt(retentionSource.keepLast, 365), keepDays: clampInt(retentionSource.keepDays, 3650) },
    enabledAt: schedule.enabledAt,
  };
  entry.name = text(source.name !== undefined ? source.name : saved?.name) || defaultName(entry);
  return { schedule: entry, errors };
}

// The old single schedule (BackupSchedule + BackupScheduleState) becomes the first entry of the list. Reading never
// writes: changed says whether the new keys still have to be stored (and the old one cleared).
function migrateLegacy(settings = {}) {
  if (Array.isArray(settings[LIST_KEY])) {
    const schedules = settings[LIST_KEY].filter((item) => item && typeof item === "object" && item.id);
    return { configured: true, changed: false, schedules, states: settings[STATES_KEY] && typeof settings[STATES_KEY] === "object" ? settings[STATES_KEY] : {}, notifications: normalizeNotifications(settings[NOTIFY_KEY]) };
  }
  const legacy = settings[LEGACY_KEY] && typeof settings[LEGACY_KEY] === "object" ? settings[LEGACY_KEY] : null;
  if (!legacy) return { configured: false, changed: false, schedules: [], states: {}, notifications: normalizeNotifications(settings[NOTIFY_KEY]) };
  const { schedule } = normalizeEntry({ ...legacy, id: MIGRATED_ID }, { idFactory: () => MIGRATED_ID });
  // Setting a schedule up never catches up on earlier slots, so the original moment is kept.
  schedule.enabledAt = schedule.enabled ? legacy.enabledAt || schedule.enabledAt : null;
  const legacyState = settings.BackupScheduleState && typeof settings.BackupScheduleState === "object" ? settings.BackupScheduleState : {};
  // The old "last run" was the latest backup of any kind; only a scheduled one belongs to the schedule.
  const ownRun = legacyState.lastRun?.trigger === "Scheduled" ? legacyState.lastRun : null;
  const states = legacyState.lastSlot || ownRun ? { [MIGRATED_ID]: { lastSlot: legacyState.lastSlot || null, lastRun: ownRun } } : {};
  return { configured: true, changed: true, schedules: [schedule], states, notifications: normalizeNotifications(legacy) };
}

// Schedules that are due now, oldest slot first (list order breaks ties). Only the first can start; the others wait.
function dueSchedules({ schedules = [], states = {}, now = new Date() }) {
  const due = [];
  schedules.forEach((schedule, index) => {
    const result = evaluateDue({ schedule, now, lastSlot: states[schedule.id]?.lastSlot || null });
    if (result.due) due.push({ schedule, slot: result.slot, index });
  });
  return due.sort((a, b) => a.slot.getTime() - b.slot.getTime() || a.index - b.index);
}

// The next few runs across every enabled schedule, soonest first.
function upcomingRuns(schedules = [], from = new Date(), { perSchedule = 3, total = 6 } = {}) {
  const runs = [];
  for (const schedule of schedules) {
    if (!schedule.enabled) continue;
    let cursor = from;
    for (let i = 0; i < perSchedule; i++) {
      const at = nextRun(cronFor(schedule), cursor);
      if (!at) break;
      runs.push({ id: schedule.id, name: schedule.name, type: schedule.type, at });
      cursor = at;
    }
  }
  return runs.sort((a, b) => a.at.getTime() - b.at.getTime()).slice(0, total);
}

// ---- Where a backup came from --------------------------------------------------------------

function recordOrigin(origins = {}, filename, { scheduleId = null, scheduleName = null, trigger = "Manual" } = {}, at = new Date().toISOString()) {
  return { ...origins, [filename]: { scheduleId: scheduleId || null, scheduleName: scheduleName ? text(scheduleName) : null, trigger: String(trigger || "Manual"), at } };
}

// Keeps only records of files that still exist, newest first, capped.
function tidyOrigins(origins = {}, existingNames = []) {
  const alive = new Set(existingNames);
  const entries = Object.entries(origins).filter(([name]) => alive.has(name));
  entries.sort((a, b) => new Date(b[1]?.at || 0) - new Date(a[1]?.at || 0));
  return Object.fromEntries(entries.slice(0, ORIGIN_RECORD_LIMIT));
}

// What the Backups list shows for one file: null when unknown (made before schedules were tracked).
function originView(origins = {}, filename, schedules = []) {
  const record = origins[filename];
  if (!record) return null;
  if (!record.scheduleId) return { kind: "manual", scheduleId: null, name: null, removed: false };
  const current = schedules.find((item) => item.id === record.scheduleId);
  return { kind: "schedule", scheduleId: record.scheduleId, name: current?.name || record.scheduleName || null, removed: !current };
}

function countStored(names = [], origins = {}) {
  const counts = {};
  for (const name of names) {
    const id = origins[name]?.scheduleId;
    if (id) counts[id] = (counts[id] || 0) + 1;
  }
  return counts;
}

// Newest backup file each schedule still has, by the time its origin was recorded. Lets a schedule
// show when it last ran even when no run state was saved (for example after a restore).
function newestStored(names = [], origins = {}) {
  const newest = {};
  for (const name of names) {
    const origin = origins[name];
    const id = origin?.scheduleId;
    if (!id || !origin.at || Number.isNaN(Date.parse(origin.at))) continue;
    if (!newest[id] || Date.parse(origin.at) > Date.parse(newest[id].at)) newest[id] = { at: origin.at, filename: name };
  }
  return newest;
}

// ---- Per-schedule retention ------------------------------------------------------------------

function hasOwnRetention(schedule) {
  return Boolean(schedule?.retention && (Number(schedule.retention.keepLast) > 0 || Number(schedule.retention.keepDays) > 0));
}

// Files whose schedule has its own retention rule. The default per-type rules leave these alone.
function governedNames(files = [], origins = {}, schedules = []) {
  const governed = new Set();
  for (const file of files) {
    const id = origins[file.name]?.scheduleId;
    if (!id) continue;
    const schedule = schedules.find((item) => item.id === id);
    if (hasOwnRetention(schedule)) governed.add(file.name);
  }
  return governed;
}

// Files to delete because of a schedule's own rule: keep the newest N of that schedule's backups and/or those
// younger than N days. The newest backup of a schedule is always kept. 0 means no limit.
function selectScheduleVictims(files = [], origins = {}, schedules = [], now = Date.now()) {
  const doomed = [];
  for (const schedule of schedules) {
    if (!hasOwnRetention(schedule)) continue;
    const keepLast = Number(schedule.retention.keepLast) || 0;
    const keepDays = Number(schedule.retention.keepDays) || 0;
    const mine = files.filter((file) => origins[file.name]?.scheduleId === schedule.id).sort((a, b) => new Date(b.datecreated || 0) - new Date(a.datecreated || 0));
    mine.forEach((file, index) => {
      if (index === 0) return;
      const time = new Date(file.datecreated || 0).getTime();
      const tooMany = keepLast > 0 && index >= keepLast;
      const tooOld = keepDays > 0 && time > 0 && now - time > keepDays * 86400000;
      if (tooMany || tooOld) doomed.push(file);
    });
  }
  return doomed;
}

module.exports = {
  LIST_KEY,
  STATES_KEY,
  NOTIFY_KEY,
  ORIGINS_KEY,
  newestStored,
  LEGACY_KEY,
  MAX_SCHEDULES,
  ORIGIN_RECORD_LIMIT,
  MIGRATED_ID,
  defaultName,
  normalizeNotifications,
  normalizeEntry,
  migrateLegacy,
  dueSchedules,
  upcomingRuns,
  recordOrigin,
  tidyOrigins,
  originView,
  countStored,
  hasOwnRetention,
  governedNames,
  selectScheduleVictims,
};
