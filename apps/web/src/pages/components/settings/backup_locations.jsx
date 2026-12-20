import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import AddLineIcon from "remixicon-react/AddLineIcon";
import CheckboxCircleFillIcon from "remixicon-react/CheckboxCircleFillIcon";
import CloudLineIcon from "remixicon-react/CloudLineIcon";
import DeleteBinLineIcon from "remixicon-react/DeleteBinLineIcon";
import Edit2LineIcon from "remixicon-react/Edit2LineIcon";
import ErrorWarningFillIcon from "remixicon-react/ErrorWarningFillIcon";
import EyeFillIcon from "remixicon-react/EyeFillIcon";
import EyeOffFillIcon from "remixicon-react/EyeOffFillIcon";
import FolderSharedLineIcon from "remixicon-react/FolderSharedLineIcon";
import HardDrive2LineIcon from "remixicon-react/HardDrive2LineIcon";
import PulseLineIcon from "remixicon-react/PulseLineIcon";
import ServerLineIcon from "remixicon-react/ServerLineIcon";
import axios from "../../../lib/axios_instance";
import { formatDate as formatLocaleDate } from "../../../lib/format-date";
import { LOCATION_TYPES, changeLocationType, formatFileSize, formatPercent, locationForm, locationPayload, locationProblems, locationTarget } from "../../../lib/backups-view";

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

const TYPE_ICONS = { smb: FolderSharedLineIcon, nfs: HardDrive2LineIcon, ftp: ServerLineIcon, sftp: ServerLineIcon, webdav: CloudLineIcon, s3: CloudLineIcon };

export function LocationTypeChip({ type }) {
  const { t } = useTranslation();
  return <em className={`bk-loc-type is-${type}`}>{t(`BACKUPS_PAGE.LOCATIONS.TYPE_${String(type).toUpperCase()}`)}</em>;
}

function Secret({ id, value, onChange, placeholder, label, multiline = false }) {
  const { t } = useTranslation();
  const [shown, setShown] = useState(false);
  if (multiline) {
    return <textarea id={id} value={value} onChange={onChange} placeholder={placeholder} rows={4} spellCheck={false} autoComplete="off" aria-label={label} className="bk-key-input" />;
  }
  return (
    <span className="bk-secret">
      <input id={id} type={shown ? "text" : "password"} value={value} onChange={onChange} placeholder={placeholder} autoComplete="new-password" spellCheck={false} aria-label={label} />
      <button type="button" onClick={() => setShown(!shown)} aria-pressed={shown} aria-label={shown ? t("BACKUPS_PAGE.FORM.HIDE") : t("BACKUPS_PAGE.FORM.REVEAL")} title={shown ? t("BACKUPS_PAGE.FORM.HIDE") : t("BACKUPS_PAGE.FORM.REVEAL")}>
        {shown ? <EyeOffFillIcon size={16} aria-hidden="true" /> : <EyeFillIcon size={16} aria-hidden="true" />}
      </button>
    </span>
  );
}

function BackupLocations({ data, loaded, onReload, busy: pageBusy = false }) {
  const { t } = useTranslation();
  const uid = useId();
  const [form, setForm] = useState(null);
  const [touched, setTouched] = useState(false);
  const [working, setWorking] = useState("");
  const [formResult, setFormResult] = useState(null);
  const [rowResults, setRowResults] = useState({});
  const [confirmDelete, setConfirmDelete] = useState(null);
  const local = data?.local || null;
  const locations = data?.locations || [];
  const tools = data?.tools || {};
  const busy = pageBusy || Boolean(working);
  const problems = form ? locationProblems(form) : [];
  const shownProblems = touched ? problems : [];

  function openForm(location = null) {
    setForm(locationForm(location || { type: "smb" }));
    setTouched(false);
    setFormResult(null);
    setConfirmDelete(null);
  }

  function change(field, value) {
    setForm((current) => (field === "type" ? changeLocationType(current, value) : { ...current, [field]: value }));
    setFormResult(null);
  }

  async function save(event) {
    event?.preventDefault();
    setTouched(true);
    if (problems.length) return;
    try {
      setWorking("save");
      const body = locationPayload(form);
      if (form.id) await axios.put(`/backup/locations/${encodeURIComponent(form.id)}`, body, { headers: getHeaders() });
      else await axios.post("/backup/locations", body, { headers: getHeaders() });
      setForm(null);
      await onReload?.();
    } catch (error) {
      const fields = error?.response?.data?.fields;
      setFormResult({ ok: false, message: fields?.length ? t("BACKUPS_PAGE.LOCATIONS.CHECK_FIELDS", { fields: fields.map((field) => t(`BACKUPS_PAGE.LOCATIONS.FIELD_${field.toUpperCase()}`, { defaultValue: field })).join(", ") }) : errorText(error, t("BACKUPS_PAGE.LOCATIONS.SAVE_FAILED")) });
    } finally {
      setWorking("");
    }
  }

  async function runTest(body, key) {
    try {
      setWorking(`test-${key}`);
      const response = await axios.post("/backup/locations/test", body, { headers: getHeaders(), timeout: 90000 });
      return response.data || { ok: false };
    } catch (error) {
      return { ok: false, message: errorText(error, t("BACKUPS_PAGE.LOCATIONS.TEST_FAILED")) };
    } finally {
      setWorking("");
    }
  }

  async function testForm() {
    setTouched(true);
    if (problems.length) return;
    setFormResult(null);
    setFormResult(await runTest(locationPayload(form), "form"));
  }

  async function testSaved(location) {
    setRowResults((current) => ({ ...current, [location.id]: null }));
    const result = await runTest({ ...location, id: location.id }, location.id);
    setRowResults((current) => ({ ...current, [location.id]: result }));
  }

  async function toggleEnabled(location) {
    try {
      setWorking(`toggle-${location.id}`);
      await axios.put(`/backup/locations/${encodeURIComponent(location.id)}`, { enabled: !(location.enabled !== false) }, { headers: getHeaders() });
      await onReload?.();
    } catch (error) {
      setRowResults((current) => ({ ...current, [location.id]: { ok: false, message: errorText(error, t("BACKUPS_PAGE.LOCATIONS.SAVE_FAILED")) } }));
    } finally {
      setWorking("");
    }
  }

  async function remove(location) {
    try {
      setWorking(`delete-${location.id}`);
      await axios.delete(`/backup/locations/${encodeURIComponent(location.id)}`, { headers: getHeaders() });
      setConfirmDelete(null);
      if (form?.id === location.id) setForm(null);
      await onReload?.();
    } catch (error) {
      setRowResults((current) => ({ ...current, [location.id]: { ok: false, message: errorText(error, t("BACKUPS_PAGE.LOCATIONS.DELETE_FAILED")) } }));
    } finally {
      setWorking("");
    }
  }

  function field(name, labelKey, props = {}, help = null) {
    const invalid = shownProblems.includes(name);
    return (
      <div className={`bk-field${props.wide ? " bk-field-wide" : ""}`}>
        <label htmlFor={`${uid}-${name}`}>{t(labelKey)}</label>
        <input
          id={`${uid}-${name}`}
          value={form[name]}
          onChange={(event) => change(name, event.target.value)}
          placeholder={props.placeholder}
          inputMode={props.inputMode}
          type={props.type || "text"}
          autoCapitalize="off"
          autoComplete="off"
          spellCheck={false}
          aria-invalid={invalid || undefined}
          aria-describedby={help || invalid ? `${uid}-${name}-help` : undefined}
        />
        {invalid ? (
          <small id={`${uid}-${name}-help`} className="is-error">{t(`BACKUPS_PAGE.LOCATIONS.ERROR_${name.toUpperCase()}`)}</small>
        ) : help ? (
          <small id={`${uid}-${name}-help`}>{help}</small>
        ) : null}
      </div>
    );
  }

  function secretField(name, labelKey, savedFlag, multiline = false) {
    const invalid = shownProblems.includes(name);
    return (
      <div className={`bk-field${multiline ? " bk-field-wide" : ""}`}>
        <label htmlFor={`${uid}-${name}`}>{t(labelKey)}</label>
        <Secret
          id={`${uid}-${name}`}
          value={form[name]}
          onChange={(event) => change(name, event.target.value)}
          placeholder={savedFlag ? t("BACKUPS_PAGE.LOCATIONS.SAVED_SECRET") : multiline ? "-----BEGIN OPENSSH PRIVATE KEY-----" : ""}
          label={t(labelKey)}
          multiline={multiline}
        />
        <small className={invalid ? "is-error" : ""}>{invalid ? t("BACKUPS_PAGE.LOCATIONS.ERROR_PASSWORD") : savedFlag ? t("BACKUPS_PAGE.LOCATIONS.SECRET_KEEP") : t("BACKUPS_PAGE.LOCATIONS.SECRET_STORED")}</small>
      </div>
    );
  }

  function typeFields() {
    const type = form.type;
    if (type === "nfs") {
      return (
        <>
          {field("path", "BACKUPS_PAGE.LOCATIONS.PATH", { placeholder: "/mnt/nas-backups", wide: true }, t("BACKUPS_PAGE.LOCATIONS.PATH_HELP"))}
          <p className="bk-loc-note bk-field-wide">{t("BACKUPS_PAGE.LOCATIONS.NFS_NOTE")}</p>
        </>
      );
    }
    if (type === "webdav" || type === "s3") {
      const s3 = type === "s3";
      return (
        <>
          {field("url", s3 ? "BACKUPS_PAGE.FORM.ENDPOINT" : "BACKUPS_PAGE.FORM.URL", { placeholder: s3 ? "https://s3.eu-west-2.amazonaws.com" : "https://cloud.example.com/remote.php/dav/files/me/backups", inputMode: "url", wide: true }, s3 ? t("BACKUPS_PAGE.FORM.ENDPOINT_HELP") : t("BACKUPS_PAGE.FORM.URL_HELP"))}
          {s3 ? field("bucket", "BACKUPS_PAGE.FORM.BUCKET", { placeholder: "jellyglance-backups" }) : null}
          {s3 ? field("region", "BACKUPS_PAGE.FORM.REGION", { placeholder: "us-east-1" }) : null}
          {s3 ? field("prefix", "BACKUPS_PAGE.FORM.PREFIX", { placeholder: "jellyglance" }) : null}
          {field("username", s3 ? "BACKUPS_PAGE.FORM.ACCESS_KEY" : "BACKUPS_PAGE.FORM.USERNAME")}
          {secretField("password", s3 ? "BACKUPS_PAGE.FORM.SECRET_KEY" : "BACKUPS_PAGE.FORM.PASSWORD", form.hasPassword)}
          {s3 ? (
            <label className="bk-check bk-field-wide">
              <input type="checkbox" checked={form.pathStyle} onChange={(event) => change("pathStyle", event.target.checked)} />
              <span>{t("BACKUPS_PAGE.LOCATIONS.PATH_STYLE")}</span>
            </label>
          ) : null}
        </>
      );
    }
    return (
      <>
        {field("host", "BACKUPS_PAGE.LOCATIONS.HOST", { placeholder: type === "smb" ? "nas.local" : "backup.example.com" })}
        {field("port", "BACKUPS_PAGE.LOCATIONS.PORT", { inputMode: "numeric", type: "number" })}
        {type === "smb" ? field("share", "BACKUPS_PAGE.LOCATIONS.SHARE", { placeholder: "backups" }) : null}
        {field("folder", "BACKUPS_PAGE.LOCATIONS.FOLDER", { placeholder: type === "smb" ? "jellyglance" : "/backups/jellyglance" }, t("BACKUPS_PAGE.LOCATIONS.FOLDER_HELP"))}
        {type === "smb" ? field("domain", "BACKUPS_PAGE.LOCATIONS.DOMAIN", { placeholder: "WORKGROUP" }) : null}
        {field("username", "BACKUPS_PAGE.FORM.USERNAME", { placeholder: type === "ftp" ? "anonymous" : "" })}
        {secretField("password", "BACKUPS_PAGE.FORM.PASSWORD", form.hasPassword)}
        {type === "ftp" ? (
          <div className="bk-field">
            <label htmlFor={`${uid}-security`}>{t("BACKUPS_PAGE.LOCATIONS.SECURITY")}</label>
            <select id={`${uid}-security`} value={form.security} onChange={(event) => { const value = event.target.value; setForm((current) => ({ ...current, security: value, port: value === "implicit" ? 990 : Number(current.port) === 990 ? 21 : current.port })); setFormResult(null); }}>
              <option value="none">{t("BACKUPS_PAGE.LOCATIONS.SECURITY_NONE")}</option>
              <option value="explicit">{t("BACKUPS_PAGE.LOCATIONS.SECURITY_EXPLICIT")}</option>
              <option value="implicit">{t("BACKUPS_PAGE.LOCATIONS.SECURITY_IMPLICIT")}</option>
            </select>
            <small>{form.security === "none" ? t("BACKUPS_PAGE.LOCATIONS.SECURITY_NONE_HELP") : t("BACKUPS_PAGE.LOCATIONS.SECURITY_TLS_HELP")}</small>
          </div>
        ) : null}
        {type === "ftp" && form.security !== "none" ? (
          <label className="bk-check bk-field-wide">
            <input type="checkbox" checked={form.allowSelfSigned} onChange={(event) => change("allowSelfSigned", event.target.checked)} />
            <span>{t("BACKUPS_PAGE.LOCATIONS.SELF_SIGNED")}</span>
          </label>
        ) : null}
        {type === "sftp" ? secretField("privateKey", "BACKUPS_PAGE.LOCATIONS.PRIVATE_KEY", form.hasPrivateKey, true) : null}
        {type === "sftp" ? field("hostFingerprint", "BACKUPS_PAGE.LOCATIONS.FINGERPRINT", { placeholder: "SHA256:…", wide: true }, t("BACKUPS_PAGE.LOCATIONS.FINGERPRINT_HELP")) : null}
        {type === "smb" && tools.smbclient === false ? <p className="bk-loc-note is-warn bk-field-wide">{t("BACKUPS_PAGE.LOCATIONS.SMB_MISSING")}</p> : null}
      </>
    );
  }

  function renderResult(result) {
    if (!result) return null;
    return (
      <span className={result.ok ? "is-ok" : "is-error"}>
        {result.ok ? <CheckboxCircleFillIcon size={14} aria-hidden="true" /> : <ErrorWarningFillIcon size={14} aria-hidden="true" />}
        {result.message}
      </span>
    );
  }

  function renderForm() {
    const editing = Boolean(form.id);
    return (
      <form className="bk-card bk-loc-form" onSubmit={save} noValidate aria-labelledby={`${uid}-form-title`}>
        <div className="bk-loc-form-head">
          <h3 id={`${uid}-form-title`}>{editing ? t("BACKUPS_PAGE.LOCATIONS.EDIT_TITLE", { name: form.name || t(`BACKUPS_PAGE.LOCATIONS.TYPE_${form.type.toUpperCase()}`) }) : t("BACKUPS_PAGE.LOCATIONS.ADD_TITLE")}</h3>
        </div>
        <div className="bk-kinds bk-loc-kinds" role="radiogroup" aria-label={t("BACKUPS_PAGE.LOCATIONS.TYPE")}>
          {LOCATION_TYPES.map((type) => {
            const Icon = TYPE_ICONS[type];
            return (
              <button type="button" key={type} role="radio" aria-checked={form.type === type} className={form.type === type ? "is-active" : ""} onClick={() => change("type", type)} disabled={editing && form.type !== type}>
                <Icon size={15} aria-hidden="true" />
                {t(`BACKUPS_PAGE.LOCATIONS.TYPE_${type.toUpperCase()}`)}
              </button>
            );
          })}
        </div>
        <p className="bk-loc-type-help">{t(`BACKUPS_PAGE.LOCATIONS.TYPE_${form.type.toUpperCase()}_HELP`)}</p>
        <div className="bk-fields">
          {field("name", "BACKUPS_PAGE.LOCATIONS.NAME", { placeholder: t(`BACKUPS_PAGE.LOCATIONS.NAME_PLACEHOLDER_${form.type.toUpperCase()}`), wide: true })}
          {typeFields()}
        </div>
        <fieldset className="bk-retention-row bk-loc-retention">
          <legend>{t("BACKUPS_PAGE.LOCATIONS.RETENTION")}</legend>
          <div className="bk-field">
            <label htmlFor={`${uid}-keepLast`}>{t("BACKUPS_PAGE.RETENTION.KEEP_LAST")}</label>
            <input id={`${uid}-keepLast`} type="number" inputMode="numeric" min="0" max="365" value={form.keepLast} onChange={(event) => change("keepLast", event.target.value)} />
          </div>
          <div className="bk-field">
            <label htmlFor={`${uid}-keepDays`}>{t("BACKUPS_PAGE.RETENTION.KEEP_DAYS")}</label>
            <input id={`${uid}-keepDays`} type="number" inputMode="numeric" min="0" max="3650" value={form.keepDays} onChange={(event) => change("keepDays", event.target.value)} />
          </div>
          <small>{t("BACKUPS_PAGE.LOCATIONS.RETENTION_HELP")}</small>
        </fieldset>
        <label className="bk-check">
          <input type="checkbox" checked={form.enabled} onChange={(event) => change("enabled", event.target.checked)} />
          <span>{t("BACKUPS_PAGE.LOCATIONS.ENABLED_HELP")}</span>
        </label>
        <div className="bk-form-foot">
          <div className="bk-actions">
            <button type="submit" className="bk-btn is-primary" disabled={busy}>
              {working === "save" ? <span className="bk-spinner" aria-hidden="true" /> : null}
              {editing ? t("BACKUPS_PAGE.LOCATIONS.SAVE") : t("BACKUPS_PAGE.LOCATIONS.ADD")}
            </button>
            <button type="button" className="bk-btn" onClick={testForm} disabled={busy}>
              {working === "test-form" ? <span className="bk-spinner" aria-hidden="true" /> : <PulseLineIcon size={15} aria-hidden="true" />}
              {working === "test-form" ? t("BACKUPS_PAGE.DESTINATION.TESTING") : t("BACKUPS_PAGE.DESTINATION.TEST")}
            </button>
            <button type="button" className="bk-btn is-ghost" onClick={() => setForm(null)} disabled={Boolean(working)}>
              {t("BACKUPS_PAGE.ACTIONS.CANCEL")}
            </button>
          </div>
          <div className="bk-form-status" role="status">
            {renderResult(formResult)}
            {formResult?.fingerprint && form.type === "sftp" && formResult.fingerprint !== form.hostFingerprint ? (
              <button type="button" className="bk-link" onClick={() => change("hostFingerprint", formResult.fingerprint)}>
                {t("BACKUPS_PAGE.LOCATIONS.PIN", { fingerprint: formResult.fingerprint })}
              </button>
            ) : null}
          </div>
        </div>
      </form>
    );
  }

  const usedPct = local ? formatPercent(Number(local.totalBytes) - Number(local.freeBytes), Number(local.totalBytes)) : 0;

  return (
    <div className="bk-locations">
      <section className="bk-section" aria-labelledby={`${uid}-local`}>
        <div className="bk-section-head">
          <h2 id={`${uid}-local`}>{t("BACKUPS_PAGE.LOCATIONS.LOCAL_TITLE")}</h2>
          <span>{t("BACKUPS_PAGE.LOCATIONS.LOCAL_HINT")}</span>
        </div>
        <div className="bk-card bk-loc-local">
          <span className="bk-loc-icon" aria-hidden="true">
            <HardDrive2LineIcon size={20} />
          </span>
          <div className="bk-loc-local-copy">
            <div className="bk-row-title">
              <strong>{t("BACKUPS_PAGE.LOCATIONS.LOCAL_NAME")}</strong>
              <em className="bk-loc-type is-local">{t("BACKUPS_PAGE.LOCATIONS.ALWAYS_ON")}</em>
            </div>
            <code className="bk-loc-path">{local?.path || "—"}</code>
            {local && Number.isFinite(local.freeBytes) && local.freeBytes !== null ? (
              <>
                <div className="bk-meter" role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={usedPct} aria-label={t("BACKUPS_PAGE.LOCATIONS.DISK_USED")}>
                  <i style={{ width: `${usedPct}%` }} className={usedPct > 90 ? "is-error" : usedPct > 75 ? "is-warn" : ""} />
                </div>
                <small className="bk-muted">{t("BACKUPS_PAGE.LOCATIONS.FREE", { free: formatFileSize(local.freeBytes), total: formatFileSize(local.totalBytes), used: formatFileSize(local.usedBytes) })}</small>
              </>
            ) : (
              <small className="bk-muted">{loaded ? t("BACKUPS_PAGE.LOCATIONS.FREE_UNKNOWN") : t("BACKUPS_PAGE.LOADING")}</small>
            )}
          </div>
        </div>
      </section>

      <section className="bk-section" aria-labelledby={`${uid}-remote`}>
        <div className="bk-section-head bk-section-head-actions">
          <div>
            <h2 id={`${uid}-remote`}>{t("BACKUPS_PAGE.LOCATIONS.REMOTE_TITLE")}</h2>
            <span>{t("BACKUPS_PAGE.LOCATIONS.REMOTE_HINT")}</span>
          </div>
          {!form ? (
            <button type="button" className="bk-btn is-small" onClick={() => openForm()} disabled={busy}>
              <AddLineIcon size={15} aria-hidden="true" />
              {t("BACKUPS_PAGE.LOCATIONS.ADD")}
            </button>
          ) : null}
        </div>

        {form && !form.id ? renderForm() : null}

        {locations.length ? (
          <ul className="bk-list bk-loc-list">
            {locations.map((location) => {
              const Icon = TYPE_ICONS[location.type] || CloudLineIcon;
              const enabled = location.enabled !== false;
              const result = rowResults[location.id];
              const last = location.last;
              return (
                <li key={location.id} className={`bk-row bk-loc-row${enabled ? "" : " is-off"}`}>
                  <div className="bk-row-main">
                    <span className="bk-loc-icon" aria-hidden="true">
                      <Icon size={18} />
                    </span>
                    <div className="bk-row-copy">
                      <div className="bk-row-title">
                        <span className="bk-name">{location.name}</span>
                        <LocationTypeChip type={location.type} />
                        {!enabled ? <em className="bk-loc-type is-off">{t("BACKUPS_PAGE.LOCATIONS.PAUSED")}</em> : null}
                      </div>
                      <div className="bk-row-meta">
                        <code className="bk-loc-target" title={locationTarget(location)}>{locationTarget(location)}</code>
                        <span>{location.retention?.keepLast || location.retention?.keepDays ? t("BACKUPS_PAGE.LOCATIONS.KEEPS", { rule: [location.retention.keepLast ? t("BACKUPS_PAGE.LOCATIONS.KEEP_LAST_SHORT", { count: location.retention.keepLast }) : null, location.retention.keepDays ? t("BACKUPS_PAGE.LOCATIONS.KEEP_DAYS_SHORT", { count: location.retention.keepDays }) : null].filter(Boolean).join(", ") }) : t("BACKUPS_PAGE.LOCATIONS.KEEPS_ALL")}</span>
                      </div>
                      <div className="bk-loc-status" role="status">
                        {working === `test-${location.id}` ? (
                          <span className="bk-muted"><span className="bk-spinner" aria-hidden="true" /> {t("BACKUPS_PAGE.DESTINATION.TESTING")}</span>
                        ) : result ? (
                          renderResult(result)
                        ) : last ? (
                          <span className={last.ok ? "is-ok" : "is-error"} title={last.error || undefined}>
                            {last.ok ? <CheckboxCircleFillIcon size={14} aria-hidden="true" /> : <ErrorWarningFillIcon size={14} aria-hidden="true" />}
                            {last.ok ? t("BACKUPS_PAGE.LOCATIONS.LAST_OK", { date: formatWhen(last.at) }) : t("BACKUPS_PAGE.LOCATIONS.LAST_FAILED", { date: formatWhen(last.at), error: last.error || "" })}
                          </span>
                        ) : (
                          <span className="bk-muted">{t("BACKUPS_PAGE.LOCATIONS.NO_COPIES")}</span>
                        )}
                      </div>
                    </div>
                    <div className="bk-row-actions bk-loc-actions">
                      <button type="button" role="switch" aria-checked={enabled} aria-label={t("BACKUPS_PAGE.LOCATIONS.ENABLED_LABEL", { name: location.name })} title={enabled ? t("BACKUPS_PAGE.LOCATIONS.ON") : t("BACKUPS_PAGE.LOCATIONS.OFF")} className={`bk-switch${enabled ? " is-on" : ""}`} onClick={() => toggleEnabled(location)} disabled={busy}>
                        <i aria-hidden="true" />
                      </button>
                      <button type="button" className="bk-btn is-small" onClick={() => testSaved(location)} disabled={busy}>
                        <PulseLineIcon size={15} aria-hidden="true" />
                        <span>{t("BACKUPS_PAGE.LOCATIONS.TEST_SHORT")}</span>
                      </button>
                      <button type="button" className="bk-btn is-small is-icon" onClick={() => openForm(location)} disabled={busy} aria-label={t("BACKUPS_PAGE.LOCATIONS.EDIT_LABEL", { name: location.name })} title={t("BACKUPS_PAGE.LOCATIONS.EDIT")}>
                        <Edit2LineIcon size={15} aria-hidden="true" />
                      </button>
                      <button type="button" className="bk-btn is-small is-icon is-danger" onClick={() => setConfirmDelete(location.id)} disabled={busy} aria-label={t("BACKUPS_PAGE.LOCATIONS.DELETE_LABEL", { name: location.name })} title={t("BACKUPS_PAGE.ACTIONS.DELETE")}>
                        <DeleteBinLineIcon size={15} aria-hidden="true" />
                      </button>
                    </div>
                  </div>
                  {confirmDelete === location.id ? (
                    <div className="bk-confirm" role="alertdialog" aria-label={t("BACKUPS_PAGE.LOCATIONS.DELETE_TITLE", { name: location.name })}>
                      <div className="bk-confirm-copy">
                        <strong>{t("BACKUPS_PAGE.LOCATIONS.DELETE_TITLE", { name: location.name })}</strong>
                        <span>{t("BACKUPS_PAGE.LOCATIONS.DELETE_BODY")}</span>
                      </div>
                      <div className="bk-actions">
                        <button type="button" className="bk-btn" autoFocus onClick={() => setConfirmDelete(null)}>
                          {t("BACKUPS_PAGE.ACTIONS.CANCEL")}
                        </button>
                        <button type="button" className="bk-btn is-danger-solid" onClick={() => remove(location)} disabled={Boolean(working)}>
                          {t("BACKUPS_PAGE.LOCATIONS.DELETE_YES")}
                        </button>
                      </div>
                    </div>
                  ) : null}
                  {form?.id === location.id ? <div className="bk-loc-edit">{renderForm()}</div> : null}
                </li>
              );
            })}
          </ul>
        ) : !form ? (
          <div className="bk-empty bk-loc-empty">
            <FolderSharedLineIcon size={26} aria-hidden="true" />
            <strong>{t("BACKUPS_PAGE.LOCATIONS.EMPTY_TITLE")}</strong>
            <span>{t("BACKUPS_PAGE.LOCATIONS.EMPTY_BODY")}</span>
            <button type="button" className="bk-btn is-primary is-small" onClick={() => openForm()} disabled={busy}>
              <AddLineIcon size={15} aria-hidden="true" />
              {t("BACKUPS_PAGE.LOCATIONS.ADD")}
            </button>
          </div>
        ) : null}
      </section>
    </div>
  );
}

export default BackupLocations;
