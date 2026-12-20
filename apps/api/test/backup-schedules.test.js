const test = require("node:test");
const assert = require("node:assert/strict");
const run = require("../classes/backup-run");
const lists = require("../classes/backup-schedule-list");
const { selectFilesToPrune } = require("../utils/backup-files");

const at = (d, h, m = 0, s = 0) => new Date(2026, 11, d, h, m, s);

function harness({ settings = {}, running = false, nowAt = at(2, 3, 0, 20), env = {} } = {}) {
  const calls = { merges: [], started: [], triggered: [], logs: [] };
  const store = { ...settings };
  const state = { running, now: nowAt };
  const deps = {
    env,
    now: () => state.now,
    getSettings: async () => structuredClone(store),
    mergeSettings: async (patch) => {
      calls.merges.push(patch);
      Object.assign(store, structuredClone(patch));
    },
    getTaskManager: () => ({
      taskList: { Backup: { name: "Backup" } },
      isTaskRunning: () => state.running,
      addTask: () => true,
      startTask: (task, trigger, options) => calls.started.push({ trigger, options }),
    }),
    getWebhookManager: () => ({
      getMatchingWebhooks: async () => [{}],
      triggerEventWebhooks: async (event, payload) => {
        calls.triggered.push({ event, payload });
        return true;
      },
    }),
    onTaskEvent: () => {},
    log: (line) => calls.logs.push(line),
    listBackupNames: () => ["a.zip", "b.zip", "c.json.gz"],
    guard: { at: 0 },
  };
  return { deps, calls, store, state };
}

const legacy = { enabled: true, frequency: "daily", time: "03:30", type: "full", offbox: true, notifyOnSuccess: true, notifyOnFailure: true, enabledAt: "2026-12-01T20:15:29.407Z" };
const nightly = { id: "night", name: "Nightly full", enabled: true, frequency: "daily", time: "03:00", weekday: 0, cron: "0 3 * * *", type: "full", offbox: true, destinations: ["nas"], retention: { keepLast: 7, keepDays: 0 }, enabledAt: at(1, 12).toISOString() };
const early = { ...nightly, id: "early", name: "Early JSON", time: "02:30", cron: "30 2 * * *", type: "json", destinations: ["ftp"], retention: { keepLast: 4, keepDays: 0 } };

test("the old single schedule becomes the first entry without writing on read", async () => {
  const { deps, calls } = harness({
    settings: { BackupSchedule: legacy, BackupScheduleState: { lastSlot: "2026-12-01T03:30:00.000Z", lastRun: { ok: true, type: "full", trigger: "Scheduled" } } },
  });
  const view = await run.overview(deps);
  assert.equal(calls.merges.length, 0, "reading does not write");
  assert.equal(view.schedules.length, 1);
  const [first] = view.schedules;
  assert.deepEqual({ id: first.id, enabled: first.enabled, time: first.time, type: first.type, enabledAt: first.enabledAt }, { id: "migrated", enabled: true, time: "03:30", type: "full", enabledAt: legacy.enabledAt });
  assert.equal(first.lastSlot, "2026-12-01T03:30:00.000Z");
  assert.equal(first.lastRun.type, "full");
  assert.deepEqual(view.notifications, { notifyOnSuccess: true, notifyOnFailure: true });
  assert.equal(view.schedule.id, "migrated", "the older single-schedule field still answers");
  assert.equal(view.configured, true);
  assert.ok(first.nextRun);
});

test("an old manual last run is not claimed by the migrated schedule", async () => {
  const { deps } = harness({ settings: { BackupSchedule: legacy, BackupScheduleState: { lastRun: { ok: true, type: "database", trigger: "Manual" } } } });
  const view = await run.overview(deps);
  assert.equal(view.schedules[0].lastRun, null);
  assert.equal(view.lastRun.trigger, "Manual", "the overall latest run is still known");
});

test("the first write stores the list, moves the old key away and keeps the state", async () => {
  const { deps, store } = harness({ settings: { BackupSchedule: legacy, BackupScheduleState: { lastSlot: "2026-12-01T03:30:00.000Z" } } });
  await run.updateSchedule("migrated", { name: "Evening", time: "20:00" }, deps);
  assert.equal(store.BackupSchedule, null);
  assert.equal(store.BackupSchedules.length, 1);
  assert.equal(store.BackupSchedules[0].name, "Evening");
  assert.equal(store.BackupSchedules[0].type, "full", "fields not sent keep their value");
  assert.equal(store.BackupSchedulesState.migrated.lastSlot, "2026-12-01T03:30:00.000Z");
  assert.equal(store.BackupNotifications.notifyOnSuccess, true);
  const again = await run.overview(deps);
  assert.equal(again.schedules.length, 1, "no second copy after the move");
});

test("schedules are added, checked, changed and deleted", async () => {
  const { deps, store } = harness();
  const bad = await run.createSchedule({ name: "x", frequency: "custom", cron: "not cron", type: "zip" }, deps);
  assert.equal(bad.ok, false);
  assert.ok(bad.errors.includes("cron") && bad.errors.includes("type"));
  assert.equal(store.BackupSchedules, undefined);

  const a = await run.createSchedule({ name: "  Daily NAS  ", enabled: true, frequency: "daily", time: "03:30", type: "full", destinations: ["nas"], retention: { keepLast: 7 } }, deps);
  assert.equal(a.ok, true);
  assert.equal(a.schedule.name, "Daily NAS");
  assert.deepEqual(a.schedule.retention, { keepLast: 7, keepDays: 0 });
  const b = await run.createSchedule({ enabled: true, frequency: "weekly", weekday: 0, time: "04:00", type: "json", destinations: ["ftp"] }, deps);
  assert.equal(b.schedule.name, "Weekly JSON", "a blank name is filled in");
  assert.notEqual(a.schedule.id, b.schedule.id);
  assert.equal(store.BackupSchedules.length, 2);

  const toggled = await run.updateSchedule(a.schedule.id, { enabled: false }, deps);
  assert.equal(toggled.schedule.enabled, false);
  assert.equal(toggled.schedule.time, "03:30");
  assert.deepEqual(toggled.schedule.destinations, ["nas"]);
  assert.equal((await run.updateSchedule("missing", { enabled: true }, deps)).notFound, true);

  const removed = await run.deleteSchedule(a.schedule.id, deps);
  assert.equal(removed.ok, true);
  assert.deepEqual(store.BackupSchedules.map((item) => item.id), [b.schedule.id]);
  assert.equal((await run.deleteSchedule(a.schedule.id, deps)).notFound, true);
  assert.equal(await run.hasSchedule(deps), true, "deleting every schedule does not bring the old interval backup back");
  await run.deleteSchedule(b.schedule.id, deps);
  assert.equal(await run.hasSchedule(deps), true);
});

test("the number of schedules is limited", async () => {
  const many = Array.from({ length: lists.MAX_SCHEDULES }, (_, i) => ({ ...nightly, id: `s${i}` }));
  const { deps } = harness({ settings: { BackupSchedules: many } });
  const result = await run.createSchedule({ name: "one more" }, deps);
  assert.deepEqual({ ok: result.ok, errors: result.errors }, { ok: false, errors: ["limit"] });
});

test("the overview lists every schedule and merges the next runs", async () => {
  const { deps } = harness({ settings: { BackupSchedules: [nightly, { ...early, enabled: false }, { ...early, id: "late", name: "Late", time: "23:00", cron: "0 23 * * *" }] }, nowAt: at(2, 12, 0) });
  const view = await run.overview(deps);
  assert.equal(view.schedules.length, 3);
  assert.equal(view.schedules[1].nextRun, null, "a switched-off schedule has no next run");
  assert.deepEqual(view.upcoming.map((item) => item.name).slice(0, 3), ["Late", "Nightly full", "Late"]);
  assert.equal(view.nextRuns[0], view.upcoming[0].at);
  assert.equal(view.schedules[0].stored, 0);
});

test("with two schedules due, the oldest slot starts first and the other waits for the next check", async () => {
  const { deps, calls, store, state } = harness({ settings: { BackupSchedules: [nightly, early] } });
  const dry = await run.maybeRunScheduledBackup({ dryRun: true }, deps);
  assert.deepEqual(dry.due.map((item) => item.id), ["early", "night"]);
  assert.equal(calls.merges.length, 0);

  const first = await run.maybeRunScheduledBackup({}, deps);
  assert.equal(first.ran, true);
  assert.deepEqual(calls.started.map((item) => item.options.scheduleId), ["early"]);
  assert.deepEqual(calls.started[0].options, { type: "json", offbox: true, locations: ["ftp"], trigger: "Scheduled", scheduleId: "early", scheduleName: "Early JSON" });
  assert.ok(store.BackupSchedulesState.early.lastSlot);
  assert.equal(store.BackupSchedulesState.night, undefined, "the waiting slot is not used up");
  assert.match(calls.logs.join("\n"), /"Nightly full" is also due; it waits for "Early JSON"/);

  // the first run is still going: nothing else starts, and the wait is logged once per slot
  state.running = true;
  state.now = at(2, 3, 1, 30);
  const busy = await run.maybeRunScheduledBackup({}, deps);
  await run.maybeRunScheduledBackup({}, deps);
  assert.deepEqual({ ran: busy.ran, reason: busy.reason }, { ran: false, reason: "busy" });
  assert.equal(calls.started.length, 1);
  assert.equal(calls.logs.filter((line) => /already running/.test(line) && /Nightly full/.test(line)).length, 1);

  // it finished: the waiting schedule goes next
  state.running = false;
  state.now = at(2, 3, 2, 30);
  const second = await run.maybeRunScheduledBackup({}, deps);
  assert.equal(second.ran, true);
  assert.deepEqual(calls.started.map((item) => item.options.scheduleId), ["early", "night"]);
  const third = await run.maybeRunScheduledBackup({}, deps);
  assert.equal(third.ran, false);
  assert.equal(calls.started.length, 2, "each slot runs once");
});

test("two scheduled backups never start within 15 seconds of each other", async () => {
  const { deps, calls, state } = harness({ settings: { BackupSchedules: [nightly, early] } });
  assert.equal((await run.maybeRunScheduledBackup({}, deps)).ran, true);
  state.now = new Date(state.now.getTime() + 5000);
  const quick = await run.maybeRunScheduledBackup({}, deps);
  assert.deepEqual({ ran: quick.ran, reason: quick.reason }, { ran: false, reason: "guard" });
  state.now = new Date(state.now.getTime() + 11000);
  assert.equal((await run.maybeRunScheduledBackup({}, deps)).ran, true);
  assert.equal(calls.started.length, 2);
});

test("a disabled schedule never starts and a deleted one leaves nothing behind", async () => {
  const { deps, calls } = harness({ settings: { BackupSchedules: [{ ...nightly, enabled: false }] } });
  assert.equal((await run.maybeRunScheduledBackup({}, deps)).reason, "disabled");
  assert.equal(calls.started.length, 0);
  const none = harness({ settings: { BackupSchedules: [] } });
  assert.equal((await run.maybeRunScheduledBackup({}, none.deps)).reason, "no-schedule");
});

test("a run ending is recorded on its schedule and the message names it", async () => {
  const { deps, calls, store } = harness({ settings: { BackupSchedules: [nightly], BackupNotifications: { notifyOnSuccess: true, notifyOnFailure: true } } });
  const done = await run.onBackupFinished({ ok: true, type: "full", trigger: "Scheduled", scheduleId: "night", scheduleName: "Nightly full", durationMs: 4000, files: [{ name: "b.zip", size: 1048576, offbox: { ok: true } }] }, deps);
  assert.equal(done.notified.status, "sent");
  assert.match(calls.triggered[0].payload.message, /Backup completed \(Scheduled "Nightly full", Full backup \(zip\)\)/);
  assert.equal(calls.triggered[0].payload.scheduleName, "Nightly full");
  assert.equal(store.BackupSchedulesState.night.lastRun.ok, true);
  assert.equal(store.BackupScheduleState.lastRun.scheduleId, "night");

  await run.onBackupFinished({ ok: false, type: "json", trigger: "Manual", error: "disk full", files: [] }, deps);
  assert.equal(store.BackupSchedulesState.night.lastRun.type, "full", "a manual run is not recorded on a schedule");
  assert.match(calls.triggered[1].payload.message, /^Backup failed \(Manual, /);

  const off = await run.saveNotifications({ notifyOnSuccess: false }, deps);
  assert.deepEqual(off.notifications, { notifyOnSuccess: false, notifyOnFailure: true });
});

test("backups remember which schedule made them", () => {
  let origins = lists.recordOrigin({}, "a.zip", { scheduleId: "night", scheduleName: "Nightly full", trigger: "Scheduled" }, "2026-12-02T03:00:00Z");
  origins = lists.recordOrigin(origins, "b.json.gz", { trigger: "Manual" }, "2026-12-02T04:00:00Z");
  origins = lists.recordOrigin(origins, "gone.zip", { scheduleId: "night" }, "2026-12-01T04:00:00Z");
  assert.deepEqual(Object.keys(lists.tidyOrigins(origins, ["a.zip", "b.json.gz", "old.zip"])).sort(), ["a.zip", "b.json.gz"]);
  assert.deepEqual(lists.originView(origins, "a.zip", [nightly]), { kind: "schedule", scheduleId: "night", name: "Nightly full", removed: false });
  assert.deepEqual(lists.originView(origins, "a.zip", [{ ...nightly, name: "Renamed" }]).name, "Renamed");
  assert.deepEqual(lists.originView(origins, "a.zip", []), { kind: "schedule", scheduleId: "night", name: "Nightly full", removed: true });
  assert.equal(lists.originView(origins, "b.json.gz", []).kind, "manual");
  assert.equal(lists.originView(origins, "unknown.zip", []), null);
  assert.deepEqual(lists.countStored(["a.zip", "b.json.gz", "x"], origins), { night: 1 });
  assert.deepEqual(
    lists.newestStored(["a.zip", "c.zip", "b.json.gz", "x"], {
      "a.zip": { scheduleId: "night", at: "2026-12-01T03:30:00.000Z" },
      "c.zip": { scheduleId: "night", at: "2026-12-02T03:30:00.000Z" },
      "gone.zip": { scheduleId: "night", at: "2026-12-09T03:30:00.000Z" },
      "b.json.gz": { scheduleId: null, at: "2026-12-03T03:30:00.000Z" },
    }),
    { night: { at: "2026-12-02T03:30:00.000Z", filename: "c.zip" } },
  );
  const many = {};
  for (let i = 0; i < 450; i++) many[`f${i}`] = { at: new Date(2026, 0, 1, 0, i).toISOString() };
  assert.equal(Object.keys(lists.tidyOrigins(many, Object.keys(many))).length, lists.ORIGIN_RECORD_LIMIT);
});

const file = (name, type, day) => ({ name, type, datecreated: new Date(Date.UTC(2026, 11, day, 3)).toISOString() });

test("retention counts per schedule: each schedule keeps its own newest N", () => {
  const files = [
    ...[1, 2, 3, 4, 5, 6].map((d) => file(`night-${d}.zip`, "full", d)),
    ...[1, 2, 3].map((d) => file(`week-${d}.json.gz`, "json", d)),
    file("hand.zip", "full", 1),
  ];
  const origins = {};
  files.forEach((item) => {
    if (item.name.startsWith("night")) origins[item.name] = { scheduleId: "night" };
    if (item.name.startsWith("week")) origins[item.name] = { scheduleId: "week" };
    if (item.name === "hand.zip") origins[item.name] = { scheduleId: null };
  });
  const schedules = [
    { ...nightly, retention: { keepLast: 3, keepDays: 0 } },
    { ...nightly, id: "week", retention: { keepLast: 2, keepDays: 0 } },
  ];
  const doomed = lists.selectScheduleVictims(files, origins, schedules, Date.UTC(2026, 11, 10)).map((item) => item.name).sort();
  assert.deepEqual(doomed, ["night-1.zip", "night-2.zip", "night-3.zip", "week-1.json.gz"]);

  // the default per-type rule leaves governed files alone and still applies to the rest
  const governed = lists.governedNames(files, origins, schedules);
  assert.equal(governed.size, 9, "every schedule backup follows its schedule");
  assert.equal(governed.has("hand.zip"), false);
  const global = selectFilesToPrune(files, { full: { keepLast: 1 }, json: { keepLast: 1 } }, Date.UTC(2026, 11, 10), governed).map((item) => item.name);
  assert.deepEqual(global, [], "hand.zip is the only ungoverned full backup, and the newest of a type is always kept");
});

test("schedule retention by age keeps the newest backup and ignores a schedule without a rule", () => {
  const files = [file("n-1.zip", "full", 1), file("n-2.zip", "full", 2), file("n-9.zip", "full", 9), file("o-1.zip", "full", 1), file("o-2.zip", "full", 2)];
  const origins = { "n-1.zip": { scheduleId: "n" }, "n-2.zip": { scheduleId: "n" }, "n-9.zip": { scheduleId: "n" }, "o-1.zip": { scheduleId: "o" }, "o-2.zip": { scheduleId: "o" } };
  const schedules = [
    { id: "n", retention: { keepLast: 0, keepDays: 5 } },
    { id: "o", retention: { keepLast: 0, keepDays: 0 } },
  ];
  assert.deepEqual(lists.selectScheduleVictims(files, origins, schedules, Date.UTC(2026, 11, 12)).map((item) => item.name).sort(), ["n-1.zip", "n-2.zip"]);
  assert.equal(lists.governedNames(files, origins, schedules).has("o-1.zip"), false, "no rule: the default per-type rules apply");
  const lone = [file("n-1.zip", "full", 1)];
  assert.deepEqual(lists.selectScheduleVictims(lone, { "n-1.zip": { scheduleId: "n" } }, schedules, Date.UTC(2026, 11, 30)), [], "the newest is never deleted");
  assert.deepEqual(lists.selectScheduleVictims(files, origins, [], Date.UTC(2026, 11, 12)), [], "files of a removed schedule fall back to the default rules");
});

test("pruning deletes by the schedule rule on disk and leaves manual backups to the default rules", () => {
  const fs = require("fs");
  const os = require("os");
  const path = require("path");
  const backup = require("../classes/backup");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "jg-prune-"));
  const stamp = (name, day) => {
    // the list orders by creation time, so the files are made one after another
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25);
    fs.writeFileSync(path.join(dir, name), String(day));
  };
  ["backup_2026-12-01.json.gz", "backup_2026-12-02.json.gz", "backup_2026-12-03.json.gz"].forEach((name, i) => stamp(name, i + 1));
  const origins = { "backup_2026-12-01.json.gz": { scheduleId: "week" }, "backup_2026-12-02.json.gz": { scheduleId: "week" }, "backup_2026-12-03.json.gz": { scheduleId: "week" } };
  const refLog = { logData: [] };
  const removed = backup.pruneBackups(dir, { json: { keepLast: 30, keepDays: 0 } }, refLog, { origins, schedules: [{ id: "week", retention: { keepLast: 2, keepDays: 0 } }] });
  assert.equal(removed, 1);
  assert.deepEqual(fs.readdirSync(dir).sort(), ["backup_2026-12-02.json.gz", "backup_2026-12-03.json.gz"]);
  fs.rmSync(dir, { recursive: true, force: true });
});
