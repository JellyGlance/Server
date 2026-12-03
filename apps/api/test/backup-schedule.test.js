const test = require("node:test");
const assert = require("node:assert/strict");
const { parseCron, nextRun, previousRun, normalizeSchedule, cronFor, describeNextRuns, evaluateDue, buildBackupNotification, formatBytes, formatDuration } = require("../classes/backup-schedule");

// Local-time dates, so the tests hold in any server time zone.
const at = (y, mo, d, h = 0, mi = 0) => new Date(y, mo - 1, d, h, mi, 0, 0);
const stamp = (date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")} ${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;

test("parses and rejects cron expressions", () => {
  assert.equal(parseCron("0 3 * * *").valid, true);
  assert.equal(parseCron("*/15 0-6 1,15 jan-mar mon-fri").valid, true);
  assert.equal(parseCron("0 3 * * 7").valid, true);
  for (const bad of ["", "0 3 * *", "60 3 * * *", "0 24 * * *", "0 3 32 * *", "0 3 * 13 *", "0 3 * * 8", "*/0 * * * *", "5-1 * * * *", "a b c d e", "0 3 * * * *", "0,, 3 * * *"]) {
    assert.equal(parseCron(bad).valid, false, bad);
  }
  assert.equal(parseCron("0 3 * 13 *").error, "month");
});

test("next run for daily and weekly schedules", () => {
  assert.equal(stamp(nextRun("30 2 * * *", at(2026, 12, 2, 19, 45))), "2026-12-03 02:30");
  assert.equal(stamp(nextRun("30 2 * * *", at(2026, 12, 2, 1, 0))), "2026-12-02 02:30");
  // exactly on the slot: the next one is tomorrow
  assert.equal(stamp(nextRun("30 2 * * *", at(2026, 12, 2, 2, 30))), "2026-12-03 02:30");
  // 2026-12-02 is a Wednesday; Sunday 03:00 is 2026-12-06
  assert.equal(stamp(nextRun("0 3 * * 0", at(2026, 12, 2, 19, 45))), "2026-12-06 03:00");
  assert.equal(stamp(nextRun("0 3 * * 7", at(2026, 12, 2, 19, 45))), "2026-12-06 03:00");
});

test("next run for steps, month ends and leap days", () => {
  assert.equal(stamp(nextRun("*/20 * * * *", at(2026, 12, 2, 19, 45))), "2026-12-02 20:00");
  assert.equal(stamp(nextRun("0 0 31 * *", at(2026, 12, 2))), "2026-12-31 00:00");
  assert.equal(stamp(nextRun("0 0 31 * *", at(2027, 2, 1))), "2027-03-31 00:00");
  assert.equal(stamp(nextRun("0 0 29 2 *", at(2026, 12, 2))), "2028-02-29 00:00");
  assert.equal(nextRun("0 0 31 2 *", at(2026, 1, 1)), null);
});

test("day-of-month and weekday are an OR when both are set", () => {
  // the 1st, or any Monday; 2026-12-02 is a Wednesday, the next Monday is the 7th
  assert.equal(stamp(nextRun("0 6 1 * 1", at(2026, 12, 2, 12))), "2026-12-07 06:00");
  assert.equal(stamp(nextRun("0 6 1 * 1", at(2026, 12, 31, 12))), "2027-01-01 06:00");
});

test("previous run mirrors next run", () => {
  assert.equal(stamp(previousRun("30 2 * * *", at(2026, 12, 2, 19, 45))), "2026-12-02 02:30");
  assert.equal(stamp(previousRun("30 2 * * *", at(2026, 12, 2, 1, 0))), "2026-12-01 02:30");
  assert.equal(stamp(previousRun("30 2 * * *", at(2026, 12, 2, 2, 30))), "2026-12-02 02:30");
  assert.equal(stamp(previousRun("0 3 * * 0", at(2026, 12, 2, 19, 45))), "2026-11-29 03:00");
});

test("schedules normalise and report bad fields", () => {
  const now = at(2026, 12, 2, 12);
  const clean = normalizeSchedule({ enabled: true, frequency: "weekly", time: "04:30", weekday: 5, type: "database", offbox: false, notifyOnSuccess: true }, { now });
  assert.deepEqual(clean.errors, []);
  assert.equal(cronFor(clean.schedule), "30 4 * * 5");
  assert.equal(clean.schedule.type, "database");
  assert.equal(clean.schedule.offbox, false);
  assert.equal(clean.schedule.notifyOnSuccess, true);
  assert.equal(clean.schedule.notifyOnFailure, true);
  assert.equal(clean.schedule.enabledAt, now.toISOString());

  const bad = normalizeSchedule({ enabled: true, frequency: "hourly", time: "25:00", weekday: 9, cron: "nope", type: "all" });
  assert.deepEqual(bad.errors.sort(), ["cron", "frequency", "time", "type", "weekday"]);

  assert.equal(cronFor(normalizeSchedule({ frequency: "custom", cron: "*/30 * * * *" }).schedule), "*/30 * * * *");
  assert.equal(cronFor(normalizeSchedule({}).schedule), "0 3 * * *");
});

test("enabling starts the clock; saving unchanged timing keeps it", () => {
  const first = normalizeSchedule({ enabled: true, time: "03:00" }, { now: at(2026, 12, 1, 9) }).schedule;
  const same = normalizeSchedule({ enabled: true, time: "03:00", type: "full" }, { now: at(2026, 12, 2, 9), previous: first }).schedule;
  assert.equal(same.enabledAt, first.enabledAt);
  const moved = normalizeSchedule({ enabled: true, time: "05:00" }, { now: at(2026, 12, 2, 9), previous: first }).schedule;
  assert.equal(moved.enabledAt, at(2026, 12, 2, 9).toISOString());
  assert.equal(normalizeSchedule({ enabled: false }, { previous: first }).schedule.enabledAt, null);
});

test("upcoming runs are listed in order", () => {
  const schedule = normalizeSchedule({ enabled: true, frequency: "daily", time: "03:00" }).schedule;
  assert.deepEqual(describeNextRuns(schedule, at(2026, 12, 2, 19, 45)).map(stamp), ["2026-12-03 03:00", "2026-12-04 03:00", "2026-12-05 03:00"]);
});

test("a run is due only after a slot that is newer than the start and the last run", () => {
  const schedule = normalizeSchedule({ enabled: true, time: "03:00" }, { now: at(2026, 12, 2, 12) }).schedule;
  // enabled at noon on the 2nd: nothing due that evening, no catch-up for the 2nd's slot
  assert.equal(evaluateDue({ schedule, now: at(2026, 12, 2, 19) }).due, false);
  const next = evaluateDue({ schedule, now: at(2026, 12, 3, 3, 0) });
  assert.equal(next.due, true);
  assert.equal(stamp(next.slot), "2026-12-03 03:00");
  // already started that slot
  assert.equal(evaluateDue({ schedule, now: at(2026, 12, 3, 3, 5), lastSlot: next.slot.toISOString() }).due, false);
  // server was down for two days: one catch-up run, for the latest slot
  const late = evaluateDue({ schedule, now: at(2026, 12, 5, 10), lastSlot: next.slot.toISOString() });
  assert.equal(late.due, true);
  assert.equal(stamp(late.slot), "2026-12-05 03:00");
  assert.deepEqual(evaluateDue({ schedule: { ...schedule, enabled: false }, now: at(2026, 12, 3, 3) }), { due: false, reason: "disabled" });
});

test("sizes and durations read well", () => {
  assert.equal(formatBytes(345907628), "329.88 MB");
  assert.equal(formatDuration(4210), "4.2 s");
  assert.equal(formatDuration(125000), "2 min 5 s");
});

test("success notification carries type, size, duration and the off-box result", () => {
  const { event, payload } = buildBackupNotification({
    ok: true,
    type: "full",
    trigger: "Scheduled",
    durationMs: 12400,
    removed: 1,
    files: [{ type: "full", name: "a.zip", size: 3145728, offbox: { ok: true } }],
  });
  assert.equal(event, "task_completed");
  assert.equal(payload.taskKey, "Backup");
  assert.equal(payload.offbox, "copied");
  assert.equal(payload.sizeBytes, 3145728);
  assert.equal(payload.message, "Backup completed (Scheduled, Full backup (zip)) · 3.00 MB · 12.4 s · copied off-box");
  assert.deepEqual(payload.files, ["a.zip"]);
});

test("failure notification carries the error and a failed off-box copy", () => {
  const failed = buildBackupNotification({ ok: false, type: "database", trigger: "Scheduled", durationMs: 900, error: "pg_dump failed: disk full", files: [] });
  assert.equal(failed.event, "task_failed");
  assert.equal(failed.payload.error, "pg_dump failed: disk full");
  assert.equal(failed.payload.message, "Backup failed (Scheduled, Database dump) · pg_dump failed: disk full · 0.9 s");

  const copyFailed = buildBackupNotification({ ok: true, type: "json", trigger: "Manual", durationMs: 1000, files: [{ size: 10, offbox: { ok: false, error: "HTTP 403" } }] });
  assert.equal(copyFailed.payload.offbox, "failed");
  assert.match(copyFailed.payload.message, /off-box copy failed \(HTTP 403\)/);

  const test = buildBackupNotification({ ok: true, files: [] }, { test: true });
  assert.match(test.payload.message, /^Test notification\. /);
});

test("schedule destinations default to every enabled location and accept a list of ids", () => {
  assert.equal(normalizeSchedule({}).schedule.destinations, null);
  assert.deepEqual(normalizeSchedule({ destinations: ["a1", "a1", "b-2", "bad id!"] }).schedule.destinations, ["a1", "b-2"]);
  assert.deepEqual(normalizeSchedule({ destinations: [] }).schedule.destinations, []);
  assert.deepEqual(normalizeSchedule({ destinations: "a1" }).errors, ["destinations"]);
});
