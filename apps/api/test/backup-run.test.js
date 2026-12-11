const test = require("node:test");
const assert = require("node:assert/strict");
const run = require("../classes/backup-run");

function harness({ settings = {}, env = {}, channels = { task_completed: 1, task_failed: 1 }, running = false, triggerResult = true } = {}) {
  const calls = { merges: [], started: [], added: 0, triggered: [], updates: [], logs: [] };
  const store = { ...settings };
  const taskList = { Backup: { name: "Backup" } };
  const deps = {
    env,
    now: () => new Date(2026, 11, 2, 3, 0, 20),
    getSettings: async () => store,
    mergeSettings: async (patch) => {
      calls.merges.push(patch);
      Object.assign(store, patch);
    },
    getTaskManager: () => ({
      taskList,
      isTaskRunning: () => running,
      addTask: () => {
        calls.added += 1;
        return true;
      },
      startTask: (task, trigger, options) => calls.started.push({ task: task.name, trigger, options }),
    }),
    getWebhookManager: () => ({
      getMatchingWebhooks: async (event) => new Array(channels[event] || 0).fill({}),
      triggerEventWebhooks: async (event, payload) => {
        calls.triggered.push({ event, payload });
        return triggerResult;
      },
    }),
    onTaskEvent: (message) => calls.updates.push(message),
    log: (line) => calls.logs.push(line),
    listBackupNames: () => [],
    guard: { at: 0 },
  };
  return { deps, calls, store };
}

const enabled = { enabled: true, frequency: "daily", time: "03:00", type: "full", offbox: false, notifyOnSuccess: true, notifyOnFailure: true, enabledAt: new Date(2026, 11, 1, 12).toISOString() };

test("saving checks the input and stores a clean schedule", async () => {
  const { deps, calls, store } = harness();
  const bad = await run.saveSchedule({ enabled: true, time: "25:00", type: "zip" }, deps);
  assert.deepEqual(bad, { ok: false, errors: ["time", "type"] });
  assert.equal(calls.merges.length, 0);

  const good = await run.saveSchedule({ enabled: true, frequency: "weekly", time: "04:30", weekday: 1, type: "database", notifyOnSuccess: true }, deps);
  assert.equal(good.ok, true);
  assert.equal(store.BackupSchedules[0].type, "database");
  assert.ok(store.BackupSchedules[0].enabledAt);
  assert.equal(store.BackupSchedules.length, 1, "the older single-schedule call edits the first schedule");
  assert.equal(store.BackupNotifications.notifyOnSuccess, true);
});

test("a due schedule starts one backup with its type, off-box choice and a Scheduled label", async () => {
  const { deps, calls, store } = harness({ settings: { BackupSchedule: enabled } });
  const first = await run.maybeRunScheduledBackup({}, deps);
  assert.equal(first.ran, true);
  assert.deepEqual(calls.started, [{ task: "Backup", trigger: "Automatic", options: { type: "full", offbox: false, locations: null, trigger: "Scheduled", scheduleId: "migrated", scheduleName: "Daily Full" } }]);
  assert.ok(store.BackupSchedulesState.migrated.lastSlot, "the slot is recorded before the run");
  assert.equal(store.BackupSchedule, null, "the old single schedule moved into the list");
  const second = await run.maybeRunScheduledBackup({}, deps);
  assert.deepEqual({ ran: second.ran, reason: second.reason }, { ran: false, reason: "not-yet" });
  assert.equal(calls.started.length, 1);
});

test("a dry run reports what would happen and changes nothing", async () => {
  const { deps, calls } = harness({ settings: { BackupSchedule: enabled } });
  const result = await run.maybeRunScheduledBackup({ dryRun: true }, deps);
  assert.deepEqual({ ran: result.ran, wouldRun: result.wouldRun, type: result.options.type }, { ran: false, wouldRun: true, type: "full" });
  assert.equal(calls.merges.length, 0);
  assert.equal(calls.started.length, 0);
  assert.equal(calls.added, 0);
});

test("JG_DISABLE_SERVER_AUTOMATION=1 stops scheduled backups from starting but still reports what was due", async () => {
  const { deps, calls } = harness({ settings: { BackupSchedule: enabled }, env: { JG_DISABLE_SERVER_AUTOMATION: "1" } });
  const result = await run.maybeRunScheduledBackup({}, deps);
  assert.deepEqual({ ran: result.ran, reason: result.reason, wouldRun: result.wouldRun }, { ran: false, reason: "automation-disabled", wouldRun: true });
  assert.equal(calls.started.length, 0);
  assert.equal(calls.added, 0);
  assert.equal(calls.merges.length, 0);
  assert.equal(await run.legacyBackupAllowed(deps), false, "the old interval backup is stopped too");
});

test("a disabled schedule or a running backup does not start anything", async () => {
  const off = harness({ settings: { BackupSchedule: { ...enabled, enabled: false } } });
  assert.equal((await run.maybeRunScheduledBackup({}, off.deps)).reason, "disabled");
  const busy = harness({ settings: { BackupSchedule: enabled }, running: true });
  assert.equal((await run.maybeRunScheduledBackup({}, busy.deps)).reason, "busy");
  assert.equal(busy.calls.started.length, 0);
  assert.equal(busy.calls.merges.length, 0, "a busy run is retried next minute, the slot is not used up");
});

test("the old interval backup stays until a schedule is set up", async () => {
  assert.equal(await run.legacyBackupAllowed(harness().deps), true);
  assert.equal(await run.legacyBackupAllowed(harness({ settings: { BackupSchedule: { ...enabled, enabled: false } } }).deps), false);
});

test("success and failure toggles are separate", async () => {
  const onlyFailure = harness({ settings: { BackupSchedule: { ...enabled, notifyOnSuccess: false } } });
  const ok = await run.onBackupFinished({ ok: true, type: "json", trigger: "Scheduled", durationMs: 2000, files: [{ name: "a.json.gz", size: 1000, offbox: { skipped: true } }] }, onlyFailure.deps);
  assert.equal(ok.notified.status, "off");
  assert.equal(onlyFailure.calls.triggered.length, 0);
  const bad = await run.onBackupFinished({ ok: false, type: "json", trigger: "Scheduled", durationMs: 100, error: "disk full", files: [] }, onlyFailure.deps);
  assert.equal(bad.notified.status, "sent");
  assert.equal(onlyFailure.calls.triggered[0].event, "task_failed");
  assert.equal(onlyFailure.calls.triggered[0].payload.error, "disk full");
  assert.equal(onlyFailure.calls.triggered[0].payload.taskKey, "Backup");
  assert.equal(onlyFailure.store.BackupScheduleState.lastRun.ok, false);
  assert.equal(onlyFailure.store.BackupScheduleState.lastRun.notified, "sent");
});

test("success notification carries type, size, duration and off-box result", async () => {
  const { deps, calls } = harness({ settings: { BackupSchedule: enabled } });
  await run.onBackupFinished({ ok: true, type: "full", trigger: "Scheduled", durationMs: 12000, files: [{ name: "b.zip", size: 20971520, offbox: { ok: true } }] }, deps);
  const { event, payload } = calls.triggered[0];
  assert.equal(event, "task_completed");
  assert.deepEqual({ type: payload.backupType, size: payload.sizeText, duration: payload.durationText, offbox: payload.offbox }, { type: "full", size: "20.00 MB", duration: "12 s", offbox: "copied" });
  assert.match(payload.message, /Full backup \(zip\)/);
});

test("JG_DISABLE_NOTIFICATIONS=1 never reaches the webhooks", async () => {
  const { deps, calls, store } = harness({ settings: { BackupSchedule: enabled }, env: { JG_DISABLE_NOTIFICATIONS: "1" } });
  const result = await run.onBackupFinished({ ok: false, type: "json", error: "x", files: [] }, deps);
  assert.equal(result.notified.status, "disabled");
  assert.equal(calls.triggered.length, 0);
  assert.equal(store.BackupScheduleState.lastRun.notified, "disabled");
  const test = await run.sendTestNotification({ kind: "failure" }, deps);
  assert.equal(test.status, "disabled");
  assert.equal(test.event, "task_failed");
  assert.equal(test.preview.test, true);
  assert.match(test.preview.message, /^Test notification\./);
  assert.equal(calls.triggered.length, 0);
});

test("no channel and failed delivery are told apart", async () => {
  const none = harness({ settings: { BackupSchedule: enabled }, channels: {} });
  assert.equal((await run.onBackupFinished({ ok: true, type: "json", files: [] }, none.deps)).notified.status, "no-channel");
  assert.equal(none.calls.triggered.length, 0);
  const broken = harness({ settings: { BackupSchedule: enabled }, triggerResult: false });
  assert.equal((await run.onBackupFinished({ ok: true, type: "json", files: [] }, broken.deps)).notified.status, "failed");
});

test("without a schedule only the last run is recorded", async () => {
  const { deps, calls, store } = harness();
  const result = await run.onBackupFinished({ ok: true, type: "json", trigger: "Manual", files: [] }, deps);
  assert.equal(result.notified.status, "not-configured");
  assert.equal(calls.triggered.length, 0);
  assert.equal(store.BackupScheduleState.lastRun.trigger, "Manual");
});

test("the overview says what is switched off in this environment", async () => {
  const { deps } = harness({ settings: { BackupSchedule: enabled }, env: { JG_DISABLE_SERVER_AUTOMATION: "1", JG_DISABLE_NOTIFICATIONS: "1" }, channels: { task_completed: 2, task_failed: 1 } });
  const view = await run.overview(deps);
  assert.deepEqual(view.flags, { automationDisabled: true, notificationsDisabled: true });
  assert.deepEqual(view.channels, { success: 2, failure: 1 });
  assert.equal(view.nextRuns.length, 3);
  assert.equal(view.legacy, false);
});

test("webhooks show the backup message for task events", () => {
  const WebhookManager = require("../classes/webhook-manager");
  const text = WebhookManager.prototype.getDefaultMessage.call({}, { event: "task_completed", message: "Backup completed (Scheduled, Portable JSON) · 18 MB" });
  assert.equal(text, "Backup completed (Scheduled, Portable JSON) · 18 MB");
  assert.equal(WebhookManager.prototype.getDefaultMessage.call({}, { event: "task_failed", error: "boom" }), "Failed · boom");
});
