import { Fragment, useEffect, useId, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import AddLineIcon from "remixicon-react/AddLineIcon";
import ArchiveDrawerFillIcon from "remixicon-react/ArchiveDrawerFillIcon";
import CheckboxCircleFillIcon from "remixicon-react/CheckboxCircleFillIcon";
import CloseLineIcon from "remixicon-react/CloseLineIcon";
import DeleteBinLineIcon from "remixicon-react/DeleteBinLineIcon";
import DownloadCloud2LineIcon from "remixicon-react/DownloadCloud2LineIcon";
import ErrorWarningFillIcon from "remixicon-react/ErrorWarningFillIcon";
import EyeFillIcon from "remixicon-react/EyeFillIcon";
import EyeOffFillIcon from "remixicon-react/EyeOffFillIcon";
import PulseLineIcon from "remixicon-react/PulseLineIcon";
import RefreshLineIcon from "remixicon-react/RefreshLineIcon";
import UploadCloud2LineIcon from "remixicon-react/UploadCloud2LineIcon";
import axios from "../../../lib/axios_instance";
import { formatDate as formatLocaleDate } from "../../../lib/format-date";
import {
  EMPTY_DESTINATION,
  ageInDays,
  destinationProblems,
  formatFileSize,
  isDestinationDirty,
  normalizeDestination,
  sortNewestFirst,
  summarizeBackups,
} from "../../../lib/backups-view";
import "../../css/settings/backups-page.css";

function getHeaders(contentType = "application/json") {
  return {
    Authorization: `Bearer ${localStorage.getItem("token")}`,
    "Content-Type": contentType,
  };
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

function StatusDot({ ok }) {
  return ok ? <CheckboxCircleFillIcon size={14} aria-hidden="true" /> : <ErrorWarningFillIcon size={14} aria-hidden="true" />;
}

function SecretInput({ id, value, onChange, placeholder, label, describedBy }) {
  const { t } = useTranslation();
  const [shown, setShown] = useState(false);
  return (
    <span className="bk-secret">
      <input
        id={id}
        type={shown ? "text" : "password"}
        value={value}
        onChange={onChange}
        placeholder={placeholder}
        autoComplete="off"
        spellCheck={false}
        aria-label={label}
        aria-describedby={describedBy}
      />
      <button type="button" onClick={() => setShown(!shown)} aria-pressed={shown} aria-label={shown ? t("BACKUPS_PAGE.FORM.HIDE") : t("BACKUPS_PAGE.FORM.REVEAL")} title={shown ? t("BACKUPS_PAGE.FORM.HIDE") : t("BACKUPS_PAGE.FORM.REVEAL")}>
        {shown ? <EyeOffFillIcon size={16} aria-hidden="true" /> : <EyeFillIcon size={16} aria-hidden="true" />}
      </button>
    </span>
  );
}

function BackupPage() {
  const { t } = useTranslation();
  const uid = useId();
  const fileInputRef = useRef(null);
  const savedDestinationRef = useRef(EMPTY_DESTINATION);
  const [tables, setTables] = useState([]);
  const [files, setFiles] = useState([]);
  const [loaded, setLoaded] = useState(false);
  const [message, setMessage] = useState(null);
  const [busyAction, setBusyAction] = useState("");
  const [uploadProgress, setUploadProgress] = useState(0);
  const [pending, setPending] = useState(null);
  const [destination, setDestination] = useState(EMPTY_DESTINATION);
  const [savedDestination, setSavedDestination] = useState(EMPTY_DESTINATION);
  const [destinationResult, setDestinationResult] = useState(null);

  const sortedFiles = useMemo(() => sortNewestFirst(files), [files]);
  const summary = useMemo(() => summarizeBackups(files, tables), [files, tables]);
  const problems = destinationProblems(destination);
  const dirty = isDestinationDirty(destination, savedDestination);
  const latestAge = ageInDays(summary.latest?.datecreated);
  const lastCopy = sortedFiles.find((file) => file.offbox);
  const kindLabel = (kind) => t(`BACKUPS_PAGE.DESTINATION.KIND_${String(kind || "local").toUpperCase()}`);

  async function fetchData() {
    try {
      const [tableResponse, fileResponse, configResponse] = await Promise.all([
        axios.get("/api/getBackupTables", { headers: getHeaders() }),
        axios.get("/backup/files", { headers: getHeaders() }),
        axios.get("/api/getconfig", { headers: getHeaders() }).catch(() => ({ data: {} })),
      ]);
      setTables(tableResponse.data || []);
      setFiles(fileResponse.data || []);
      const dest = normalizeDestination(configResponse.data?.settings?.BackupDestination);
      setSavedDestination(dest);
      setDestination((current) => (isDestinationDirty(current, savedDestinationRef.current) ? current : dest));
      savedDestinationRef.current = dest;
    } catch (error) {
      setMessage({ type: "danger", text: errorText(error, t("BACKUPS_PAGE.MESSAGES.LOAD_FAILED")) });
    } finally {
      setLoaded(true);
    }
  }

  useEffect(() => {
    fetchData();
    const intervalId = setInterval(fetchData, 60000 * 5);
    return () => clearInterval(intervalId);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- fetchData only uses setters and refs
  }, []);

  async function toggleTable(table) {
    try {
      const response = await axios.post("/api/setExcludedBackupTable", { table }, { headers: getHeaders() });
      setTables(response.data || []);
    } catch (error) {
      setMessage({ type: "danger", text: errorText(error, t("BACKUPS_PAGE.MESSAGES.TABLE_FAILED")) });
    }
  }

  async function createBackup() {
    try {
      setBusyAction("create");
      setMessage(null);
      await axios.get("/backup/beginBackup", { headers: getHeaders() });
      await fetchData();
      setMessage({ type: "success", text: t("BACKUPS_PAGE.MESSAGES.CREATED") });
    } catch (error) {
      setMessage({ type: "danger", text: errorText(error, t("BACKUPS_PAGE.MESSAGES.CREATE_FAILED")) });
    } finally {
      setBusyAction("");
    }
  }

  async function downloadBackup(filename) {
    try {
      setBusyAction(`download-${filename}`);
      const response = await axios.get(`/backup/files/${encodeURIComponent(filename)}/ticket`, { headers: getHeaders() });
      const link = document.createElement("a");
      link.href = response.data.url;
      link.setAttribute("download", filename);
      document.body.appendChild(link);
      link.click();
      link.parentNode.removeChild(link);
    } catch (error) {
      setMessage({ type: "danger", text: errorText(error, t("BACKUPS_PAGE.MESSAGES.DOWNLOAD_FAILED")) });
    } finally {
      setBusyAction("");
    }
  }

  async function restoreBackup(filename) {
    try {
      setBusyAction(`restore-${filename}`);
      setPending(null);
      const response = await axios.get(`/backup/restore/${encodeURIComponent(filename)}`, { headers: getHeaders() });
      localStorage.removeItem("config");
      localStorage.removeItem("PREF_ACTIVITY_libraryFilters");
      window.dispatchEvent(new Event("jellyglance-config-updated"));
      window.dispatchEvent(new CustomEvent("jellyglance-backup-restored", { detail: response.data }));
      setMessage({ type: "success", text: response.data?.message || t("BACKUPS_PAGE.MESSAGES.RESTORED") });
      await fetchData();
    } catch (error) {
      setMessage({ type: "danger", text: errorText(error, t("BACKUPS_PAGE.MESSAGES.RESTORE_FAILED")) });
    } finally {
      setBusyAction("");
    }
  }

  async function deleteBackup(filename) {
    try {
      setBusyAction(`delete-${filename}`);
      setPending(null);
      await axios.delete(`/backup/files/${encodeURIComponent(filename)}`, { headers: getHeaders() });
      setMessage({ type: "success", text: t("BACKUPS_PAGE.MESSAGES.DELETED", { name: filename }) });
      await fetchData();
    } catch (error) {
      setMessage({ type: "danger", text: errorText(error, t("BACKUPS_PAGE.MESSAGES.DELETE_FAILED")) });
    } finally {
      setBusyAction("");
    }
  }

  async function uploadBackup(event) {
    const file = event.target.files?.[0];
    if (!file) return;
    const formData = new FormData();
    formData.append("file", file);
    try {
      setBusyAction("upload");
      setUploadProgress(0);
      await axios.post("/backup/upload", formData, {
        headers: { Authorization: `Bearer ${localStorage.getItem("token")}` },
        timeout: 0,
        onUploadProgress: (progressEvent) => {
          if (progressEvent.total) setUploadProgress(Math.round((progressEvent.loaded / progressEvent.total) * 100));
        },
      });
      setMessage({ type: "success", text: t("BACKUPS_PAGE.MESSAGES.UPLOADED", { name: file.name }) });
      await fetchData();
    } catch (error) {
      setMessage({ type: "danger", text: errorText(error, t("BACKUPS_PAGE.MESSAGES.UPLOAD_FAILED")) });
    } finally {
      setBusyAction("");
      setUploadProgress(0);
      if (fileInputRef.current) fileInputRef.current.value = "";
    }
  }

  function changeDestination(field, value) {
    setDestination((current) => ({ ...current, [field]: value }));
    setDestinationResult(null);
  }

  async function saveDestination(event) {
    event?.preventDefault();
    if (problems.length) return;
    try {
      setBusyAction("save-destination");
      await axios.post("/api/setBackupDestination", destination, { headers: getHeaders() });
      savedDestinationRef.current = normalizeDestination(destination);
      setSavedDestination(normalizeDestination(destination));
      setDestinationResult({ ok: true, message: t("BACKUPS_PAGE.DESTINATION.SAVED") });
    } catch (error) {
      setDestinationResult({ ok: false, message: errorText(error, t("BACKUPS_PAGE.DESTINATION.SAVE_FAILED")) });
    } finally {
      setBusyAction("");
    }
  }

  async function testDestination() {
    if (problems.length) return;
    try {
      setBusyAction("test-destination");
      setDestinationResult(null);
      const response = await axios.post("/api/testBackupDestination", destination, { headers: getHeaders() });
      setDestinationResult({ ok: Boolean(response.data?.ok), message: response.data?.message || "" });
    } catch (error) {
      setDestinationResult({ ok: false, message: errorText(error, t("BACKUPS_PAGE.DESTINATION.TEST_FAILED")) });
    } finally {
      setBusyAction("");
    }
  }

  const kind = destination.kind;
  const isS3 = kind === "s3";
  const busy = Boolean(busyAction);

  function renderConfirm(file) {
    const action = pending.action;
    return (
      <tr className="bk-confirm-row">
        <td colSpan={6}>
          <div className="bk-confirm" role="alertdialog" aria-label={t(`BACKUPS_PAGE.CONFIRM.${action === "restore" ? "RESTORE_TITLE" : "DELETE_TITLE"}`, { name: file.name })}>
            <div>
              <strong>{t(`BACKUPS_PAGE.CONFIRM.${action === "restore" ? "RESTORE_TITLE" : "DELETE_TITLE"}`, { name: file.name })}</strong>
              <span>{t(`BACKUPS_PAGE.CONFIRM.${action === "restore" ? "RESTORE_BODY" : "DELETE_BODY"}`)}</span>
            </div>
            <div className="bk-actions">
              <button type="button" className="bk-btn" autoFocus onClick={() => setPending(null)}>
                {t("BACKUPS_PAGE.ACTIONS.CANCEL")}
              </button>
              <button type="button" className="bk-btn is-danger-solid" onClick={() => (action === "restore" ? restoreBackup(file.name) : deleteBackup(file.name))}>
                {t(`BACKUPS_PAGE.CONFIRM.${action === "restore" ? "RESTORE_YES" : "DELETE_YES"}`)}
              </button>
            </div>
          </div>
        </td>
      </tr>
    );
  }

  return (
    <div className="backup-page bk-page">
      <header className="bk-head">
        <div className="bk-head-copy">
          <p>{t("BACKUPS_PAGE.EYEBROW")}</p>
          <h1>{t("BACKUPS_PAGE.TITLE")}</h1>
          <span>{t("BACKUPS_PAGE.SUBTITLE")}</span>
        </div>
        <div className="bk-head-actions">
          <button type="button" className="bk-btn is-primary" onClick={createBackup} disabled={busy}>
            {busyAction === "create" ? <span className="bk-spinner" aria-hidden="true" /> : <AddLineIcon size={15} aria-hidden="true" />}
            {busyAction === "create" ? t("BACKUPS_PAGE.ACTIONS.CREATING") : t("BACKUPS_PAGE.ACTIONS.CREATE")}
          </button>
          <label className={`bk-btn${busy ? " is-disabled" : ""}`}>
            {busyAction === "upload" ? <span className="bk-spinner" aria-hidden="true" /> : <UploadCloud2LineIcon size={15} aria-hidden="true" />}
            {busyAction === "upload" ? t("BACKUPS_PAGE.ACTIONS.UPLOADING", { percent: uploadProgress }) : t("BACKUPS_PAGE.ACTIONS.UPLOAD")}
            <input ref={fileInputRef} type="file" accept=".json,application/json" onChange={uploadBackup} disabled={busy} />
          </label>
        </div>
      </header>

      {message ? (
        <div className={`bk-notice is-${message.type}`} role={message.type === "danger" ? "alert" : "status"}>
          <span>{message.text}</span>
          <button type="button" onClick={() => setMessage(null)} aria-label={t("BACKUPS_PAGE.ACTIONS.DISMISS")}>
            <CloseLineIcon size={16} aria-hidden="true" />
          </button>
        </div>
      ) : null}

      <ul className="bk-stats" aria-label={t("BACKUPS_PAGE.STATS.LABEL")}>
        <li>
          <span>{t("BACKUPS_PAGE.STATS.LATEST")}</span>
          <strong>{summary.latest ? formatWhen(summary.latest.datecreated) : t("BACKUPS_PAGE.STATS.NONE")}</strong>
          <small className={latestAge !== null && latestAge > 7 ? "is-warn" : ""}>
            {summary.latest ? (latestAge !== null && latestAge > 7 ? t("BACKUPS_PAGE.STATS.OLD", { days: latestAge }) : summary.latest.name) : t("BACKUPS_PAGE.STATS.NONE_HELP")}
          </small>
        </li>
        <li>
          <span>{t("BACKUPS_PAGE.STATS.FILES")}</span>
          <strong>{summary.count}</strong>
          <small>{t("BACKUPS_PAGE.STATS.STORED", { size: formatFileSize(summary.totalSize) })}</small>
        </li>
        <li>
          <span>{t("BACKUPS_PAGE.STATS.OFFBOX")}</span>
          <strong>{kindLabel(savedDestination.kind)}</strong>
          <small className={lastCopy && !lastCopy.offbox.ok ? "is-error" : ""}>
            {savedDestination.kind === "local"
              ? t("BACKUPS_PAGE.STATS.OFFBOX_LOCAL")
              : lastCopy
                ? lastCopy.offbox.ok
                  ? t("BACKUPS_PAGE.STATS.OFFBOX_OK", { date: formatWhen(lastCopy.offbox.at) })
                  : t("BACKUPS_PAGE.STATS.OFFBOX_FAILED")
                : t("BACKUPS_PAGE.STATS.OFFBOX_NONE")}
          </small>
        </li>
        <li>
          <span>{t("BACKUPS_PAGE.STATS.COVERAGE")}</span>
          <strong>
            {summary.tablesIncluded}/{summary.tablesTotal}
          </strong>
          <small>{t("BACKUPS_PAGE.STATS.TABLES")}</small>
        </li>
      </ul>

      <section className="bk-section" aria-labelledby={`${uid}-files`}>
        <div className="bk-section-head">
          <h2 id={`${uid}-files`}>{t("BACKUPS_PAGE.FILES.TITLE")}</h2>
          <span>{t("BACKUPS_PAGE.FILES.COUNT", { count: files.length })}</span>
        </div>
        {sortedFiles.length ? (
          <div className="bk-card">
            <table className="bk-table bk-files-table">
              <thead>
                <tr>
                  <th scope="col">{t("BACKUPS_PAGE.FILES.NAME")}</th>
                  <th scope="col">{t("BACKUPS_PAGE.FILES.CREATED")}</th>
                  <th scope="col">{t("BACKUPS_PAGE.FILES.SIZE")}</th>
                  <th scope="col">{t("BACKUPS_PAGE.FILES.TABLES")}</th>
                  <th scope="col">{t("BACKUPS_PAGE.FILES.OFFBOX")}</th>
                  <th scope="col">
                    <span className="bk-sr">{t("BACKUPS_PAGE.FILES.ACTIONS")}</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {sortedFiles.flatMap((file) => {
                  const rows = [
                    <tr key={file.name} className={pending?.name === file.name ? "is-pending" : ""}>
                      <td data-label={t("BACKUPS_PAGE.FILES.NAME")} className="bk-name">
                        <ArchiveDrawerFillIcon size={16} aria-hidden="true" />
                        <span title={file.name}>{file.name}</span>
                        <em className="bk-type">{t(`BACKUPS_PAGE.TYPES.${String(file.type || "json").toUpperCase()}`)}</em>
                      </td>
                      <td data-label={t("BACKUPS_PAGE.FILES.CREATED")}>{formatWhen(file.datecreated)}</td>
                      <td data-label={t("BACKUPS_PAGE.FILES.SIZE")}>{formatFileSize(file.size)}</td>
                      <td data-label={t("BACKUPS_PAGE.FILES.TABLES")}>{file.tables ?? "—"}</td>
                      <td data-label={t("BACKUPS_PAGE.FILES.OFFBOX")}>
                        {file.offbox ? (
                          <span className={`bk-copy ${file.offbox.ok ? "is-ok" : "is-error"}`} title={file.offbox.error || formatWhen(file.offbox.at)}>
                            <StatusDot ok={file.offbox.ok} />
                            {file.offbox.ok ? t("BACKUPS_PAGE.FILES.COPIED") : t("BACKUPS_PAGE.FILES.COPY_FAILED")}
                          </span>
                        ) : (
                          <span className="bk-muted">{t("BACKUPS_PAGE.FILES.NOT_COPIED")}</span>
                        )}
                      </td>
                      <td className="bk-row-actions">
                        <button type="button" className="bk-btn is-small" onClick={() => downloadBackup(file.name)} disabled={busy} aria-label={`${t("BACKUPS_PAGE.ACTIONS.DOWNLOAD")} ${file.name}`} title={t("BACKUPS_PAGE.ACTIONS.DOWNLOAD")}>
                          {busyAction === `download-${file.name}` ? <span className="bk-spinner" aria-hidden="true" /> : <DownloadCloud2LineIcon size={15} aria-hidden="true" />}
                          <span>{t("BACKUPS_PAGE.ACTIONS.DOWNLOAD")}</span>
                        </button>
                        <button type="button" className="bk-btn is-small" onClick={() => setPending({ action: "restore", name: file.name })} disabled={busy} aria-label={`${t("BACKUPS_PAGE.ACTIONS.RESTORE")} ${file.name}`} title={t("BACKUPS_PAGE.ACTIONS.RESTORE")}>
                          {busyAction === `restore-${file.name}` ? <span className="bk-spinner" aria-hidden="true" /> : <RefreshLineIcon size={15} aria-hidden="true" />}
                          <span>{t("BACKUPS_PAGE.ACTIONS.RESTORE")}</span>
                        </button>
                        <button type="button" className="bk-btn is-small is-icon is-danger" onClick={() => setPending({ action: "delete", name: file.name })} disabled={busy} aria-label={`${t("BACKUPS_PAGE.ACTIONS.DELETE")} ${file.name}`} title={t("BACKUPS_PAGE.ACTIONS.DELETE")}>
                          {busyAction === `delete-${file.name}` ? <span className="bk-spinner" aria-hidden="true" /> : <DeleteBinLineIcon size={15} aria-hidden="true" />}
                        </button>
                      </td>
                    </tr>,
                  ];
                  if (pending?.name === file.name) rows.push(<Fragment key={`${file.name}-confirm`}>{renderConfirm(file)}</Fragment>);
                  return rows;
                })}
              </tbody>
            </table>
          </div>
        ) : loaded ? (
          <div className="bk-empty">
            <ArchiveDrawerFillIcon size={26} aria-hidden="true" />
            <strong>{t("BACKUPS_PAGE.FILES.EMPTY_TITLE")}</strong>
            <span>{t("BACKUPS_PAGE.FILES.EMPTY_BODY")}</span>
          </div>
        ) : (
          <div className="bk-card bk-skeleton" role="status" aria-busy="true">
            <span className="bk-sr">{t("BACKUPS_PAGE.LOADING")}</span>
            {[0, 1, 2].map((index) => (
              <i key={index} aria-hidden="true" />
            ))}
          </div>
        )}
      </section>

      <section className="bk-section" aria-labelledby={`${uid}-offbox`}>
        <div className="bk-section-head">
          <h2 id={`${uid}-offbox`}>{t("BACKUPS_PAGE.DESTINATION.TITLE")}</h2>
          <span>{t("BACKUPS_PAGE.DESTINATION.HINT")}</span>
        </div>
        <form className="bk-card bk-destination" onSubmit={saveDestination} noValidate>
          <div className="bk-kinds" role="radiogroup" aria-label={t("BACKUPS_PAGE.DESTINATION.KIND_LABEL")}>
            {["local", "webdav", "s3"].map((option) => (
              <button
                type="button"
                key={option}
                role="radio"
                aria-checked={kind === option}
                className={kind === option ? "is-active" : ""}
                onClick={() => changeDestination("kind", option)}
              >
                {kindLabel(option)}
              </button>
            ))}
          </div>

          {kind === "local" ? (
            <p className="bk-local-note">{t("BACKUPS_PAGE.DESTINATION.LOCAL_HELP")}</p>
          ) : (
            <div className="bk-fields">
              <div className="bk-field bk-field-wide">
                <label htmlFor={`${uid}-url`}>{isS3 ? t("BACKUPS_PAGE.FORM.ENDPOINT") : t("BACKUPS_PAGE.FORM.URL")}</label>
                <input
                  id={`${uid}-url`}
                  value={destination.url}
                  onChange={(event) => changeDestination("url", event.target.value)}
                  placeholder={isS3 ? "https://s3.amazonaws.com" : "https://files.example/backups"}
                  inputMode="url"
                  autoCapitalize="off"
                  spellCheck={false}
                  aria-invalid={problems.includes("url") && Boolean(destination.url)}
                  aria-describedby={`${uid}-url-help`}
                />
                <small id={`${uid}-url-help`} className={problems.includes("url") && destination.url ? "is-error" : ""}>
                  {problems.includes("url") && destination.url ? t("BACKUPS_PAGE.FORM.URL_ERROR") : isS3 ? t("BACKUPS_PAGE.FORM.ENDPOINT_HELP") : t("BACKUPS_PAGE.FORM.URL_HELP")}
                </small>
              </div>
              {isS3 ? (
                <>
                  <div className="bk-field">
                    <label htmlFor={`${uid}-bucket`}>{t("BACKUPS_PAGE.FORM.BUCKET")}</label>
                    <input id={`${uid}-bucket`} value={destination.bucket} onChange={(event) => changeDestination("bucket", event.target.value)} placeholder="jellyglance-backups" spellCheck={false} autoCapitalize="off" />
                  </div>
                  <div className="bk-field">
                    <label htmlFor={`${uid}-region`}>{t("BACKUPS_PAGE.FORM.REGION")}</label>
                    <input id={`${uid}-region`} value={destination.region} onChange={(event) => changeDestination("region", event.target.value)} placeholder="us-east-1" spellCheck={false} autoCapitalize="off" />
                  </div>
                  <div className="bk-field">
                    <label htmlFor={`${uid}-prefix`}>{t("BACKUPS_PAGE.FORM.PREFIX")}</label>
                    <input id={`${uid}-prefix`} value={destination.prefix} onChange={(event) => changeDestination("prefix", event.target.value)} placeholder="optional/folder" spellCheck={false} autoCapitalize="off" />
                  </div>
                </>
              ) : null}
              <div className="bk-field">
                <label htmlFor={`${uid}-user`}>{isS3 ? t("BACKUPS_PAGE.FORM.ACCESS_KEY") : t("BACKUPS_PAGE.FORM.USERNAME")}</label>
                <input
                  id={`${uid}-user`}
                  value={destination.username}
                  onChange={(event) => changeDestination("username", event.target.value)}
                  placeholder={isS3 ? t("BACKUPS_PAGE.FORM.ACCESS_KEY_PLACEHOLDER") : t("BACKUPS_PAGE.FORM.USERNAME_PLACEHOLDER")}
                  autoComplete="off"
                  spellCheck={false}
                  autoCapitalize="off"
                />
              </div>
              <div className="bk-field">
                <label htmlFor={`${uid}-secret`}>{isS3 ? t("BACKUPS_PAGE.FORM.SECRET_KEY") : t("BACKUPS_PAGE.FORM.PASSWORD")}</label>
                <SecretInput
                  id={`${uid}-secret`}
                  value={destination.secret}
                  onChange={(event) => changeDestination("secret", event.target.value)}
                  placeholder={isS3 ? t("BACKUPS_PAGE.FORM.SECRET_KEY_PLACEHOLDER") : t("BACKUPS_PAGE.FORM.PASSWORD_PLACEHOLDER")}
                  label={isS3 ? t("BACKUPS_PAGE.FORM.SECRET_KEY") : t("BACKUPS_PAGE.FORM.PASSWORD")}
                />
              </div>
            </div>
          )}

          <div className="bk-form-foot">
            <div className="bk-actions">
              <button type="submit" className="bk-btn is-primary" disabled={busy || !dirty || problems.length > 0}>
                {busyAction === "save-destination" ? <span className="bk-spinner" aria-hidden="true" /> : null}
                {t("BACKUPS_PAGE.DESTINATION.SAVE")}
              </button>
              {kind !== "local" ? (
                <button type="button" className="bk-btn" onClick={testDestination} disabled={busy || problems.length > 0}>
                  {busyAction === "test-destination" ? <span className="bk-spinner" aria-hidden="true" /> : <PulseLineIcon size={15} aria-hidden="true" />}
                  {busyAction === "test-destination" ? t("BACKUPS_PAGE.DESTINATION.TESTING") : t("BACKUPS_PAGE.DESTINATION.TEST")}
                </button>
              ) : null}
            </div>
            <div className="bk-form-status" role="status">
              {destinationResult ? (
                <span className={destinationResult.ok ? "is-ok" : "is-error"}>
                  <StatusDot ok={destinationResult.ok} />
                  {destinationResult.message}
                </span>
              ) : dirty ? (
                <span className="bk-muted">{t("BACKUPS_PAGE.DESTINATION.UNSAVED")}</span>
              ) : lastCopy && savedDestination.kind !== "local" ? (
                <span className={lastCopy.offbox.ok ? "is-ok" : "is-error"}>
                  <StatusDot ok={lastCopy.offbox.ok} />
                  {lastCopy.offbox.ok
                    ? t("BACKUPS_PAGE.DESTINATION.LAST_OK", { name: lastCopy.name, date: formatWhen(lastCopy.offbox.at) })
                    : t("BACKUPS_PAGE.DESTINATION.LAST_FAILED", { name: lastCopy.name, error: lastCopy.offbox.error || "" })}
                </span>
              ) : null}
            </div>
          </div>
        </form>
      </section>

      <section className="bk-section" aria-labelledby={`${uid}-coverage`}>
        <div className="bk-section-head">
          <h2 id={`${uid}-coverage`}>{t("BACKUPS_PAGE.COVERAGE.TITLE")}</h2>
          <span>{t("BACKUPS_PAGE.COVERAGE.COUNT", { included: summary.tablesIncluded, total: summary.tablesTotal })}</span>
        </div>
        <div className="bk-card">
          <table className="bk-table bk-coverage">
            <thead>
              <tr>
                <th scope="col">{t("BACKUPS_PAGE.COVERAGE.DATA")}</th>
                <th scope="col">{t("BACKUPS_PAGE.COVERAGE.TABLE")}</th>
                <th scope="col">{t("BACKUPS_PAGE.COVERAGE.IN_BACKUP")}</th>
              </tr>
            </thead>
            <tbody>
              {tables.map((table) => {
                const locked = table.value === "app_config";
                return (
                  <tr key={table.value}>
                    <td data-label={t("BACKUPS_PAGE.COVERAGE.DATA")}>{table.name}</td>
                    <td data-label={t("BACKUPS_PAGE.COVERAGE.TABLE")}>
                      <code>{table.value}</code>
                    </td>
                    <td className="bk-switch-cell">
                      <button
                        type="button"
                        role="switch"
                        aria-checked={!table.Excluded}
                        aria-label={`${table.name}: ${table.Excluded ? t("BACKUPS_PAGE.COVERAGE.EXCLUDED") : t("BACKUPS_PAGE.COVERAGE.INCLUDED")}`}
                        className={`bk-switch${table.Excluded ? "" : " is-on"}`}
                        onClick={() => toggleTable(table.value)}
                        disabled={locked}
                        title={locked ? t("BACKUPS_PAGE.COVERAGE.LOCKED") : undefined}
                      >
                        <i aria-hidden="true" />
                      </button>
                      <span className={table.Excluded ? "bk-muted" : ""}>{table.Excluded ? t("BACKUPS_PAGE.COVERAGE.EXCLUDED") : locked ? t("BACKUPS_PAGE.COVERAGE.ALWAYS") : t("BACKUPS_PAGE.COVERAGE.INCLUDED")}</span>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}

export default BackupPage;
