// Runs the backup schedules and reports how backups went. The schedules (BackupSchedules), what each one last did
// (BackupSchedulesState) and the global notification choice (BackupNotifications) live in app settings; BackupScheduleState
// keeps the latest run of any kind. The older single schedule (BackupSchedule) is read as the first entry of the list and
// moved over the next time anything is saved. Notifications go through the webhooks the app already has, as task events.
// Nothing here talks to the database, workers or webhooks directly: they come in through `deps`, so the logic is testable
// and the environment switches (JG_DISABLE_SERVER_AUTOMATION, JG_DISABLE_NOTIFICATIONS) are checked in one place.

const { cronFor, nextRun, buildBackupNotification, offboxState } = require("./backup-schedule");
const lists = require("./backup-schedule-list");

const triggertype = require("../logging/triggertype");

const SCHEDULE_KEY = lists.LEGACY_KEY;
const STATE_KEY = "BackupScheduleState";
// Two scheduled backups never start within this long of each other; a due one waits for the next check.
const START_GAP_MS = 15000;
const startGuard = { at: 0 };
const announcedQueue = new Set();

function environmentFlags(env = process.env) {
  return {
    automationDisabled: env.JG_DISABLE_SERVER_AUTOMATION === "1",
    notificationsDisabled: env.JG_DISABLE_NOTIFICATIONS === "1",
  };
}

function defaultDeps() {
  const admin = require("./admin-history");
  return {
    env: process.env,
    now: () => new Date(),
    getSettings: admin.getSettings,
    mergeSettings: admin.mergeSettings,
    updateSettings: admin.updateSettings,
    getTaskManager: () => {
      const TaskManager = require("./task-manager");
      return new TaskManager().getInstance();
    },
    getWebhookManager: () => {
      const WebhookManager = require("./webhook-manager");
      return new WebhookManager();
    },
    log: (line) => console.log(line),
    listBackupNames: () => {
      try {
        const fs = require("fs");
        const { classifyBackupFile, isSafetyCopy } = require("../utils/backup-files");
        const dir = require("../utils/storage-paths").getBackupDir();
        return fs.readdirSync(dir).filter((name) => classifyBackupFile(name) && !isSafetyCopy(name));
      } catch {
        return [];
      }
    },
    onTaskEvent: (message) => {
      try {
        require("../ws").sendUpdate("BackupTask", message);
      } catch {
        // websocket not available (tests, worker)
      }
    },
  };
}

function withDefaults(deps = {}) {
  const merged = { ...defaultDeps(), ...deps };
  if (!deps.updateSettings && (deps.getSettings || deps.mergeSettings)) {
    merged.updateSettings = require("./app-settings").updateVia(merged.getSettings, merged.mergeSettings);
  }
  return merged;
}

// Settings writes go one after another so two quick updates cannot overwrite each other.
let writeChain = Promise.resolve();
function serial(task) {
  const run = writeChain.then(task, task);
  writeChain = run.catch(() => undefined);
  return run;
}

async function loadAll(deps) {
  return describeSettings((await deps.getSettings()) || {});
}

function describeSettings(settings) {
  const migrated = lists.migrateLegacy(settings);
  return {
    settings,
    configured: migrated.configured,
    schedules: migrated.schedules,
    states: migrated.states,
    notifications: migrated.notifications,
    globalState: settings[STATE_KEY] || {},
    // Reading never writes: the first save moves an old single schedule into the list.
    migration: migrated.changed ? { [lists.LIST_KEY]: migrated.schedules, [lists.STATES_KEY]: migrated.states, [lists.NOTIFY_KEY]: migrated.notifications, [SCHEDULE_KEY]: null } : null,
  };
}

// Lets change() say what to store, from the settings as stored now (under the row lock), and
// stores it together with any pending migration.
function update(deps, change) {
  return serial(() =>
    deps.updateSettings(async (settings) => {
      const all = describeSettings(settings);
      const outcome = await change(all);
      if (outcome?.patch) Object.assign(settings, all.migration || {}, outcome.patch);
      return outcome?.result;
    })
  );
}

// True when a schedule has been set up at least once. Until then the old fixed-interval backup task keeps running.
async function hasSchedule(deps) {
  const { configured } = await loadAll(withDefaults(deps));
  return configured;
}

// The old interval backup runs only if nobody set up a schedule and automation is not switched off.
async function legacyBackupAllowed(deps) {
  const d = withDefaults(deps);
  if (environmentFlags(d.env).automationDisabled) return false;
  return !(await hasSchedule(d));
}

async function countChannels(deps) {
  try {
    const manager = deps.getWebhookManager();
    const data = { taskKey: "Backup", taskName: "Backup" };
    const [success, failure] = await Promise.all([manager.getMatchingWebhooks("task_completed", data), manager.getMatchingWebhooks("task_failed", data)]);
    return { success: success.length, failure: failure.length };
  } catch {
    return { success: 0, failure: 0 };
  }
}

function scheduleView(schedule, all, now, stored, newest = {}) {
  const state = all.states[schedule.id] || {};
  const upcoming = schedule.enabled ? nextRun(cronFor(schedule), now) : null;
  // No saved run state but files from this schedule exist: the newest one is its last good run.
  const fromFiles = newest[schedule.id] ? { ok: true, at: newest[schedule.id].at, type: schedule.type, filename: newest[schedule.id].filename } : null;
  return {
    ...schedule,
    nextRun: upcoming ? upcoming.toISOString() : null,
    lastRun: state.lastRun || fromFiles,
    lastSlot: state.lastSlot || null,
    stored: stored[schedule.id] || 0,
  };
}

async function overview(deps) {
  const d = withDefaults(deps);
  const all = await loadAll(d);
  const flags = environmentFlags(d.env);
  const now = d.now();
  const names = d.listBackupNames();
  const origins = all.settings[lists.ORIGINS_KEY] || {};
  const stored = lists.countStored(names, origins);
  const newest = lists.newestStored(names, origins);
  const views = all.schedules.map((schedule) => scheduleView(schedule, all, now, stored, newest));
  const upcoming = lists.upcomingRuns(all.schedules, now);
  const first = views[0] || { ...lists.normalizeEntry({}, { now, idFactory: () => "new" }).schedule, nextRun: null, lastRun: null, lastSlot: null, stored: 0 };
  return {
    schedules: views,
    // Kept for the older single-schedule screens and scripts: the first schedule and the combined next runs.
    schedule: first,
    configured: all.configured,
    notifications: all.notifications,
    nextRuns: upcoming.map((run) => run.at.toISOString()),
    upcoming: upcoming.map((run) => ({ id: run.id, name: run.name, type: run.type, at: run.at.toISOString() })),
    lastRun: all.globalState.lastRun || null,
    lastSlot: first.lastSlot || null,
    maxSchedules: lists.MAX_SCHEDULES,
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || process.env.TZ || "UTC",
    serverTime: now.toISOString(),
    flags,
    legacy: !all.configured && !flags.automationDisabled,
    channels: await countChannels(d),
  };
}

// Adds a schedule (id null) or changes one. Nothing is stored when a field is rejected.
async function saveEntry(id, input, deps) {
  const d = withDefaults(deps);
  return update(d, (all) => {
    const saved = id ? all.schedules.find((item) => item.id === id) : null;
    if (id && !saved) return { result: { ok: false, notFound: true, errors: [] } };
    if (!id && all.schedules.length >= lists.MAX_SCHEDULES) return { result: { ok: false, errors: ["limit"] } };
    const { schedule, errors } = lists.normalizeEntry(input, { saved, now: d.now() });
    if (errors.length) return { result: { ok: false, errors } };
    const schedules = saved ? all.schedules.map((item) => (item.id === saved.id ? schedule : item)) : [...all.schedules, schedule];
    return { patch: { [lists.LIST_KEY]: schedules }, result: { ok: true, schedule, created: !saved } };
  });
}

const createSchedule = (input, deps) => saveEntry(null, input, deps);
const updateSchedule = (id, input, deps) => saveEntry(String(id), input, deps);

async function deleteSchedule(id, deps) {
  const d = withDefaults(deps);
  return update(d, (all) => {
    const saved = all.schedules.find((item) => item.id === id);
    if (!saved) return { result: { ok: false, notFound: true } };
    const states = Object.fromEntries(Object.entries(all.states || {}).filter(([key]) => key !== saved.id));
    return { patch: { [lists.LIST_KEY]: all.schedules.filter((item) => item.id !== id), [lists.STATES_KEY]: states }, result: { ok: true, schedule: saved } };
  });
}

// The older single-schedule call: it edits the first schedule (or creates it), and may carry the notification toggles.
async function saveSchedule(input, deps) {
  const d = withDefaults(deps);
  const body = input && typeof input === "object" ? input : {};
  const probe = await loadAll(d);
  const result = await saveEntry(probe.schedules[0]?.id || null, body, d);
  if (!result.ok) return result;
  if (body.notifyOnSuccess !== undefined || body.notifyOnFailure !== undefined) await saveNotifications(body, d);
  return result;
}

async function saveNotifications(input, deps) {
  const d = withDefaults(deps);
  return update(d, (all) => {
    const source = input && typeof input === "object" ? input : {};
    const notifications = lists.normalizeNotifications({ ...all.notifications, ...source });
    return { patch: { [lists.NOTIFY_KEY]: notifications }, result: { ok: true, notifications } };
  });
}

// What the Backups list needs to say where each file came from.
async function originContext(deps) {
  const all = await loadAll(withDefaults(deps));
  return { schedules: all.schedules, origins: all.settings[lists.ORIGINS_KEY] || {} };
}

// "sent", "failed", "no-channel", "disabled" (the environment forbids notifications) or "off" (this toggle is off).
async function sendNotification(built, { wanted, deps }) {
  if (!wanted) return { status: "off" };
  if (environmentFlags(deps.env).notificationsDisabled) return { status: "disabled" };
  const manager = deps.getWebhookManager();
  const matching = await manager.getMatchingWebhooks(built.event, built.payload);
  if (!matching.length) return { status: "no-channel" };
  const result = await manager.triggerEventWebhooks(built.event, built.payload);
  return { status: result === true ? "sent" : "failed" };
}

// Called when any backup run ends (scheduled, manual or the old task). Records the last run (also on its schedule)
// and sends the notification if one is wanted. The toggles are global; the message names the schedule.
async function onBackupFinished(summary = {}, deps) {
  const d = withDefaults(deps);
  const first = await loadAll(d);
  const built = buildBackupNotification(summary);
  let notified = { status: "off" };
  if (first.configured) {
    try {
      notified = await sendNotification(built, { wanted: summary.ok === false ? first.notifications.notifyOnFailure : first.notifications.notifyOnSuccess, deps: d });
    } catch (error) {
      notified = { status: "failed", error: error.message };
    }
  } else {
    notified = { status: "not-configured" };
  }
  const lastRun = {
    at: d.now().toISOString(),
    ok: summary.ok !== false,
    type: summary.type || "json",
    trigger: summary.trigger || "Manual",
    scheduleId: summary.scheduleId || null,
    scheduleName: summary.scheduleName || null,
    files: (summary.files || []).map((file) => file.name),
    sizeBytes: built.payload.sizeBytes,
    durationMs: built.payload.durationMs,
    offbox: (summary.files || []).length ? offboxState(summary.files) : "off",
    error: built.payload.error,
    notified: notified.status,
  };
  await update(d, (all) => {
    const patch = { [STATE_KEY]: { ...all.globalState, lastRun } };
    if (summary.scheduleId && all.schedules.some((item) => item.id === summary.scheduleId)) {
      patch[lists.STATES_KEY] = { ...all.states, [summary.scheduleId]: { ...(all.states[summary.scheduleId] || {}), lastRun } };
    }
    return { patch };
  });
  return { lastRun, notified };
}

// A notification with sample content, so the channels can be checked without waiting for a backup.
async function sendTestNotification({ kind = "success" } = {}, deps) {
  const d = withDefaults(deps);
  const { schedules } = await loadAll(d);
  const sample = schedules[0];
  const ok = kind !== "failure";
  const built = buildBackupNotification(
    {
      ok,
      type: sample?.type || "json",
      trigger: "Test",
      scheduleName: sample?.name,
      durationMs: 8400,
      files: ok ? [{ name: "example-backup", size: 20 * 1024 * 1024, offbox: { ok: true } }] : [],
      error: ok ? null : "Example error: the database server could not be reached",
    },
    { test: true }
  );
  const result = await sendNotification(built, { wanted: true, deps: d });
  return { status: result.status, event: built.event, preview: built.payload };
}

function optionsFor(schedule) {
  return { type: schedule.type, offbox: schedule.offbox, locations: schedule.destinations ?? null, trigger: "Scheduled", scheduleId: schedule.id, scheduleName: schedule.name };
}

// Checks whether a scheduled run is due and starts it. With dryRun nothing is started or saved.
// Only one backup runs at a time. When several schedules are due, the one with the oldest slot starts and the rest
// wait for the next check (each minute); a slot that is still waiting when a newer one arrives is simply replaced.
async function maybeRunScheduledBackup({ now, dryRun = false } = {}, deps) {
  const d = withDefaults(deps);
  const at = now || d.now();
  const flags = environmentFlags(d.env);
  const guard = d.guard || startGuard;
  const all = await loadAll(d);
  const due = lists.dueSchedules({ schedules: all.schedules, states: all.states, now: at });
  const slotOf = (item) => (item ? item.slot.toISOString() : null);
  const dueInfo = due.map((item) => ({ id: item.schedule.id, name: item.schedule.name, slot: item.slot.toISOString() }));
  if (flags.automationDisabled) return { ran: false, reason: "automation-disabled", wouldRun: due.length > 0, slot: slotOf(due[0]), due: dueInfo };
  if (!due.length) {
    const anyEnabled = all.schedules.some((item) => item.enabled);
    return { ran: false, reason: all.schedules.length === 0 ? "no-schedule" : anyEnabled ? "not-yet" : "disabled", slot: null, due: [] };
  }
  const next = due[0];
  const options = optionsFor(next.schedule);
  if (dryRun) return { ran: false, dryRun: true, wouldRun: true, reason: "due", slot: slotOf(next), options, schedule: { id: next.schedule.id, name: next.schedule.name }, due: dueInfo };

  const waiting = due.slice(1).map((item) => item.schedule.name);
  const note = (text, key) => {
    if (announcedQueue.has(key)) return;
    announcedQueue.add(key);
    if (announcedQueue.size > 200) announcedQueue.delete(announcedQueue.values().next().value);
    d.log(`[backup-schedule] ${text}`);
  };
  const manager = d.getTaskManager();
  const task = manager.taskList.Backup;
  if (manager.isTaskRunning(task.name)) {
    due.forEach((item) => note(`"${item.schedule.name}" is due (${item.slot.toISOString()}) but a backup is already running; it starts when that one has finished`, `busy:${item.schedule.id}:${item.slot.toISOString()}`));
    return { ran: false, reason: "busy", slot: slotOf(next), waiting: dueInfo.map((item) => item.name) };
  }
  if (at.getTime() >= guard.at && at.getTime() - guard.at < START_GAP_MS) return { ran: false, reason: "guard", slot: slotOf(next), waiting: dueInfo.map((item) => item.name) };
  // The slot is recorded before the run starts, so a crash or restart never repeats it.
  await update(d, (state) => ({ patch: { [lists.STATES_KEY]: { ...state.states, [next.schedule.id]: { ...(state.states[next.schedule.id] || {}), lastSlot: next.slot.toISOString() } } } }));
  const added = manager.addTask({
    task,
    onComplete: () => d.onTaskEvent({ type: "Success", message: `Scheduled Backup Completed (${next.schedule.name})` }),
    onError: () => d.onTaskEvent({ type: "Error", message: `Error: Scheduled Backup failed (${next.schedule.name})` }),
  });
  if (!added) return { ran: false, reason: "busy", slot: slotOf(next), waiting: dueInfo.map((item) => item.name) };
  guard.at = at.getTime();
  manager.startTask(task, triggertype.Automatic, options);
  waiting.forEach((name) => note(`"${name}" is also due; it waits for "${next.schedule.name}" to finish`, `queued:${name}:${slotOf(next)}`));
  return { ran: true, reason: "started", slot: slotOf(next), options, schedule: { id: next.schedule.id, name: next.schedule.name }, waiting };
}

module.exports = {
  SCHEDULE_KEY,
  STATE_KEY,
  environmentFlags,
  hasSchedule,
  legacyBackupAllowed,
  overview,
  createSchedule,
  updateSchedule,
  deleteSchedule,
  saveSchedule,
  saveNotifications,
  originContext,
  onBackupFinished,
  sendTestNotification,
  maybeRunScheduledBackup,
};
