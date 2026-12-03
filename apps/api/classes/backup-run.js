// Runs the backup schedule and reports how backups went. The schedule and the last run live in app settings
// (BackupSchedule, BackupScheduleState). Notifications go through the webhooks the app already has, as task events.
// Nothing here talks to the database, workers or webhooks directly: they come in through `deps`, so the logic is testable
// and the environment switches (JG_DISABLE_SERVER_AUTOMATION, JG_DISABLE_NOTIFICATIONS) are checked in one place.

const { normalizeSchedule, evaluateDue, describeNextRuns, buildBackupNotification, offboxState } = require("./backup-schedule");

const triggertype = require("../logging/triggertype");

const SCHEDULE_KEY = "BackupSchedule";
const STATE_KEY = "BackupScheduleState";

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
    getTaskManager: () => {
      const TaskManager = require("./task-manager");
      return new TaskManager().getInstance();
    },
    getWebhookManager: () => {
      const WebhookManager = require("./webhook-manager");
      return new WebhookManager();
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
  return { ...defaultDeps(), ...deps };
}

async function loadSchedule(deps) {
  const settings = (await deps.getSettings()) || {};
  const stored = settings[SCHEDULE_KEY];
  const { schedule } = normalizeSchedule(stored || {}, { now: deps.now(), previous: stored || null });
  // Reading never moves the moment the schedule was set up.
  if (stored?.enabled && stored.enabledAt) schedule.enabledAt = stored.enabledAt;
  return { configured: Boolean(stored), schedule, state: settings[STATE_KEY] || {} };
}

// True when the schedule has been set up at least once. Until then the old fixed-interval backup task keeps running.
async function hasSchedule(deps) {
  const { configured } = await loadSchedule(withDefaults(deps));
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

async function overview(deps) {
  const d = withDefaults(deps);
  const { configured, schedule, state } = await loadSchedule(d);
  const flags = environmentFlags(d.env);
  return {
    schedule,
    configured,
    nextRuns: schedule.enabled ? describeNextRuns(schedule, d.now(), 3).map((date) => date.toISOString()) : [],
    lastRun: state.lastRun || null,
    lastSlot: state.lastSlot || null,
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || process.env.TZ || "UTC",
    serverTime: d.now().toISOString(),
    flags,
    legacy: !configured && !flags.automationDisabled,
    channels: await countChannels(d),
  };
}

async function saveSchedule(input, deps) {
  const d = withDefaults(deps);
  const settings = (await d.getSettings()) || {};
  const { schedule, errors } = normalizeSchedule(input, { now: d.now(), previous: settings[SCHEDULE_KEY] || null });
  if (errors.length) return { ok: false, errors };
  await d.mergeSettings({ [SCHEDULE_KEY]: schedule });
  return { ok: true, schedule };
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

// Called when any backup run ends (scheduled, manual or the old task). Records the last run and sends the notification if one is wanted.
async function onBackupFinished(summary = {}, deps) {
  const d = withDefaults(deps);
  const { configured, schedule, state } = await loadSchedule(d);
  const built = buildBackupNotification(summary);
  let notified = { status: "off" };
  if (configured) {
    try {
      notified = await sendNotification(built, { wanted: summary.ok === false ? schedule.notifyOnFailure : schedule.notifyOnSuccess, deps: d });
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
    files: (summary.files || []).map((file) => file.name),
    sizeBytes: built.payload.sizeBytes,
    durationMs: built.payload.durationMs,
    offbox: (summary.files || []).length ? offboxState(summary.files) : "off",
    error: built.payload.error,
    notified: notified.status,
  };
  await d.mergeSettings({ [STATE_KEY]: { ...state, lastRun } });
  return { lastRun, notified };
}

// A notification with sample content, so the channels can be checked without waiting for a backup.
async function sendTestNotification({ kind = "success" } = {}, deps) {
  const d = withDefaults(deps);
  const { schedule } = await loadSchedule(d);
  const ok = kind !== "failure";
  const built = buildBackupNotification(
    {
      ok,
      type: schedule.type,
      trigger: "Test",
      durationMs: 8400,
      files: ok ? [{ name: "example-backup", size: 20 * 1024 * 1024, offbox: { ok: true } }] : [],
      error: ok ? null : "Example error: the database server could not be reached",
    },
    { test: true }
  );
  const result = await sendNotification(built, { wanted: true, deps: d });
  return { status: result.status, event: built.event, preview: built.payload };
}

// Checks whether a scheduled run is due and starts it. With dryRun nothing is started or saved.
async function maybeRunScheduledBackup({ now, dryRun = false } = {}, deps) {
  const d = withDefaults(deps);
  const at = now || d.now();
  const flags = environmentFlags(d.env);
  const { schedule, state } = await loadSchedule(d);
  const due = evaluateDue({ schedule, now: at, lastSlot: state.lastSlot || null });
  if (flags.automationDisabled) return { ran: false, reason: "automation-disabled", wouldRun: due.due, slot: due.slot ? due.slot.toISOString() : null };
  if (!due.due) return { ran: false, reason: due.reason, slot: due.slot ? due.slot.toISOString() : null };
  const options = { type: schedule.type, offbox: schedule.offbox, locations: schedule.destinations ?? null, trigger: "Scheduled" };
  if (dryRun) return { ran: false, dryRun: true, wouldRun: true, reason: "due", slot: due.slot.toISOString(), options };

  const manager = d.getTaskManager();
  const task = manager.taskList.Backup;
  if (manager.isTaskRunning(task.name)) return { ran: false, reason: "busy", slot: due.slot.toISOString() };
  // The slot is recorded before the run starts, so a crash or restart never repeats it.
  await d.mergeSettings({ [STATE_KEY]: { ...state, lastSlot: due.slot.toISOString() } });
  const added = manager.addTask({
    task,
    onComplete: () => d.onTaskEvent({ type: "Success", message: "Scheduled Backup Completed" }),
    onError: () => d.onTaskEvent({ type: "Error", message: "Error: Scheduled Backup failed" }),
  });
  if (!added) return { ran: false, reason: "busy", slot: due.slot.toISOString() };
  manager.startTask(task, triggertype.Automatic, options);
  return { ran: true, reason: "started", slot: due.slot.toISOString(), options };
}

module.exports = {
  SCHEDULE_KEY,
  STATE_KEY,
  environmentFlags,
  hasSchedule,
  legacyBackupAllowed,
  overview,
  saveSchedule,
  onBackupFinished,
  sendTestNotification,
  maybeRunScheduledBackup,
};
