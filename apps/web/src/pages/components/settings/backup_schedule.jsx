import { useEffect, useId, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";
import AddLineIcon from "remixicon-react/AddLineIcon";
import CheckboxCircleFillIcon from "remixicon-react/CheckboxCircleFillIcon";
import DeleteBin6LineIcon from "remixicon-react/DeleteBin6LineIcon";
import ErrorWarningFillIcon from "remixicon-react/ErrorWarningFillIcon";
import PencilLineIcon from "remixicon-react/PencilLineIcon";
import SendPlaneLineIcon from "remixicon-react/SendPlaneLineIcon";
import axios from "../../../lib/axios_instance";
import { formatDate as formatLocaleDate } from "../../../lib/format-date";
import {
  BACKUP_TYPES,
  EMPTY_NOTIFICATIONS,
  EMPTY_SCHEDULE,
  MAX_SCHEDULE_NAME,
  SCHEDULE_FREQUENCIES,
  describeCron,
  formatFileSize,
  isNotificationDirty,
  isScheduleDirty,
  notificationForm,
  notificationStatusKey,
  pickedTargets,
  scheduleBody,
  scheduleForm,
  scheduleProblems,
  targetNames,
  toggleScheduleTarget,
} from "../../../lib/backups-view";

function getHeaders() {
  return { Authorization: `Bearer ${localStorage.getItem("token")}`, "Content-Type": "application/json" };
}

function errorText(error, fallback) {
  const data = error?.response?.data;
  if (typeof data === "string" && data) return data;
  if (data?.error) return data.error;
  return fallback;
}

function formatWhen(value) {
  if (!value) return "";
  return formatLocaleDate(value, { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" });
}

function formatDuration(ms) {
  const seconds = Math.max(0, Math.round((Number(ms) || 0) / 100) / 10);
  if (seconds < 60) return `${seconds} s`;
  const minutes = Math.floor(seconds / 60);
  return `${minutes} min ${Math.round(seconds - minutes * 60)} s`;
}

const WEEKDAYS = ["SUN", "MON", "TUE", "WED", "THU", "FRI", "SAT"];
const NEW_SCHEDULE = { ...EMPTY_SCHEDULE, enabled: true };

function Switch({ checked, onChange, label, id, describedBy, disabled = false }) {
  return (
    <button type="button" role="switch" id={id} aria-checked={checked} aria-label={label} aria-describedby={describedBy} disabled={disabled} className={`bk-switch${checked ? " is-on" : ""}`} onClick={() => onChange(!checked)}>
      <i aria-hidden="true" />
    </button>
  );
}

function BackupSchedule({ locations = [], onManageLocations, retention = null, busy = false, pane = "schedule", onOverview }) {
  const { t } = useTranslation();
  const uid = useId();
  const [overview, setOverview] = useState(null);
  const [editor, setEditor] = useState(null); // { id: string | null, form, base }
  const [confirmId, setConfirmId] = useState(null);
  const [notify, setNotify] = useState(EMPTY_NOTIFICATIONS);
  const [working, setWorking] = useState("");
  const [result, setResult] = useState(null);
  const [notifyResult, setNotifyResult] = useState(null);
  const [testResult, setTestResult] = useState(null);

  const flags = overview?.flags || {};
  const schedules = overview?.schedules || [];
  const savedNotify = notificationForm(overview?.notifications);
  const notifyDirty = isNotificationDirty(notify, savedNotify);

  function apply(data) {
    setOverview(data);
    setNotify(notificationForm(data.notifications));
    onOverview?.(data);
  }

  useEffect(() => {
    let cancelled = false;
    axios
      .get("/backup/schedules", { headers: getHeaders() })
      .then((response) => {
        if (!cancelled) apply(response.data);
      })
      .catch((error) => {
        if (!cancelled) setResult({ ok: false, message: errorText(error, t("BACKUPS_PAGE.SCHEDULE.LOAD_FAILED")) });
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- load once
  }, []);

  // A schedule's one-line description: "Daily 03:30 · Full · NAS, This server".
  function whenText(schedule) {
    if (schedule.frequency === "custom") {
      const cron = describeCron(schedule.cron);
      if (cron?.kind === "minutes") return t("BACKUPS_PAGE.SCHEDULES.SUMMARY_EVERY_MINUTES", { count: cron.count });
      if (cron?.kind === "hours") return t("BACKUPS_PAGE.SCHEDULES.SUMMARY_EVERY_HOURS", { count: cron.count });
      if (cron?.kind === "daily") return t("BACKUPS_PAGE.SCHEDULES.SUMMARY_DAILY", { time: cron.time });
      if (cron?.kind === "weekly") return t("BACKUPS_PAGE.SCHEDULES.SUMMARY_WEEKLY", { day: t(`BACKUPS_PAGE.SCHEDULE.DAY_${WEEKDAYS[cron.weekday]}`), time: cron.time });
      return t("BACKUPS_PAGE.SCHEDULES.SUMMARY_CUSTOM", { cron: schedule.cron });
    }
    return schedule.frequency === "weekly"
      ? t("BACKUPS_PAGE.SCHEDULES.SUMMARY_WEEKLY", { day: t(`BACKUPS_PAGE.SCHEDULE.DAY_${WEEKDAYS[Number(schedule.weekday) || 0]}`), time: schedule.time })
      : t("BACKUPS_PAGE.SCHEDULES.SUMMARY_DAILY", { time: schedule.time });
  }

  function summary(schedule) {
    const when = whenText(schedule);
    const where = [...targetNames(locations, schedule), t("BACKUPS_PAGE.SCHEDULES.THIS_SERVER")].join(", ");
    return `${when} · ${t(`BACKUPS_PAGE.TYPES.${String(schedule.type || "json").toUpperCase()}_TITLE`)} · ${where}`;
  }

  function keepText(schedule) {
    const last = Number(schedule.retention?.keepLast) || 0;
    const days = Number(schedule.retention?.keepDays) || 0;
    if (!last && !days) return t("BACKUPS_PAGE.SCHEDULES.KEEPS_DEFAULT");
    if (last && days) return t("BACKUPS_PAGE.SCHEDULES.KEEPS_BOTH", { last, count: days });
    return last ? t("BACKUPS_PAGE.SCHEDULES.KEEPS_LAST", { count: last }) : t("BACKUPS_PAGE.SCHEDULES.KEEPS_DAYS", { count: days });
  }

  function openEditor(schedule) {
    const base = schedule ? scheduleForm(schedule) : { ...NEW_SCHEDULE };
    setEditor({ id: schedule?.id || null, form: base, base });
    setConfirmId(null);
    setResult(null);
  }

  function change(field, value) {
    setEditor((current) => (current ? { ...current, form: { ...current.form, [field]: value } } : current));
    setResult(null);
  }

  async function saveEditor(event) {
    event?.preventDefault();
    if (!editor || scheduleProblems(editor.form).length) return;
    try {
      setWorking("save");
      const body = scheduleBody(editor.form);
      const response = editor.id ? await axios.put(`/backup/schedules/${encodeURIComponent(editor.id)}`, body, { headers: getHeaders() }) : await axios.post("/backup/schedules", body, { headers: getHeaders() });
      apply(response.data);
      setResult({ ok: true, message: t(editor.id ? "BACKUPS_PAGE.SCHEDULES.SAVED" : "BACKUPS_PAGE.SCHEDULES.ADDED") });
      setEditor(null);
    } catch (error) {
      setResult({ ok: false, message: errorText(error, t("BACKUPS_PAGE.SCHEDULE.SAVE_FAILED")) });
    } finally {
      setWorking("");
    }
  }

  async function toggleEnabled(schedule, enabled) {
    try {
      setWorking(`toggle-${schedule.id}`);
      const response = await axios.put(`/backup/schedules/${encodeURIComponent(schedule.id)}`, { enabled }, { headers: getHeaders() });
      apply(response.data);
      setResult(null);
    } catch (error) {
      setResult({ ok: false, message: errorText(error, t("BACKUPS_PAGE.SCHEDULE.SAVE_FAILED")) });
    } finally {
      setWorking("");
    }
  }

  async function remove(schedule) {
    try {
      setWorking(`delete-${schedule.id}`);
      const response = await axios.delete(`/backup/schedules/${encodeURIComponent(schedule.id)}`, { headers: getHeaders() });
      apply(response.data);
      setConfirmId(null);
      if (editor?.id === schedule.id) setEditor(null);
      setResult({ ok: true, message: t("BACKUPS_PAGE.SCHEDULES.DELETED", { name: schedule.name }) });
    } catch (error) {
      setResult({ ok: false, message: errorText(error, t("BACKUPS_PAGE.SCHEDULES.DELETE_FAILED")) });
    } finally {
      setWorking("");
    }
  }

  async function saveNotifications(event) {
    event?.preventDefault();
    try {
      setWorking("notify");
      const response = await axios.post("/backup/notifications", notify, { headers: getHeaders() });
      apply(response.data);
      setNotifyResult({ ok: true, message: t("BACKUPS_PAGE.SCHEDULE.SAVED") });
    } catch (error) {
      setNotifyResult({ ok: false, message: errorText(error, t("BACKUPS_PAGE.SCHEDULE.SAVE_FAILED")) });
    } finally {
      setWorking("");
    }
  }

  async function sendTest(kind) {
    try {
      setWorking(`test-${kind}`);
      setTestResult(null);
      const response = await axios.post("/backup/schedule/test-notification", { kind }, { headers: getHeaders() });
      setTestResult({ kind, ...response.data });
    } catch (error) {
      setTestResult({ kind, status: "error", message: errorText(error, t("BACKUPS_PAGE.SCHEDULE.TEST_ERROR")) });
    } finally {
      setWorking("");
    }
  }

  const channels = overview?.channels || { success: 0, failure: 0 };
  const disabledFields = working !== "";
  const notifyUnavailable = flags.notificationsDisabled;
  const upcoming = overview?.upcoming || [];
  const limitReached = schedules.length >= (overview?.maxSchedules || 20);

  function channelNote(count) {
    return count > 0 ? t("BACKUPS_PAGE.SCHEDULE.CHANNELS", { count }) : t("BACKUPS_PAGE.SCHEDULE.CHANNELS_NONE");
  }

  const defaultRule = useMemo(() => {
    const type = editor?.form?.type;
    const rule = type ? retention?.[type] : null;
    if (!rule) return "";
    const last = Number(rule.keepLast) > 0 ? t("BACKUPS_PAGE.SCHEDULE.KEEP_LAST", { count: Number(rule.keepLast) }) : t("BACKUPS_PAGE.SCHEDULE.KEEP_ALL");
    const days = Number(rule.keepDays) > 0 ? t("BACKUPS_PAGE.SCHEDULE.KEEP_DAYS", { count: Number(rule.keepDays) }) : "";
    return [last, days].filter(Boolean).join(" · ");
  }, [editor?.form?.type, retention, t]);

  function renderEditor() {
    const { form, base, id } = editor;
    const problems = scheduleProblems(form);
    const dirty = !id || isScheduleDirty(form, base);
    const picked = pickedTargets(locations, form);
    return (
      <form className="bk-schedule bk-sched-editor" onSubmit={saveEditor} noValidate aria-labelledby={`${uid}-editor-title`}>
        <h3 id={`${uid}-editor-title`}>{id ? t("BACKUPS_PAGE.SCHEDULES.EDIT_TITLE") : t("BACKUPS_PAGE.SCHEDULES.NEW_TITLE")}</h3>
        <div className="bk-fields bk-schedule-fields">
          <div className="bk-field bk-field-span2">
            <label htmlFor={`${uid}-name`}>{t("BACKUPS_PAGE.SCHEDULES.NAME")}</label>
            <input id={`${uid}-name`} value={form.name} maxLength={MAX_SCHEDULE_NAME + 20} onChange={(event) => change("name", event.target.value)} placeholder={t("BACKUPS_PAGE.SCHEDULES.NAME_PLACEHOLDER")} autoComplete="off" aria-invalid={problems.includes("name")} />
            <small className={problems.includes("name") ? "is-error" : ""}>{t("BACKUPS_PAGE.SCHEDULES.NAME_HELP", { max: MAX_SCHEDULE_NAME })}</small>
          </div>
          <div className="bk-field bk-field-span2">
            <div className="bk-toggle-row is-compact">
              <Switch id={`${uid}-enabled`} checked={form.enabled} onChange={(value) => change("enabled", value)} label={t("BACKUPS_PAGE.SCHEDULES.ENABLED")} describedBy={`${uid}-enabled-help`} />
              <label htmlFor={`${uid}-enabled`}>
                <strong>{t("BACKUPS_PAGE.SCHEDULES.ENABLED")}</strong>
                <small id={`${uid}-enabled-help`}>{t("BACKUPS_PAGE.SCHEDULES.ENABLED_HELP")}</small>
              </label>
            </div>
          </div>
          <div className="bk-field">
            <label id={`${uid}-freq-label`}>{t("BACKUPS_PAGE.SCHEDULE.FREQUENCY")}</label>
            <div className="bk-kinds" role="radiogroup" aria-labelledby={`${uid}-freq-label`}>
              {SCHEDULE_FREQUENCIES.map((option) => (
                <button type="button" key={option} role="radio" aria-checked={form.frequency === option} className={form.frequency === option ? "is-active" : ""} onClick={() => change("frequency", option)}>
                  {t(`BACKUPS_PAGE.SCHEDULE.${option.toUpperCase()}`)}
                </button>
              ))}
            </div>
          </div>
          {form.frequency === "custom" ? (
            <div className="bk-field bk-field-span2">
              <label htmlFor={`${uid}-cron`}>{t("BACKUPS_PAGE.SCHEDULE.CRON")}</label>
              <input id={`${uid}-cron`} value={form.cron} onChange={(event) => change("cron", event.target.value)} placeholder="0 3 * * *" spellCheck={false} autoCapitalize="off" autoComplete="off" aria-invalid={problems.includes("cron")} aria-describedby={`${uid}-cron-help`} />
              <small id={`${uid}-cron-help`} className={problems.includes("cron") ? "is-error" : ""}>
                {problems.includes("cron") ? t("BACKUPS_PAGE.SCHEDULE.CRON_ERROR") : t("BACKUPS_PAGE.SCHEDULE.CRON_HELP")}
              </small>
            </div>
          ) : (
            <>
              {form.frequency === "weekly" ? (
                <div className="bk-field">
                  <label htmlFor={`${uid}-weekday`}>{t("BACKUPS_PAGE.SCHEDULE.WEEKDAY")}</label>
                  <select id={`${uid}-weekday`} value={form.weekday} onChange={(event) => change("weekday", Number(event.target.value))}>
                    {WEEKDAYS.map((day, index) => (
                      <option value={index} key={day}>
                        {t(`BACKUPS_PAGE.SCHEDULE.DAY_${day}`)}
                      </option>
                    ))}
                  </select>
                </div>
              ) : null}
              <div className="bk-field">
                <label htmlFor={`${uid}-time`}>{t("BACKUPS_PAGE.SCHEDULE.TIME")}</label>
                <input id={`${uid}-time`} type="time" value={form.time} onChange={(event) => change("time", event.target.value)} aria-invalid={problems.includes("time")} />
                <small className={problems.includes("time") ? "is-error" : ""}>{problems.includes("time") ? t("BACKUPS_PAGE.SCHEDULE.TIME_ERROR") : t("BACKUPS_PAGE.SCHEDULE.TIME_HELP", { zone: overview?.timezone || "" })}</small>
              </div>
            </>
          )}
          <div className="bk-field">
            <label htmlFor={`${uid}-type`}>{t("BACKUPS_PAGE.SCHEDULE.TYPE")}</label>
            <select id={`${uid}-type`} value={form.type} onChange={(event) => change("type", event.target.value)}>
              {BACKUP_TYPES.map((type) => (
                <option value={type} key={type}>
                  {t(`BACKUPS_PAGE.TYPES.${type.toUpperCase()}_TITLE`)}
                </option>
              ))}
            </select>
            <small>{t(`BACKUPS_PAGE.TYPES.${form.type.toUpperCase()}_HELP`)}</small>
          </div>

          <div className="bk-field bk-field-span2">
            <label id={`${uid}-copy-label`}>{t("BACKUPS_PAGE.SCHEDULES.COPY_TO")}</label>
            <div className="bk-targets" role="group" aria-labelledby={`${uid}-copy-label`}>
              <label className="bk-check bk-target is-fixed">
                <input type="checkbox" checked disabled readOnly />
                <span>{t("BACKUPS_PAGE.SCHEDULES.THIS_SERVER")}</span>
                <em className="bk-loc-type is-local">{t("BACKUPS_PAGE.SCHEDULES.ALWAYS")}</em>
              </label>
              {locations.map((location) => (
                <label key={location.id} className={`bk-check bk-target${location.enabled === false ? " is-off" : ""}`}>
                  <input type="checkbox" checked={picked.includes(location.id)} onChange={() => setEditor((current) => ({ ...current, form: { ...current.form, ...toggleScheduleTarget(locations, current.form, location.id) } }))} />
                  <span>{location.name}</span>
                  <em className={`bk-loc-type is-${location.type}`}>{t(`BACKUPS_PAGE.LOCATIONS.TYPE_${String(location.type).toUpperCase()}`)}</em>
                </label>
              ))}
            </div>
            <small>
              {locations.length ? (form.offbox === false || picked.length === 0 ? t("BACKUPS_PAGE.SCHEDULES.TARGETS_NONE") : form.destinations === null ? t("BACKUPS_PAGE.SCHEDULE.TARGETS_ALL") : t("BACKUPS_PAGE.SCHEDULE.TARGETS_PICKED", { count: picked.length })) : t("BACKUPS_PAGE.SCHEDULE.OFFBOX_NONE")}{" "}
              {onManageLocations ? (
                <button type="button" className="bk-link" onClick={onManageLocations}>
                  {t("BACKUPS_PAGE.SCHEDULE.MANAGE_LOCATIONS")}
                </button>
              ) : null}
            </small>
          </div>

          <fieldset className="bk-field bk-field-span2 bk-sched-keep">
            <legend>{t("BACKUPS_PAGE.SCHEDULES.KEEP_TITLE")}</legend>
            <div className="bk-sched-keep-grid">
              <div className="bk-field">
                <label htmlFor={`${uid}-keep-last`}>{t("BACKUPS_PAGE.RETENTION.KEEP_LAST")}</label>
                <input id={`${uid}-keep-last`} type="number" inputMode="numeric" min="0" max="365" value={form.keepLast} onChange={(event) => change("keepLast", event.target.value)} aria-invalid={problems.includes("keepLast")} />
              </div>
              <div className="bk-field">
                <label htmlFor={`${uid}-keep-days`}>{t("BACKUPS_PAGE.RETENTION.KEEP_DAYS")}</label>
                <input id={`${uid}-keep-days`} type="number" inputMode="numeric" min="0" max="3650" value={form.keepDays} onChange={(event) => change("keepDays", event.target.value)} aria-invalid={problems.includes("keepDays")} />
              </div>
            </div>
            <small className={problems.includes("keepLast") || problems.includes("keepDays") ? "is-error" : ""}>
              {problems.includes("keepLast") || problems.includes("keepDays") ? t("BACKUPS_PAGE.SCHEDULES.KEEP_ERROR") : t("BACKUPS_PAGE.SCHEDULES.KEEP_HELP")}
              {defaultRule ? ` ${t("BACKUPS_PAGE.SCHEDULES.KEEP_DEFAULT_NOTE", { rule: defaultRule })}` : ""}
            </small>
          </fieldset>
        </div>

        <div className="bk-form-foot">
          <div className="bk-actions">
            <button type="submit" className="bk-btn is-primary" disabled={busy || disabledFields || !dirty || problems.length > 0}>
              {working === "save" ? <span className="bk-spinner" aria-hidden="true" /> : null}
              {id ? t("BACKUPS_PAGE.SCHEDULES.SAVE_CHANGES") : t("BACKUPS_PAGE.SCHEDULES.SAVE_ADD")}
            </button>
            <button type="button" className="bk-btn" onClick={() => setEditor(null)} disabled={disabledFields}>
              {t("BACKUPS_PAGE.SCHEDULES.CANCEL")}
            </button>
          </div>
          <div className="bk-form-status" role="status">
            {result && !result.ok ? (
              <span className="is-error">
                <ErrorWarningFillIcon size={14} aria-hidden="true" />
                {result.message}
              </span>
            ) : dirty && id ? (
              <span className="bk-muted">{t("BACKUPS_PAGE.SCHEDULE.UNSAVED")}</span>
            ) : null}
          </div>
        </div>
      </form>
    );
  }

  function renderRow(schedule) {
    const last = schedule.lastRun;
    const confirming = confirmId === schedule.id;
    const editing = editor?.id === schedule.id;
    return (
      <li key={schedule.id} className={`bk-sched-row${schedule.enabled ? "" : " is-off"}${editing ? " is-editing" : ""}`}>
        <div className="bk-sched-main">
          <Switch id={`${uid}-on-${schedule.id}`} checked={schedule.enabled} disabled={busy || disabledFields} onChange={(value) => toggleEnabled(schedule, value)} label={t("BACKUPS_PAGE.SCHEDULES.TOGGLE", { name: schedule.name })} />
          <div className="bk-sched-copy">
            <div className="bk-sched-title">
              <strong title={schedule.name}>{schedule.name}</strong>
              {!schedule.enabled ? <em className="bk-sched-off">{t("BACKUPS_PAGE.SCHEDULES.OFF")}</em> : null}
            </div>
            <p className="bk-sched-summary">{summary(schedule)}</p>
            <div className="bk-sched-meta">
              <span className={schedule.enabled && schedule.nextRun ? "" : "bk-muted"}>{schedule.enabled && schedule.nextRun ? t("BACKUPS_PAGE.SCHEDULES.NEXT_RUN", { when: formatWhen(schedule.nextRun) }) : t("BACKUPS_PAGE.SCHEDULES.NO_NEXT")}</span>
              {last ? (
                <span className={`bk-pill ${last.ok ? "is-ok" : "is-error"}`} title={!last.ok && last.error ? last.error : [t(`BACKUPS_PAGE.TYPES.${String(last.type || "json").toUpperCase()}_TITLE`), last.ok && last.sizeBytes ? formatFileSize(last.sizeBytes) : "", last.ok && last.durationMs ? formatDuration(last.durationMs) : ""].filter(Boolean).join(" · ")}>
                  {last.ok ? <CheckboxCircleFillIcon size={14} aria-hidden="true" /> : <ErrorWarningFillIcon size={14} aria-hidden="true" />}
                  {last.ok ? t("BACKUPS_PAGE.SCHEDULE.LAST_OK") : t("BACKUPS_PAGE.SCHEDULE.LAST_FAILED")}
                  <em>{formatWhen(last.at)}</em>
                </span>
              ) : (
                <span className="bk-muted">{t("BACKUPS_PAGE.SCHEDULE.LAST_NONE")}</span>
              )}
              <span className="bk-muted">{keepText(schedule)}</span>
              <span className="bk-muted">{t("BACKUPS_PAGE.SCHEDULES.STORED", { count: schedule.stored || 0 })}</span>
            </div>
          </div>
        </div>
        <div className="bk-sched-actions">
          {confirming ? (
            <div className="bk-sched-confirm" role="alert">
              <span>{t("BACKUPS_PAGE.SCHEDULES.DELETE_CONFIRM", { name: schedule.name })}</span>
              <div className="bk-actions">
                <button type="button" className="bk-btn is-small is-danger" onClick={() => remove(schedule)} disabled={busy || disabledFields}>
                  {working === `delete-${schedule.id}` ? <span className="bk-spinner" aria-hidden="true" /> : <DeleteBin6LineIcon size={14} aria-hidden="true" />}
                  {t("BACKUPS_PAGE.SCHEDULES.DELETE")}
                </button>
                <button type="button" className="bk-btn is-small" onClick={() => setConfirmId(null)}>
                  {t("BACKUPS_PAGE.SCHEDULES.CANCEL")}
                </button>
              </div>
              <small className="bk-muted">{t("BACKUPS_PAGE.SCHEDULES.DELETE_NOTE")}</small>
            </div>
          ) : (
            <>
              <button type="button" className="bk-btn is-small" onClick={() => openEditor(schedule)} disabled={busy || disabledFields} aria-label={t("BACKUPS_PAGE.SCHEDULES.EDIT_NAMED", { name: schedule.name })}>
                <PencilLineIcon size={14} aria-hidden="true" />
                <span>{t("BACKUPS_PAGE.SCHEDULES.EDIT")}</span>
              </button>
              <button type="button" className="bk-btn is-small" onClick={() => setConfirmId(schedule.id)} disabled={busy || disabledFields} aria-label={t("BACKUPS_PAGE.SCHEDULES.DELETE_NAMED", { name: schedule.name })}>
                <DeleteBin6LineIcon size={14} aria-hidden="true" />
                <span>{t("BACKUPS_PAGE.SCHEDULES.DELETE")}</span>
              </button>
            </>
          )}
        </div>
      </li>
    );
  }

  if (pane !== "schedule" && pane !== "notifications") return null;

  return (
    <>
      {pane === "schedule" ? (
        <section className="bk-section bk-section-flush" aria-labelledby={`${uid}-schedule`}>
          <div className="bk-section-head">
            <h2 id={`${uid}-schedule`}>{t("BACKUPS_PAGE.SCHEDULES.TITLE")}</h2>
            <span>{t("BACKUPS_PAGE.SCHEDULES.HINT", { zone: overview?.timezone || "…" })}</span>
          </div>
          {overview?.legacy ? (
            <p className="bk-env" role="status">
              {t("BACKUPS_PAGE.SCHEDULE.LEGACY")}
            </p>
          ) : null}
          {schedules.length ? (
            <ul className="bk-sched-list">{schedules.map(renderRow)}</ul>
          ) : overview ? (
            <div className="bk-sched-empty">
              <strong>{t("BACKUPS_PAGE.SCHEDULES.EMPTY_TITLE")}</strong>
              <span>{t("BACKUPS_PAGE.SCHEDULES.EMPTY_HELP")}</span>
            </div>
          ) : null}

          <div className="bk-sched-add">
            {editor && !editor.id ? null : (
              <button type="button" className="bk-btn is-primary" onClick={() => openEditor(null)} disabled={busy || disabledFields || limitReached || !overview}>
                <AddLineIcon size={16} aria-hidden="true" />
                {t("BACKUPS_PAGE.SCHEDULES.ADD")}
              </button>
            )}
            {limitReached ? <small className="bk-muted">{t("BACKUPS_PAGE.SCHEDULES.LIMIT")}</small> : null}
            <div className="bk-form-status" role="status">
              {result?.ok ? (
                <span className="is-ok">
                  <CheckboxCircleFillIcon size={14} aria-hidden="true" />
                  {result.message}
                </span>
              ) : result && !editor ? (
                <span className="is-error">
                  <ErrorWarningFillIcon size={14} aria-hidden="true" />
                  {result.message}
                </span>
              ) : null}
            </div>
          </div>

          {editor ? renderEditor() : null}

          <div className="bk-upcoming" aria-labelledby={`${uid}-upcoming`}>
            <h3 id={`${uid}-upcoming`}>{t("BACKUPS_PAGE.SCHEDULES.UPCOMING_TITLE")}</h3>
            {upcoming.length ? (
              <ol>
                {upcoming.map((run, index) => (
                  <li key={`${run.id}-${run.at}-${index}`}>
                    <time dateTime={run.at}>{formatWhen(run.at)}</time>
                    <span>{run.name}</span>
                    <em className={`bk-type is-${run.type || "json"}`}>{t(`BACKUPS_PAGE.TYPES.${String(run.type || "json").toUpperCase()}`)}</em>
                  </li>
                ))}
              </ol>
            ) : (
              <p className="bk-muted">{t("BACKUPS_PAGE.SCHEDULES.UPCOMING_NONE")}</p>
            )}
          </div>
        </section>
      ) : null}

      {pane === "notifications" ? (
        <section className="bk-section bk-section-flush" aria-labelledby={`${uid}-notify`}>
          <div className="bk-section-head">
            <h2 id={`${uid}-notify`}>{t("BACKUPS_PAGE.SCHEDULE.NOTIFY_TITLE")}</h2>
            <span>
              {t("BACKUPS_PAGE.SCHEDULE.NOTIFY_HELP")} {t("BACKUPS_PAGE.SCHEDULES.NOTIFY_NAMES")} <Link to="/settings/webhooks">{t("BACKUPS_PAGE.SCHEDULE.OPEN_WEBHOOKS")}</Link>
            </span>
          </div>
          <form className="bk-notify" onSubmit={saveNotifications} noValidate>
            <div className="bk-notify-list">
              {[
                ["notifyOnSuccess", "SUCCESS", channels.success],
                ["notifyOnFailure", "FAILURE", channels.failure],
              ].map(([field, key, count]) => (
                <div className="bk-notify-item" key={field}>
                  <div className="bk-toggle-row">
                    <Switch id={`${uid}-${field}`} checked={notify[field]} onChange={(value) => setNotify((current) => ({ ...current, [field]: value }))} label={t(`BACKUPS_PAGE.SCHEDULE.NOTIFY_${key}`)} describedBy={`${uid}-${field}-help`} />
                    <label htmlFor={`${uid}-${field}`}>
                      <strong>{t(`BACKUPS_PAGE.SCHEDULE.NOTIFY_${key}`)}</strong>
                      <small id={`${uid}-${field}-help`} className={count === 0 && notify[field] ? "is-warn" : ""}>
                        {channelNote(count)}
                      </small>
                    </label>
                  </div>
                  <button type="button" className="bk-btn is-small" onClick={() => sendTest(key === "SUCCESS" ? "success" : "failure")} disabled={busy || disabledFields}>
                    {working === `test-${key === "SUCCESS" ? "success" : "failure"}` ? <span className="bk-spinner" aria-hidden="true" /> : <SendPlaneLineIcon size={14} aria-hidden="true" />}
                    {t(`BACKUPS_PAGE.SCHEDULE.TEST_${key}`)}
                  </button>
                </div>
              ))}
            </div>
            {testResult ? (
              <div className={`bk-test-result is-${testResult.status === "sent" ? "ok" : testResult.status === "failed" || testResult.status === "error" ? "error" : "warn"}`} role="status">
                <strong>{testResult.status === "error" ? testResult.message : t(`BACKUPS_PAGE.SCHEDULE.TEST_${notificationStatusKey(testResult.status === "off" ? "failed" : testResult.status)}`)}</strong>
                {testResult.preview?.message ? (
                  <span>
                    {t("BACKUPS_PAGE.SCHEDULE.TEST_MESSAGE")}: <q>{testResult.preview.message}</q>
                  </span>
                ) : null}
              </div>
            ) : notifyUnavailable ? (
              <p className="bk-muted bk-small">{t("BACKUPS_PAGE.SCHEDULE.TEST_PREVIEW_ONLY")}</p>
            ) : null}
            <div className="bk-form-foot">
              <div className="bk-actions">
                <button type="submit" className="bk-btn is-primary" disabled={busy || disabledFields || !notifyDirty}>
                  {working === "notify" ? <span className="bk-spinner" aria-hidden="true" /> : null}
                  {t("BACKUPS_PAGE.SCHEDULE.SAVE")}
                </button>
              </div>
              <div className="bk-form-status" role="status">
                {notifyResult ? (
                  <span className={notifyResult.ok ? "is-ok" : "is-error"}>
                    {notifyResult.ok ? <CheckboxCircleFillIcon size={14} aria-hidden="true" /> : <ErrorWarningFillIcon size={14} aria-hidden="true" />}
                    {notifyResult.message}
                  </span>
                ) : notifyDirty ? (
                  <span className="bk-muted">{t("BACKUPS_PAGE.SCHEDULE.UNSAVED")}</span>
                ) : null}
              </div>
            </div>
          </form>
        </section>
      ) : null}
    </>
  );
}

export default BackupSchedule;
