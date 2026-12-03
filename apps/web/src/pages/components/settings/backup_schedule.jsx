import { useEffect, useId, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";
import CheckboxCircleFillIcon from "remixicon-react/CheckboxCircleFillIcon";
import ErrorWarningFillIcon from "remixicon-react/ErrorWarningFillIcon";
import SendPlaneLineIcon from "remixicon-react/SendPlaneLineIcon";
import axios from "../../../lib/axios_instance";
import { formatDate as formatLocaleDate } from "../../../lib/format-date";
import {
  BACKUP_TYPES,
  EMPTY_SCHEDULE,
  SCHEDULE_FREQUENCIES,
  formatFileSize,
  isScheduleDirty,
  notificationStatusKey,
  resolveTargets,
  scheduleForm,
  scheduleProblems,
  toggleTarget,
  triggerKey,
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

function Switch({ checked, onChange, label, id, describedBy }) {
  return (
    <button type="button" role="switch" id={id} aria-checked={checked} aria-label={label} aria-describedby={describedBy} className={`bk-switch${checked ? " is-on" : ""}`} onClick={() => onChange(!checked)}>
      <i aria-hidden="true" />
    </button>
  );
}

function BackupSchedule({ locations = [], onManageLocations, retention = null, busy = false, pane = "schedule", onOverview }) {
  const { t } = useTranslation();
  const uid = useId();
  const [overview, setOverview] = useState(null);
  const [form, setForm] = useState(EMPTY_SCHEDULE);
  const [saved, setSaved] = useState(EMPTY_SCHEDULE);
  const [working, setWorking] = useState("");
  const [result, setResult] = useState(null);
  const [testResult, setTestResult] = useState(null);

  const dirty = isScheduleDirty(form, saved);
  const problems = scheduleProblems(form);
  const flags = overview?.flags || {};
  const hasDestination = locations.length > 0;
  const targets = resolveTargets(locations, form.destinations);

  function apply(data, { keepForm = false } = {}) {
    setOverview(data);
    const next = scheduleForm(data.schedule);
    setSaved(next);
    if (!keepForm) setForm(next);
    onOverview?.(data);
  }

  useEffect(() => {
    let cancelled = false;
    axios
      .get("/backup/schedule", { headers: getHeaders() })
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

  function change(field, value) {
    setForm((current) => ({ ...current, [field]: value }));
    setResult(null);
  }

  async function save(event) {
    event?.preventDefault();
    if (problems.length) return;
    try {
      setWorking("save");
      const response = await axios.post("/backup/schedule", form, { headers: getHeaders() });
      apply(response.data);
      setResult({ ok: true, message: t("BACKUPS_PAGE.SCHEDULE.SAVED") });
    } catch (error) {
      setResult({ ok: false, message: errorText(error, t("BACKUPS_PAGE.SCHEDULE.SAVE_FAILED")) });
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

  const rule = retention?.[form.type];
  const retentionText = useMemo(() => {
    if (!rule) return "";
    const last = Number(rule.keepLast) > 0 ? t("BACKUPS_PAGE.SCHEDULE.KEEP_LAST", { count: Number(rule.keepLast) }) : t("BACKUPS_PAGE.SCHEDULE.KEEP_ALL");
    const days = Number(rule.keepDays) > 0 ? t("BACKUPS_PAGE.SCHEDULE.KEEP_DAYS", { count: Number(rule.keepDays) }) : "";
    return [last, days].filter(Boolean).join(" · ");
  }, [rule, t]);

  const last = overview?.lastRun;
  const channels = overview?.channels || { success: 0, failure: 0 };
  const nextRuns = overview?.nextRuns || [];
  const disabledFields = working !== "";
  const notifyUnavailable = flags.notificationsDisabled;

  function channelNote(count) {
    return count > 0 ? t("BACKUPS_PAGE.SCHEDULE.CHANNELS", { count }) : t("BACKUPS_PAGE.SCHEDULE.CHANNELS_NONE");
  }


  const showSchedule = pane !== "notifications";
  const showNotify = pane !== "schedule";
  if (pane !== "schedule" && pane !== "notifications") return null;

  return (
    <>
      {showSchedule ? (
        <section className="bk-section bk-section-flush" aria-labelledby={`${uid}-schedule`}>
          <p className="bk-hint" id={`${uid}-schedule`}>
            {t("BACKUPS_PAGE.SCHEDULE.HINT", { zone: overview?.timezone || "…" })}
          </p>
          {overview?.legacy ? (
            <p className="bk-env" role="status">
              {t("BACKUPS_PAGE.SCHEDULE.LEGACY")}
            </p>
          ) : null}

          <form className="bk-schedule" onSubmit={save} noValidate>
            <div className="bk-schedule-main">
              <div className="bk-toggle-row">
                <Switch id={`${uid}-enabled`} checked={form.enabled} onChange={(value) => change("enabled", value)} label={t("BACKUPS_PAGE.SCHEDULE.ENABLE")} describedBy={`${uid}-enabled-help`} />
                <label htmlFor={`${uid}-enabled`}>
                  <strong>{t("BACKUPS_PAGE.SCHEDULE.ENABLE")}</strong>
                  <small id={`${uid}-enabled-help`}>{t("BACKUPS_PAGE.SCHEDULE.ENABLE_HELP")}</small>
                </label>
              </div>

              <div className={`bk-fields bk-schedule-fields${form.enabled ? "" : " is-idle"}`}>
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
                  <small>{retentionText ? t("BACKUPS_PAGE.SCHEDULE.RETENTION_NOTE", { rule: retentionText }) : t(`BACKUPS_PAGE.TYPES.${form.type.toUpperCase()}_HELP`)}</small>
                </div>
                <div className="bk-field bk-toggle-field bk-field-wide">
                  <div className="bk-toggle-row is-compact">
                    <Switch id={`${uid}-offbox`} checked={form.offbox && hasDestination} onChange={(value) => change("offbox", value)} label={t("BACKUPS_PAGE.SCHEDULE.OFFBOX")} describedBy={`${uid}-offbox-help`} />
                    <label htmlFor={`${uid}-offbox`}>
                      <strong>{t("BACKUPS_PAGE.SCHEDULE.OFFBOX")}</strong>
                      <small id={`${uid}-offbox-help`}>
                        {hasDestination ? t("BACKUPS_PAGE.SCHEDULE.COPY_TO_HELP") : t("BACKUPS_PAGE.SCHEDULE.OFFBOX_NONE")}{" "}
                        {onManageLocations ? (
                          <button type="button" className="bk-link" onClick={onManageLocations}>
                            {t("BACKUPS_PAGE.SCHEDULE.MANAGE_LOCATIONS")}
                          </button>
                        ) : null}
                      </small>
                    </label>
                  </div>
                  {hasDestination && form.offbox ? (
                    <div className="bk-targets" role="group" aria-label={t("BACKUPS_PAGE.LOCATIONS.COPY_TO")}>
                      {locations.map((location) => (
                        <label key={location.id} className={`bk-check bk-target${location.enabled === false ? " is-off" : ""}`}>
                          <input type="checkbox" checked={targets.includes(location.id)} onChange={() => change("destinations", toggleTarget(locations, form.destinations, location.id))} />
                          <span>{location.name}</span>
                          <em className={`bk-loc-type is-${location.type}`}>{t(`BACKUPS_PAGE.LOCATIONS.TYPE_${String(location.type).toUpperCase()}`)}</em>
                        </label>
                      ))}
                      <small className="bk-muted">{form.destinations === null ? t("BACKUPS_PAGE.SCHEDULE.TARGETS_ALL") : t("BACKUPS_PAGE.SCHEDULE.TARGETS_PICKED", { count: targets.length })}</small>
                    </div>
                  ) : null}
                </div>
              </div>
            </div>

            <div className="bk-run-line">
              <p>
                {saved.enabled && nextRuns.length ? (
                  <>
                    <span>
                      {t("BACKUPS_PAGE.SCHEDULE.NEXT")}: {nextRuns.map((run) => formatWhen(run)).join(" · ")}
                    </span>
                    {flags.automationDisabled ? <small className="is-warn">{t("BACKUPS_PAGE.SCHEDULE.NEXT_DISABLED")}</small> : null}
                  </>
                ) : (
                  <span className="bk-muted">{t("BACKUPS_PAGE.SCHEDULE.NEXT_NONE")}</span>
                )}
              </p>
              {last ? (
                <span className={`bk-pill ${last.ok ? "is-ok" : "is-error"}`} title={!last.ok && last.error ? last.error : undefined}>
                  {last.ok ? <CheckboxCircleFillIcon size={14} aria-hidden="true" /> : <ErrorWarningFillIcon size={14} aria-hidden="true" />}
                  {last.ok ? t("BACKUPS_PAGE.SCHEDULE.LAST_OK") : t("BACKUPS_PAGE.SCHEDULE.LAST_FAILED")}
                  <em>{formatWhen(last.at)}</em>
                </span>
              ) : (
                <span className="bk-muted">{t("BACKUPS_PAGE.SCHEDULE.LAST_NONE")}</span>
              )}
            </div>
            {last ? (
              <p className="bk-run-meta">
                {t(`BACKUPS_PAGE.TYPES.${String(last.type || "json").toUpperCase()}_TITLE`)} · {t(`BACKUPS_PAGE.SCHEDULE.TRIGGER_${triggerKey(last.trigger)}`)}
                {last.ok ? ` · ${formatFileSize(last.sizeBytes)} · ${formatDuration(last.durationMs)} · ${t(`BACKUPS_PAGE.SCHEDULE.OFFBOX_STATE_${String(last.offbox || "off").toUpperCase()}`)}` : ""}
                {!last.ok && last.error ? ` · ${last.error}` : ""}
                {last.notified && last.notified !== "not-configured" ? ` · ${t(`BACKUPS_PAGE.SCHEDULE.NOTIFIED_${notificationStatusKey(last.notified)}`)}` : ""}
              </p>
            ) : null}

            <div className="bk-form-foot">
              <div className="bk-actions">
                <button type="submit" className="bk-btn is-primary" disabled={busy || disabledFields || !dirty || problems.length > 0}>
                  {working === "save" ? <span className="bk-spinner" aria-hidden="true" /> : null}
                  {t("BACKUPS_PAGE.SCHEDULE.SAVE")}
                </button>
              </div>
              <div className="bk-form-status" role="status">
                {result ? (
                  <span className={result.ok ? "is-ok" : "is-error"}>
                    {result.ok ? <CheckboxCircleFillIcon size={14} aria-hidden="true" /> : <ErrorWarningFillIcon size={14} aria-hidden="true" />}
                    {result.message}
                  </span>
                ) : dirty ? (
                  <span className="bk-muted">{t("BACKUPS_PAGE.SCHEDULE.UNSAVED")}</span>
                ) : null}
              </div>
            </div>
          </form>
        </section>
      ) : null}

      {showNotify ? (
        <section className="bk-section bk-section-flush" aria-labelledby={`${uid}-notify`}>
          <div className="bk-section-head">
            <h2 id={`${uid}-notify`}>{t("BACKUPS_PAGE.SCHEDULE.NOTIFY_TITLE")}</h2>
            <span>
              {t("BACKUPS_PAGE.SCHEDULE.NOTIFY_HELP")} <Link to="/settings/webhooks">{t("BACKUPS_PAGE.SCHEDULE.OPEN_WEBHOOKS")}</Link>
            </span>
          </div>
          <form className="bk-notify" onSubmit={save} noValidate>
            <div className="bk-notify-list">
              {[
                ["notifyOnSuccess", "SUCCESS", channels.success],
                ["notifyOnFailure", "FAILURE", channels.failure],
              ].map(([field, key, count]) => (
                <div className="bk-notify-item" key={field}>
                  <div className="bk-toggle-row">
                    <Switch id={`${uid}-${field}`} checked={form[field]} onChange={(value) => change(field, value)} label={t(`BACKUPS_PAGE.SCHEDULE.NOTIFY_${key}`)} describedBy={`${uid}-${field}-help`} />
                    <label htmlFor={`${uid}-${field}`}>
                      <strong>{t(`BACKUPS_PAGE.SCHEDULE.NOTIFY_${key}`)}</strong>
                      <small id={`${uid}-${field}-help`} className={count === 0 && form[field] ? "is-warn" : ""}>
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
                <button type="submit" className="bk-btn is-primary" disabled={busy || disabledFields || !dirty || problems.length > 0}>
                  {working === "save" ? <span className="bk-spinner" aria-hidden="true" /> : null}
                  {t("BACKUPS_PAGE.SCHEDULE.SAVE")}
                </button>
              </div>
              <div className="bk-form-status" role="status">
                {result ? (
                  <span className={result.ok ? "is-ok" : "is-error"}>
                    {result.ok ? <CheckboxCircleFillIcon size={14} aria-hidden="true" /> : <ErrorWarningFillIcon size={14} aria-hidden="true" />}
                    {result.message}
                  </span>
                ) : dirty ? (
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
