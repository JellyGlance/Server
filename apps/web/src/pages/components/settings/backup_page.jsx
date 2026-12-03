import { Fragment, useEffect, useId, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import AddLineIcon from "remixicon-react/AddLineIcon";
import ArchiveDrawerFillIcon from "remixicon-react/ArchiveDrawerFillIcon";
import ArrowDownSLineIcon from "remixicon-react/ArrowDownSLineIcon";
import CheckboxCircleFillIcon from "remixicon-react/CheckboxCircleFillIcon";
import CloseLineIcon from "remixicon-react/CloseLineIcon";
import DeleteBinLineIcon from "remixicon-react/DeleteBinLineIcon";
import Database2LineIcon from "remixicon-react/Database2LineIcon";
import DownloadCloud2LineIcon from "remixicon-react/DownloadCloud2LineIcon";
import ErrorWarningFillIcon from "remixicon-react/ErrorWarningFillIcon";
import FileCopyLineIcon from "remixicon-react/FileCopyLineIcon";
import FileTextLineIcon from "remixicon-react/FileTextLineIcon";
import FileZipLineIcon from "remixicon-react/FileZipLineIcon";
import InformationLineIcon from "remixicon-react/InformationLineIcon";
import More2LineIcon from "remixicon-react/More2LineIcon";
import EyeFillIcon from "remixicon-react/EyeFillIcon";
import EyeOffFillIcon from "remixicon-react/EyeOffFillIcon";
import PulseLineIcon from "remixicon-react/PulseLineIcon";
import RefreshLineIcon from "remixicon-react/RefreshLineIcon";
import UploadCloud2LineIcon from "remixicon-react/UploadCloud2LineIcon";
import axios from "../../../lib/axios_instance";
import { formatDate as formatLocaleDate } from "../../../lib/format-date";
import {
  BACKUP_TYPES,
  DEFAULT_RETENTION,
  EMPTY_DESTINATION,
  ageInDays,
  canConfirmFullRestore,
  canCopyOffbox,
  clampRetentionValue,
  compatItems,
  contentsOf,
  destinationProblems,
  isRetentionDirty,
  formatFileSize,
  isDestinationDirty,
  normalizeDestination,
  offboxStateOf,
  sortNewestFirst,
  splitSafety,
  summarizeBackups,
} from "../../../lib/backups-view";
import BackupSchedule from "./backup_schedule";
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
  const savedRetentionRef = useRef(DEFAULT_RETENTION);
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
  const [capabilities, setCapabilities] = useState(null);
  const [retention, setRetention] = useState(DEFAULT_RETENTION);
  const [savedRetention, setSavedRetention] = useState(DEFAULT_RETENTION);
  const [retentionResult, setRetentionResult] = useState(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [restoreCheck, setRestoreCheck] = useState(null);
  const [typed, setTyped] = useState("");
  const menuRef = useRef(null);
  const rowMenuRef = useRef(null);
  const [tab, setTab] = useState("files");
  const [rowMenu, setRowMenu] = useState(null);
  const [scheduleOverview, setScheduleOverview] = useState(null);

  const { backups: realFiles, safety: safetyFiles } = useMemo(() => splitSafety(files), [files]);
  const sortedFiles = useMemo(() => sortNewestFirst(realFiles), [realFiles]);
  const sortedSafety = useMemo(() => sortNewestFirst(safetyFiles), [safetyFiles]);
  const summary = useMemo(() => summarizeBackups(realFiles, tables), [realFiles, tables]);
  const problems = destinationProblems(destination);
  const dirty = isDestinationDirty(destination, savedDestination);
  const latestAge = ageInDays(summary.latest?.datecreated);
  const lastCopy = sortedFiles.find((file) => file.offbox);
  const dumpsAvailable = Boolean(capabilities?.full?.available);
  const retentionDirty = isRetentionDirty(retention, savedRetention);
  const kindLabel = (kind) => t(`BACKUPS_PAGE.DESTINATION.KIND_${String(kind || "local").toUpperCase()}`);

  async function fetchData() {
    try {
      const [tableResponse, fileResponse, configResponse, capabilityResponse, retentionResponse] = await Promise.all([
        axios.get("/api/getBackupTables", { headers: getHeaders() }),
        axios.get("/backup/files", { headers: getHeaders() }),
        axios.get("/api/getconfig", { headers: getHeaders() }).catch(() => ({ data: {} })),
        axios.get("/backup/capabilities", { headers: getHeaders() }).catch(() => ({ data: null })),
        axios.get("/backup/retention", { headers: getHeaders() }).catch(() => ({ data: null })),
      ]);
      setCapabilities(capabilityResponse.data);
      if (retentionResponse.data) {
        setSavedRetention(retentionResponse.data);
        setRetention((current) => (isRetentionDirty(current, savedRetentionRef.current) ? current : retentionResponse.data));
        savedRetentionRef.current = retentionResponse.data;
      }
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

  useEffect(() => {
    if (!menuOpen && !rowMenu) return undefined;
    const close = (event) => {
      if (event.type === "keydown" && event.key !== "Escape") return;
      if (event.type === "mousedown" && menuRef.current?.contains(event.target)) return;
      if (event.type === "mousedown" && rowMenuRef.current?.contains(event.target)) return;
      setMenuOpen(false);
      setRowMenu(null);
    };
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", close);
    return () => {
      document.removeEventListener("mousedown", close);
      document.removeEventListener("keydown", close);
    };
  }, [menuOpen, rowMenu]);

  async function toggleTable(table) {
    try {
      const response = await axios.post("/api/setExcludedBackupTable", { table }, { headers: getHeaders() });
      setTables(response.data || []);
    } catch (error) {
      setMessage({ type: "danger", text: errorText(error, t("BACKUPS_PAGE.MESSAGES.TABLE_FAILED")) });
    }
  }

  async function createBackup(type = "json") {
    if (busyAction) return;
    try {
      setMenuOpen(false);
      setBusyAction("create");
      setMessage(null);
      await axios.get("/backup/beginBackup", { headers: getHeaders(), params: { type }, timeout: 0 });
      await fetchData();
      setMessage({ type: "success", text: t("BACKUPS_PAGE.MESSAGES.CREATED_TYPE", { type: t(`BACKUPS_PAGE.TYPES.${type.toUpperCase()}_TITLE`) }) });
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

  function askRestore(file) {
    setTyped("");
    setRestoreCheck(null);
    if (file.type !== "json") {
      setPending({ action: "restore-full", name: file.name });
      axios
        .get(`/backup/files/${encodeURIComponent(file.name)}/inspect`, { headers: getHeaders(), timeout: 120000 })
        .then((response) => setRestoreCheck(response.data))
        .catch((error) => setRestoreCheck({ error: errorText(error, t("BACKUPS_PAGE.MESSAGES.INSPECT_FAILED")) }));
    } else {
      setPending({ action: "restore", name: file.name });
    }
  }

  async function restoreFullBackup(filename) {
    try {
      setBusyAction(`restore-${filename}`);
      setPending(null);
      const response = await axios.post(`/backup/restore-full/${encodeURIComponent(filename)}`, { confirm: "RESTORE" }, { headers: getHeaders(), timeout: 0 });
      localStorage.removeItem("config");
      localStorage.removeItem("PREF_ACTIVITY_libraryFilters");
      window.dispatchEvent(new Event("jellyglance-config-updated"));
      window.dispatchEvent(new CustomEvent("jellyglance-backup-restored", { detail: response.data }));
      setMessage({ type: "success", text: t("BACKUPS_PAGE.MESSAGES.FULL_RESTORED", { name: response.data?.safetyCopy || "" }) });
      await fetchData();
    } catch (error) {
      const data = error?.response?.data;
      const reason = typeof data === "string" ? data : data?.error;
      const safety = data?.safetyCopy ? ` ${t("BACKUPS_PAGE.MESSAGES.SAFETY_KEPT", { name: data.safetyCopy })}` : "";
      setMessage({ type: "danger", text: `${reason || t("BACKUPS_PAGE.MESSAGES.RESTORE_FAILED")}${safety}` });
    } finally {
      setBusyAction("");
    }
  }

  async function copyOffbox(filename) {
    try {
      setBusyAction(`offbox-${filename}`);
      await axios.post(`/backup/files/${encodeURIComponent(filename)}/offbox`, {}, { headers: getHeaders(), timeout: 0 });
      setMessage({ type: "success", text: t("BACKUPS_PAGE.MESSAGES.COPIED_OFFBOX", { name: filename }) });
    } catch (error) {
      setMessage({ type: "danger", text: errorText(error, t("BACKUPS_PAGE.MESSAGES.COPY_FAILED")) });
    } finally {
      await fetchData();
      setBusyAction("");
    }
  }

  function changeRetention(type, field, value) {
    setRetention((current) => ({ ...current, [type]: { ...current[type], [field]: value === "" ? "" : clampRetentionValue(value, field === "keepDays" ? 3650 : 365) } }));
    setRetentionResult(null);
  }

  async function saveRetention(event) {
    event?.preventDefault();
    try {
      setBusyAction("save-retention");
      const body = Object.fromEntries(Object.entries(retention).map(([type, rule]) => [type, { keepLast: clampRetentionValue(rule.keepLast, 365), keepDays: clampRetentionValue(rule.keepDays, 3650) }]));
      const response = await axios.post("/backup/retention", body, { headers: getHeaders() });
      setRetention(response.data);
      setSavedRetention(response.data);
      savedRetentionRef.current = response.data;
      setRetentionResult({ ok: true, message: t("BACKUPS_PAGE.RETENTION.SAVED") });
    } catch (error) {
      setRetentionResult({ ok: false, message: errorText(error, t("BACKUPS_PAGE.RETENTION.SAVE_FAILED")) });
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

  function renderFullRestoreConfirm(file) {
    const items = compatItems(restoreCheck?.compat);
    const info = restoreCheck?.info;
    const allowed = canConfirmFullRestore(typed, restoreCheck?.compat);
    return (
      <div className="bk-confirm bk-confirm-full" role="alertdialog" aria-label={t("BACKUPS_PAGE.CONFIRM.FULL_TITLE", { name: file.name })}>
            <div className="bk-confirm-copy">
              <strong>{t("BACKUPS_PAGE.CONFIRM.FULL_TITLE", { name: file.name })}</strong>
              <span>{t("BACKUPS_PAGE.CONFIRM.FULL_BODY")}</span>
              {!restoreCheck ? (
                <span className="bk-muted">{t("BACKUPS_PAGE.CONFIRM.CHECKING")}</span>
              ) : restoreCheck.error ? (
                <span className="is-error">{restoreCheck.error}</span>
              ) : (
                <>
                  <dl className="bk-facts">
                    <div>
                      <dt>{t("BACKUPS_PAGE.CONFIRM.MADE_WITH")}</dt>
                      <dd>
                        {info?.ok ? t("BACKUPS_PAGE.CONFIRM.VERSIONS", { server: info.serverVersion || "?", dump: info.pgDumpVersion || "?" }) : "—"}
                      </dd>
                    </div>
                    <div>
                      <dt>{t("BACKUPS_PAGE.CONFIRM.THIS_SERVER")}</dt>
                      <dd>{t("BACKUPS_PAGE.CONFIRM.THIS_VERSIONS", { server: restoreCheck.capabilities?.server || "?", restore: restoreCheck.capabilities?.pgRestore || "?" })}</dd>
                    </div>
                    <div>
                      <dt>{t("BACKUPS_PAGE.CONFIRM.CONTAINS")}</dt>
                      <dd>
                        {info?.ok
                          ? t(info.kind === "zip" ? "BACKUPS_PAGE.CONFIRM.CONTAINS_ZIP" : "BACKUPS_PAGE.CONFIRM.CONTAINS_VALUE", {
                              tables: info.tables ?? "?",
                              migrations: Array.isArray(info.migrations) ? info.migrations.length : (info.migrationsCount ?? "?"),
                              app: info.appVersion || "?",
                            })
                          : "—"}
                      </dd>
                    </div>
                  </dl>
                  <ul className="bk-compat">
                    {items.map((item) => (
                      <li key={`${item.kind}-${item.code}`} className={item.kind === "block" ? "is-error" : "is-warn"}>
                        <ErrorWarningFillIcon size={14} aria-hidden="true" />
                        {t(`BACKUPS_PAGE.COMPAT.${item.code.replace(/-/g, "_").toUpperCase()}`)}
                      </li>
                    ))}
                    {!items.length ? (
                      <li className="is-ok">
                        <CheckboxCircleFillIcon size={14} aria-hidden="true" />
                        {t("BACKUPS_PAGE.COMPAT.OK")}
                      </li>
                    ) : null}
                  </ul>
                </>
              )}
              <label className="bk-typed">
                <span>{t("BACKUPS_PAGE.CONFIRM.TYPE_PROMPT")}</span>
                <input value={typed} onChange={(event) => setTyped(event.target.value)} placeholder="RESTORE" autoComplete="off" spellCheck={false} autoCapitalize="characters" aria-label={t("BACKUPS_PAGE.CONFIRM.TYPE_PROMPT")} />
              </label>
            </div>
            <div className="bk-actions">
              <button type="button" className="bk-btn" onClick={() => setPending(null)}>
                {t("BACKUPS_PAGE.ACTIONS.CANCEL")}
              </button>
              <button type="button" className="bk-btn is-danger-solid" disabled={!allowed} onClick={() => restoreFullBackup(file.name)}>
                {t("BACKUPS_PAGE.CONFIRM.FULL_YES")}
              </button>
            </div>
    </div>
    );
  }

  function renderConfirm(file) {
    if (pending.action === "restore-full") return renderFullRestoreConfirm(file);
    const action = pending.action;
    return (
      <div className="bk-confirm" role="alertdialog" aria-label={t(`BACKUPS_PAGE.CONFIRM.${action === "restore" ? "RESTORE_TITLE" : "DELETE_TITLE"}`, { name: file.name })}>
            <div className="bk-confirm-copy">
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
    );
  }

  function renderContents(file) {
    const contents = contentsOf(file);
    if (contents.kind === "damaged") return <span className="bk-copy is-error">{t("BACKUPS_PAGE.FILES.DAMAGED")}</span>;
    if (contents.kind === "unknown") return <span className="bk-muted">—</span>;
    const key = contents.kind === "datasets" ? "DATASETS" : contents.kind === "full" ? "FULL_CONTENTS" : "TABLE_COUNT";
    return <span title={t(`BACKUPS_PAGE.FILES.${key}_HELP`)}>{t(`BACKUPS_PAGE.FILES.${key}`, { count: contents.count })}</span>;
  }

  function renderOffbox(file) {
    const state = offboxStateOf(file, savedDestination.kind);
    if (state === "copied" || state === "failed") {
      const ok = state === "copied";
      return (
        <span className={`bk-copy ${ok ? "is-ok" : "is-error"}`} title={file.offbox.error || formatWhen(file.offbox.at)}>
          <StatusDot ok={ok} />
          {ok ? t("BACKUPS_PAGE.FILES.COPIED") : t("BACKUPS_PAGE.FILES.COPY_FAILED")}
        </span>
      );
    }
    if (state === "pending") return <span className="bk-muted">{t("BACKUPS_PAGE.FILES.NOT_COPIED")}</span>;
    return (
      <span className="bk-muted bk-dash" title={t(state === "off" ? "BACKUPS_PAGE.FILES.OFFBOX_OFF_HELP" : "BACKUPS_PAGE.FILES.OFFBOX_SAFETY_HELP")} aria-label={t(state === "off" ? "BACKUPS_PAGE.FILES.OFFBOX_OFF_HELP" : "BACKUPS_PAGE.FILES.OFFBOX_SAFETY_HELP")}>
        —
      </span>
    );
  }

  function renderFilesList(list, safety) {
    return (
      <ul className={`bk-list${safety ? " is-safety" : ""}`}>
        {list.map((file) => (
          <li key={file.name} className={`bk-row${pending?.name === file.name ? " is-pending" : ""}`}>
            <div className="bk-row-main">
              <div className="bk-row-copy">
                <div className="bk-row-title">
                  <span className="bk-name" title={file.name}>{file.name}</span>
                  <em className={`bk-type is-${file.type || "json"}`}>{t(`BACKUPS_PAGE.TYPES.${String(file.type || "json").toUpperCase()}`)}</em>
                </div>
                <div className="bk-row-meta">
                  <span>{formatWhen(file.datecreated)}</span>
                  <span title={file.type === "json" ? t(/\.gz$/i.test(file.name) ? "BACKUPS_PAGE.FILES.SIZE_JSON_GZ" : "BACKUPS_PAGE.FILES.SIZE_JSON") : undefined}>{formatFileSize(file.size)}</span>
                  {renderContents(file)}
                  {renderOffbox(file)}
                  {file.pg?.server ? <small className="bk-pg">{t("BACKUPS_PAGE.FILES.PG", { version: file.pg.server })}</small> : null}
                </div>
              </div>
              <div className="bk-row-actions">
                <button type="button" className="bk-btn is-small" onClick={() => downloadBackup(file.name)} disabled={busy} aria-label={`${t("BACKUPS_PAGE.ACTIONS.DOWNLOAD")} ${file.name}`} title={t("BACKUPS_PAGE.ACTIONS.DOWNLOAD")}>
                  {busyAction === `download-${file.name}` ? <span className="bk-spinner" aria-hidden="true" /> : <DownloadCloud2LineIcon size={15} aria-hidden="true" />}
                  <span>{t("BACKUPS_PAGE.ACTIONS.DOWNLOAD")}</span>
                </button>
                <div className="bk-split" ref={rowMenu === file.name ? rowMenuRef : null}>
                  <button
                    type="button"
                    className="bk-btn is-small is-icon"
                    aria-haspopup="menu"
                    aria-expanded={rowMenu === file.name}
                    aria-label={`${t("BACKUPS_PAGE.ACTIONS.MORE")} ${file.name}`}
                    title={t("BACKUPS_PAGE.ACTIONS.MORE")}
                    onClick={() => {
                      setMenuOpen(false);
                      setRowMenu((current) => (current === file.name ? null : file.name));
                    }}
                    disabled={busy}
                  >
                    <More2LineIcon size={16} aria-hidden="true" />
                  </button>
                  {rowMenu === file.name ? (
                    <div className="bk-menu" role="menu">
                      {canCopyOffbox(file, savedDestination.kind) ? (
                        <button type="button" role="menuitem" onClick={() => { setRowMenu(null); copyOffbox(file.name); }} disabled={busy}>
                          {busyAction === `offbox-${file.name}` ? <span className="bk-spinner" aria-hidden="true" /> : <FileCopyLineIcon size={16} aria-hidden="true" />}
                          <span>{t("BACKUPS_PAGE.ACTIONS.COPY_OFFBOX")}</span>
                        </button>
                      ) : null}
                      <button type="button" role="menuitem" onClick={() => { setRowMenu(null); askRestore(file); }} disabled={busy || file.damaged}>
                        <RefreshLineIcon size={16} aria-hidden="true" />
                        <span>{t("BACKUPS_PAGE.ACTIONS.RESTORE")}</span>
                      </button>
                      <button
                        type="button"
                        role="menuitem"
                        className="is-danger"
                        onClick={() => {
                          setRowMenu(null);
                          setTyped("");
                          setPending({ action: "delete", name: file.name });
                        }}
                        disabled={busy}
                      >
                        <DeleteBinLineIcon size={16} aria-hidden="true" />
                        <span>{t("BACKUPS_PAGE.ACTIONS.DELETE")}</span>
                      </button>
                    </div>
                  ) : null}
                </div>
              </div>
            </div>
            {pending?.name === file.name ? renderConfirm(file) : null}
          </li>
        ))}
      </ul>
    );
  }

  const flags = scheduleOverview?.flags || {};
  const nextRun = scheduleOverview?.nextRuns?.[0];
  const lastRun = scheduleOverview?.lastRun;
  const envBannerKey = flags.automationDisabled && flags.notificationsDisabled
    ? "BACKUPS_PAGE.SCHEDULE.BANNER_PREVIEW"
    : flags.automationDisabled
      ? "BACKUPS_PAGE.SCHEDULE.BANNER_AUTOMATION"
      : flags.notificationsDisabled
        ? "BACKUPS_PAGE.SCHEDULE.BANNER_NOTIFICATIONS"
        : null;
  const lastHealth = lastRun && !lastRun.ok ? "error" : latestAge !== null && latestAge > 7 ? "warn" : "ok";

  return (
    <div className="backup-page bk-page">
      <header className="bk-head">
        <div className="bk-head-copy">
          <h1>{t("BACKUPS_PAGE.TITLE")}</h1>
          <span>{t("BACKUPS_PAGE.SUBTITLE")}</span>
        </div>
        <div className="bk-head-actions">
          <div className="bk-split" ref={menuRef}>
            <button type="button" className="bk-btn is-primary" onClick={() => { setRowMenu(null); setMenuOpen(!menuOpen); }} disabled={busy} aria-haspopup="menu" aria-expanded={menuOpen}>
              {busyAction === "create" ? <span className="bk-spinner" aria-hidden="true" /> : <AddLineIcon size={15} aria-hidden="true" />}
              {busyAction === "create" ? t("BACKUPS_PAGE.ACTIONS.CREATING") : t("BACKUPS_PAGE.ACTIONS.CREATE")}
              {busyAction === "create" ? null : <ArrowDownSLineIcon size={16} aria-hidden="true" />}
            </button>
            {menuOpen ? (
              <div className="bk-menu" role="menu" aria-label={t("BACKUPS_PAGE.TYPES.CHOOSE")}>
                {BACKUP_TYPES.map((type) => {
                  const needsTools = type !== "json";
                  const unavailable = needsTools && !dumpsAvailable;
                  const Icon = type === "json" ? FileTextLineIcon : type === "database" ? Database2LineIcon : FileZipLineIcon;
                  return (
                    <button type="button" role="menuitem" key={type} onClick={() => createBackup(type)} disabled={unavailable || busy}>
                      <Icon size={18} aria-hidden="true" />
                      <span>
                        <strong>{t(`BACKUPS_PAGE.TYPES.${type.toUpperCase()}_TITLE`)}</strong>
                        <small>{unavailable ? t(`BACKUPS_PAGE.TYPES.UNAVAILABLE_${String(capabilities?.full?.reason || "unknown").replace(/-/g, "_").toUpperCase()}`) : t(`BACKUPS_PAGE.TYPES.${type.toUpperCase()}_HELP`)}</small>
                      </span>
                    </button>
                  );
                })}
              </div>
            ) : null}
          </div>
          <label className={`bk-btn${busy ? " is-disabled" : ""}`}>
            {busyAction === "upload" ? <span className="bk-spinner" aria-hidden="true" /> : <UploadCloud2LineIcon size={15} aria-hidden="true" />}
            {busyAction === "upload" ? t("BACKUPS_PAGE.ACTIONS.UPLOADING", { percent: uploadProgress }) : t("BACKUPS_PAGE.ACTIONS.UPLOAD")}
            <input ref={fileInputRef} type="file" accept=".json,.gz,.dump,.zip,application/json,application/gzip,application/zip" onChange={uploadBackup} disabled={busy} />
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
          <small className={lastHealth === "error" ? "is-error" : lastHealth === "warn" ? "is-warn" : ""}>
            {lastRun && !lastRun.ok
              ? t("BACKUPS_PAGE.SCHEDULE.LAST_FAILED")
              : summary.latest
                ? latestAge !== null && latestAge > 7
                  ? t("BACKUPS_PAGE.STATS.OLD", { days: latestAge })
                  : summary.latest.name
                : t("BACKUPS_PAGE.STATS.NONE_HELP")}
          </small>
        </li>
        <li>
          <span>{t("BACKUPS_PAGE.STATS.NEXT")}</span>
          <strong>{nextRun ? formatWhen(nextRun) : t("BACKUPS_PAGE.STATS.NEXT_NONE")}</strong>
          <small>
            {scheduleOverview?.timezone || (savedDestination.kind === "local" ? t("BACKUPS_PAGE.STATS.OFFBOX_LOCAL") : kindLabel(savedDestination.kind))}
          </small>
        </li>
        <li>
          <span>{t("BACKUPS_PAGE.STATS.STORAGE")}</span>
          <strong>{formatFileSize(summary.totalSize)}</strong>
          <small>{t("BACKUPS_PAGE.FILES.COUNT", { count: summary.count })}</small>
        </li>
      </ul>

      {envBannerKey ? (
        <p className="bk-env" role="status">
          <InformationLineIcon size={16} aria-hidden="true" />
          <span>{t(envBannerKey)}</span>
        </p>
      ) : null}

      <div className="bk-tabs" role="tablist" aria-label={t("BACKUPS_PAGE.TABS.LABEL")}>
        {[
          ["files", "FILES"],
          ["schedule", "SCHEDULE"],
          ["notifications", "NOTIFICATIONS"],
        ].map(([id, key]) => (
          <button type="button" role="tab" key={id} id={`${uid}-tab-${id}`} aria-selected={tab === id} aria-controls={`${uid}-panel-${id}`} className={tab === id ? "is-active" : ""} onClick={() => setTab(id)}>
            {t(`BACKUPS_PAGE.TABS.${key}`)}
          </button>
        ))}
      </div>

      {tab === "files" ? (
        <div className="bk-pane" role="tabpanel" id={`${uid}-panel-files`} aria-labelledby={`${uid}-tab-files`}>
          <section className="bk-section bk-section-flush" aria-labelledby={`${uid}-files`}>
            <div className="bk-section-head">
              <h2 id={`${uid}-files`}>{t("BACKUPS_PAGE.FILES.TITLE")}</h2>
              <span>{t("BACKUPS_PAGE.FILES.COUNT", { count: realFiles.length })}</span>
            </div>
            {sortedFiles.length || sortedSafety.length ? (
              <>
                {sortedFiles.length ? renderFilesList(sortedFiles, false) : (
                  <div className="bk-empty">
                    <ArchiveDrawerFillIcon size={26} aria-hidden="true" />
                    <strong>{t("BACKUPS_PAGE.FILES.EMPTY_TITLE")}</strong>
                    <span>{t("BACKUPS_PAGE.FILES.EMPTY_BODY")}</span>
                  </div>
                )}
                {sortedSafety.length ? (
                  <details className="bk-fold" open={sortedSafety.some((file) => file.name === pending?.name) || undefined}>
                    <summary>
                      <ArrowDownSLineIcon size={16} aria-hidden="true" />
                      <strong>{t("BACKUPS_PAGE.FILES.SAFETY_TITLE")}</strong>
                      <span>{t("BACKUPS_PAGE.FILES.SAFETY_COUNT", { count: sortedSafety.length, size: formatFileSize(sortedSafety.reduce((sum, file) => sum + Number(file.size || 0), 0)) })}</span>
                    </summary>
                    <p>{t("BACKUPS_PAGE.FILES.SAFETY_HELP")}</p>
                    {renderFilesList(sortedSafety, true)}
                  </details>
                ) : null}
              </>
            ) : loaded ? (
              <div className="bk-empty">
                <ArchiveDrawerFillIcon size={26} aria-hidden="true" />
                <strong>{t("BACKUPS_PAGE.FILES.EMPTY_TITLE")}</strong>
                <span>{t("BACKUPS_PAGE.FILES.EMPTY_BODY")}</span>
              </div>
            ) : (
              <div className="bk-skeleton" role="status" aria-busy="true">
                <span className="bk-sr">{t("BACKUPS_PAGE.LOADING")}</span>
                {[0, 1, 2].map((index) => (
                  <i key={index} aria-hidden="true" />
                ))}
              </div>
            )}
          </section>
          <details className="bk-fold">
            <summary>
              <ArrowDownSLineIcon size={16} aria-hidden="true" />
              <strong>{t("BACKUPS_PAGE.COVERAGE.TITLE")}</strong>
              <span>{t("BACKUPS_PAGE.COVERAGE.COUNT", { included: summary.tablesIncluded, total: summary.tablesTotal })}</span>
            </summary>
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

          </details>
        </div>
      ) : null}

      <BackupSchedule pane={tab} onOverview={setScheduleOverview} destinationKind={savedDestination.kind} retention={savedRetention} busy={busy} />

      {tab === "schedule" ? (
        <div className="bk-pane" role="tabpanel" id={`${uid}-panel-schedule`} aria-labelledby={`${uid}-tab-schedule`}>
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

      <section className="bk-section" aria-labelledby={`${uid}-retention`}>
        <div className="bk-section-head">
          <h2 id={`${uid}-retention`}>{t("BACKUPS_PAGE.RETENTION.TITLE")}</h2>
          <span>{t("BACKUPS_PAGE.RETENTION.HINT")}</span>
        </div>
        <form className="bk-card bk-retention" onSubmit={saveRetention}>
          {BACKUP_TYPES.map((type) => (
            <fieldset key={type} className="bk-retention-row">
              <legend>{t(`BACKUPS_PAGE.TYPES.${type.toUpperCase()}_TITLE`)}</legend>
              <div className="bk-field">
                <label htmlFor={`${uid}-${type}-last`}>{t("BACKUPS_PAGE.RETENTION.KEEP_LAST")}</label>
                <input id={`${uid}-${type}-last`} type="number" inputMode="numeric" min="0" max="365" value={retention[type].keepLast} onChange={(event) => changeRetention(type, "keepLast", event.target.value)} />
                <small>{t("BACKUPS_PAGE.RETENTION.KEEP_LAST_HELP")}</small>
              </div>
              <div className="bk-field">
                <label htmlFor={`${uid}-${type}-days`}>{t("BACKUPS_PAGE.RETENTION.KEEP_DAYS")}</label>
                <input id={`${uid}-${type}-days`} type="number" inputMode="numeric" min="0" max="3650" value={retention[type].keepDays} onChange={(event) => changeRetention(type, "keepDays", event.target.value)} />
                <small>{t("BACKUPS_PAGE.RETENTION.KEEP_DAYS_HELP")}</small>
              </div>
            </fieldset>
          ))}
          <div className="bk-form-foot">
            <div className="bk-actions">
              <button type="submit" className="bk-btn is-primary" disabled={busy || !retentionDirty}>
                {busyAction === "save-retention" ? <span className="bk-spinner" aria-hidden="true" /> : null}
                {t("BACKUPS_PAGE.RETENTION.SAVE")}
              </button>
            </div>
            <div className="bk-form-status" role="status">
              {retentionResult ? (
                <span className={retentionResult.ok ? "is-ok" : "is-error"}>
                  <StatusDot ok={retentionResult.ok} />
                  {retentionResult.message}
                </span>
              ) : (
                <span className="bk-muted">{t("BACKUPS_PAGE.RETENTION.NOTE")}</span>
              )}
            </div>
          </div>
        </form>
      </section>


        </div>
      ) : null}

    </div>
  );
}


export default BackupPage;
