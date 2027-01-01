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
import Settings3LineIcon from "remixicon-react/Settings3LineIcon";
import InformationLineIcon from "remixicon-react/InformationLineIcon";
import More2LineIcon from "remixicon-react/More2LineIcon";
import RefreshLineIcon from "remixicon-react/RefreshLineIcon";
import UploadCloud2LineIcon from "remixicon-react/UploadCloud2LineIcon";
import axios from "../../../lib/axios_instance";
import { formatDate as formatLocaleDate } from "../../../lib/format-date";
import {
  BACKUP_TYPES,
  FILE_TYPES,
  DEFAULT_RETENTION,
  ageInDays,
  canConfirmFullRestore,
  clampRetentionValue,
  compatItems,
  contentsOf,
  copyChips,
  isRetentionDirty,
  formatFileSize,
  resolveTargets,
  sortNewestFirst,
  toggleTarget,
  splitSafety,
  summarizeBackups,
} from "../../../lib/backups-view";
import BackupLocations from "./backup_locations";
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

function BackupPage() {
  const { t } = useTranslation();
  const uid = useId();
  const fileInputRef = useRef(null);
  const savedRetentionRef = useRef(DEFAULT_RETENTION);
  const [tables, setTables] = useState([]);
  const [files, setFiles] = useState([]);
  const [loaded, setLoaded] = useState(false);
  const [message, setMessage] = useState(null);
  const [busyAction, setBusyAction] = useState("");
  const [uploadProgress, setUploadProgress] = useState(0);
  const [pending, setPending] = useState(null);
  const [locData, setLocData] = useState(null);
  const [createTargets, setCreateTargets] = useState(null);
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
  const latestAge = ageInDays(summary.latest?.datecreated);
  const dumpsAvailable = Boolean(capabilities?.full?.available);
  const retentionDirty = isRetentionDirty(retention, savedRetention);
  const remoteLocations = useMemo(() => locData?.locations || [], [locData]);
  const enabledLocations = remoteLocations.filter((location) => location.enabled !== false);

  // The last restore test of the newest Database or Full backup (GET/POST /backup/verify).
  const [verification, setVerification] = useState(null);
  const [verifying, setVerifying] = useState(false);

  async function verifyNow() {
    setVerifying(true);
    try {
      const response = await axios.post("/backup/verify", {}, { headers: getHeaders(), timeout: 0 });
      setVerification(response.data?.last || null);
    } catch (error) {
      setMessage({ type: "danger", text: errorText(error, "") });
    } finally {
      setVerifying(false);
    }
  }

  // Rolling back the last upgrade: null, or { typed, busy, error, done }.
  const [rollback, setRollback] = useState(null);

  async function rollBackUpgrade() {
    setRollback({ ...rollback, busy: true, error: "" });
    try {
      await axios.post("/backup/rollback", { confirm: "ROLLBACK" }, { headers: getHeaders(), timeout: 0 });
      setRollback({ typed: "", busy: false, error: "", done: true });
    } catch (error) {
      setRollback({ ...rollback, busy: false, error: errorText(error, "") });
    }
  }

  // Settings files: the "save" form under the header, and the restore steps on a .jgsettings row.
  const [settingsCreate, setSettingsCreate] = useState(null); // { pass, again, busy, error }
  const [settingsRestore, setSettingsRestore] = useState(null); // { pass, busy, error, check, includeJellyfin }

  async function saveSettingsFile(event) {
    event.preventDefault();
    const form = settingsCreate || {};
    if (String(form.pass || "").length < 8) return setSettingsCreate({ ...form, error: t("BACKUPS_PAGE.SETTINGS_FILE.TOO_SHORT") });
    if (form.pass !== form.again) return setSettingsCreate({ ...form, error: t("BACKUPS_PAGE.SETTINGS_FILE.MISMATCH") });
    setSettingsCreate({ ...form, busy: true, error: "" });
    try {
      const response = await axios.post("/backup/settings/create", { passphrase: form.pass }, { headers: getHeaders() });
      setSettingsCreate(null);
      setMessage({ type: "success", text: t("BACKUPS_PAGE.SETTINGS_FILE.CREATED", { name: response.data?.name }) });
      fetchData();
    } catch (error) {
      setSettingsCreate({ ...form, busy: false, error: errorText(error, t("BACKUPS_PAGE.SETTINGS_FILE.FAILED")) });
    }
  }

  async function checkSettingsFile(file) {
    const form = settingsRestore || {};
    setSettingsRestore({ ...form, busy: true, error: "", check: null });
    try {
      const response = await axios.post("/backup/settings/inspect", { filename: file.name, passphrase: form.pass }, { headers: getHeaders() });
      setSettingsRestore({ ...form, busy: false, error: "", check: response.data, includeJellyfin: true });
    } catch (error) {
      setSettingsRestore({ ...form, busy: false, error: errorText(error, t("BACKUPS_PAGE.SETTINGS_FILE.FAILED")), check: null });
    }
  }

  async function applySettingsFile(file) {
    const form = settingsRestore || {};
    setSettingsRestore({ ...form, busy: true, error: "" });
    try {
      await axios.post("/backup/settings/restore", { filename: file.name, passphrase: form.pass, includeJellyfin: form.includeJellyfin !== false }, { headers: getHeaders(), timeout: 0 });
      setMessage({ type: "success", text: t("BACKUPS_PAGE.SETTINGS_FILE.RESTORED") });
      // Settings reach every page (sidebar, integrations, theme), so start fresh.
      setTimeout(() => window.location.reload(), 1500);
    } catch (error) {
      setSettingsRestore({ ...form, busy: false, error: errorText(error, t("BACKUPS_PAGE.SETTINGS_FILE.FAILED")) });
    }
  }

  // The most recent version change and its pre-upgrade safety copy, from GET /backup/upgrade.
  const [lastUpgrade, setLastUpgrade] = useState(null);
  // What the next run would delete under the saved rules ({ next, files } from /backup/retention/preview).
  const [retentionPreview, setRetentionPreview] = useState(null);

  function loadRetentionPreview() {
    axios
      .get("/backup/retention/preview", { headers: getHeaders() })
      .then((response) => setRetentionPreview(response.data || null))
      .catch(() => setRetentionPreview(null));
  }

  async function fetchData() {
    try {
      const [tableResponse, fileResponse, locationResponse, capabilityResponse, retentionResponse, upgradeResponse, verifyResponse] = await Promise.all([
        axios.get("/api/getBackupTables", { headers: getHeaders() }),
        axios.get("/backup/files", { headers: getHeaders() }),
        axios.get("/backup/locations", { headers: getHeaders() }).catch(() => ({ data: null })),
        axios.get("/backup/capabilities", { headers: getHeaders() }).catch(() => ({ data: null })),
        axios.get("/backup/retention", { headers: getHeaders() }).catch(() => ({ data: null })),
        axios.get("/backup/upgrade", { headers: getHeaders() }).catch(() => ({ data: null })),
        axios.get("/backup/verify", { headers: getHeaders() }).catch(() => ({ data: null })),
      ]);
      setVerification(verifyResponse.data?.last || null);
      setLastUpgrade(upgradeResponse.data?.lastUpgrade || null);
      loadRetentionPreview();
      setCapabilities(capabilityResponse.data);
      if (retentionResponse.data) {
        setSavedRetention(retentionResponse.data);
        setRetention((current) => (isRetentionDirty(current, savedRetentionRef.current) ? current : retentionResponse.data));
        savedRetentionRef.current = retentionResponse.data;
      }
      setTables(tableResponse.data || []);
      setFiles(fileResponse.data || []);
      if (locationResponse.data) setLocData(locationResponse.data);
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
      // No "locations" parameter means every enabled location; an explicit pick sends the ids (or "" for none).
      const params = createTargets === null ? { type } : { type, locations: resolveTargets(remoteLocations, createTargets).join(",") };
      await axios.get("/backup/beginBackup", { headers: getHeaders(), params, timeout: 0 });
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
    if (file.type === "settings") {
      setSettingsRestore({ pass: "", busy: false, error: "", check: null, includeJellyfin: true });
      setPending({ action: "restore-settings", name: file.name });
      return;
    }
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

  async function copyOffbox(filename, location = null) {
    try {
      setBusyAction(`offbox-${filename}`);
      await axios.post(`/backup/files/${encodeURIComponent(filename)}/offbox`, location ? { locations: [location.id] } : {}, { headers: getHeaders(), timeout: 0 });
      setMessage({ type: "success", text: location ? t("BACKUPS_PAGE.MESSAGES.COPIED_TO", { name: filename, location: location.name }) : t("BACKUPS_PAGE.MESSAGES.COPIED_OFFBOX", { name: filename }) });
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
      loadRetentionPreview();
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

  function renderSettingsRestore(file) {
    const form = settingsRestore || {};
    const check = form.check;
    return (
      <div className="bk-confirm" role="alertdialog" aria-label={t("BACKUPS_PAGE.SETTINGS_FILE.RESTORE_TITLE", { name: file.name })}>
        <div className="bk-confirm-copy">
          <strong>{t("BACKUPS_PAGE.SETTINGS_FILE.RESTORE_TITLE", { name: file.name })}</strong>
          <span>{check ? t("BACKUPS_PAGE.SETTINGS_FILE.REPLACES") : t("BACKUPS_PAGE.SETTINGS_FILE.RESTORE_HELP")}</span>
          {check ? (
            <ul className="bk-compat">
              <li className="is-ok">
                <CheckboxCircleFillIcon size={14} aria-hidden="true" />
                {t("BACKUPS_PAGE.SETTINGS_FILE.FROM_VERSION", { version: check.appVersion || "?", when: formatWhen(check.createdAt) })}{" "}
                {t("BACKUPS_PAGE.SETTINGS_FILE.HOLDS", { sections: check.summary?.settings?.length || 0, tables: Object.values(check.summary?.tables || {}).filter(Boolean).length, secrets: check.summary?.secrets || 0 })}
              </li>
              {check.summary?.unreadable ? (
                <li className="is-warn">
                  <ErrorWarningFillIcon size={14} aria-hidden="true" />
                  {t("BACKUPS_PAGE.SETTINGS_FILE.UNREADABLE", { count: check.summary.unreadable })}
                </li>
              ) : null}
            </ul>
          ) : (
            <label className="bk-typed">
              <span>{t("BACKUPS_PAGE.SETTINGS_FILE.PASSPHRASE")}</span>
              <input type="password" autoComplete="off" value={form.pass || ""} onChange={(event) => setSettingsRestore({ ...form, pass: event.target.value, error: "" })} />
            </label>
          )}
          {check?.jellyfinHost ? (
            <label className="bk-check">
              <input type="checkbox" checked={form.includeJellyfin !== false} onChange={(event) => setSettingsRestore({ ...form, includeJellyfin: event.target.checked })} />
              <span>{t("BACKUPS_PAGE.SETTINGS_FILE.INCLUDE_JELLYFIN", { host: check.jellyfinHost })}</span>
            </label>
          ) : null}
          {form.error ? <span className="is-error" role="alert">{form.error}</span> : null}
        </div>
        <div className="bk-actions">
          <button type="button" className="bk-btn" onClick={() => { setPending(null); setSettingsRestore(null); }} disabled={form.busy}>
            {t("BACKUPS_PAGE.SETTINGS_FILE.CANCEL")}
          </button>
          {check ? (
            <button type="button" className="bk-btn is-danger-solid" onClick={() => applySettingsFile(file)} disabled={form.busy}>
              {form.busy ? t("BACKUPS_PAGE.SETTINGS_FILE.APPLYING") : t("BACKUPS_PAGE.SETTINGS_FILE.APPLY")}
            </button>
          ) : (
            <button type="button" className="bk-btn is-primary" onClick={() => checkSettingsFile(file)} disabled={form.busy || !form.pass}>
              {form.busy ? t("BACKUPS_PAGE.SETTINGS_FILE.CHECKING") : t("BACKUPS_PAGE.SETTINGS_FILE.CHECK")}
            </button>
          )}
        </div>
      </div>
    );
  }

  function renderConfirm(file) {
    if (pending.action === "restore-full") return renderFullRestoreConfirm(file);
    if (pending.action === "restore-settings") return renderSettingsRestore(file);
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
    const key = contents.kind === "datasets" ? "DATASETS" : contents.kind === "full" ? "FULL_CONTENTS" : contents.kind === "settings" ? "SETTINGS_SECTIONS" : "TABLE_COUNT";
    return <span title={t(`BACKUPS_PAGE.FILES.${key}_HELP`)}>{t(`BACKUPS_PAGE.FILES.${key}`, { count: contents.count })}</span>;
  }

  function renderCopies(file) {
    if (file.safety) return null;
    return (
      <span className="bk-chips" aria-label={t("BACKUPS_PAGE.FILES.STORED_IN")}>
        {copyChips(file).map((chip) =>
          chip.id === "local" ? (
            <span key="local" className="bk-chip is-local" title={locData?.local?.path || undefined}>
              {t("BACKUPS_PAGE.FILES.CHIP_LOCAL")}
            </span>
          ) : (
            <span key={chip.id} className={`bk-chip ${chip.ok ? "is-ok" : "is-error"}`} title={chip.ok ? t("BACKUPS_PAGE.FILES.CHIP_OK", { date: formatWhen(chip.at) }) : t("BACKUPS_PAGE.FILES.CHIP_FAILED", { error: chip.error || "" })}>
              <StatusDot ok={chip.ok} />
              {chip.name}
            </span>
          )
        )}
      </span>
    );
  }

  // Which schedule made a backup, or that it was made by hand. Nothing is shown for older backups that were never tracked.
  function renderOrigin(file) {
    const origin = file.origin;
    if (file.safety || !origin) return null;
    if (origin.kind === "manual") return <span className="bk-chip is-manual">{t("BACKUPS_PAGE.FILES.ORIGIN_MANUAL")}</span>;
    const name = origin.name || t("BACKUPS_PAGE.FILES.ORIGIN_UNKNOWN");
    return (
      <span className={`bk-chip is-schedule${origin.removed ? " is-removed" : ""}`} title={t(origin.removed ? "BACKUPS_PAGE.FILES.ORIGIN_REMOVED_TITLE" : "BACKUPS_PAGE.FILES.ORIGIN_TITLE", { name })}>
        {name}
      </span>
    );
  }

  function canCopy(file) {
    return Boolean(file) && !file.safety && !file.damaged && remoteLocations.length > 0;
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
                  {file.safety ? <small>{t(file.safetyKind === "upgrade" ? "BACKUPS_PAGE.FILES.SAFETY_BEFORE_UPGRADE" : "BACKUPS_PAGE.FILES.SAFETY_BEFORE_RESTORE")}</small> : null}
                  <span title={file.type === "json" ? t(/\.gz$/i.test(file.name) ? "BACKUPS_PAGE.FILES.SIZE_JSON_GZ" : "BACKUPS_PAGE.FILES.SIZE_JSON") : undefined}>{formatFileSize(file.size)}</span>
                  {renderContents(file)}
                  {renderOrigin(file)}
                  {renderCopies(file)}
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
                      {canCopy(file)
                        ? remoteLocations.map((location) => (
                            <button type="button" role="menuitem" key={location.id} onClick={() => { setRowMenu(null); copyOffbox(file.name, location); }} disabled={busy}>
                              <FileCopyLineIcon size={16} aria-hidden="true" />
                              <span>{t("BACKUPS_PAGE.ACTIONS.COPY_TO", { name: location.name })}</span>
                            </button>
                          ))
                        : null}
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
  const previousVersion = lastUpgrade?.from || t("BACKUPS_PAGE.FILES.PREVIOUS_VERSION");
  // Shown for two weeks after a version change.
  const upgradeNotice = (() => {
    if (!lastUpgrade?.at || Date.now() - new Date(lastUpgrade.at).getTime() > 14 * 86400000) return null;
    const values = { from: lastUpgrade.from || t("BACKUPS_PAGE.FILES.UPGRADE_FROM_UNKNOWN"), to: lastUpgrade.to, when: formatWhen(lastUpgrade.at) };
    if (lastUpgrade.error) return { error: true, text: t("BACKUPS_PAGE.FILES.UPGRADE_FAILED", { ...values, error: lastUpgrade.error }) };
    if (lastUpgrade.skipped) return { error: false, text: t("BACKUPS_PAGE.FILES.UPGRADE_SKIPPED", values) };
    if (lastUpgrade.backup?.name) {
      const kept = files.some((file) => file.name === lastUpgrade.backup.name);
      return { error: false, canRollBack: kept && !lastUpgrade.rolledBackAt, text: t("BACKUPS_PAGE.FILES.UPGRADE_SAVED", { ...values, name: lastUpgrade.backup.name }) };
    }
    return null;
  })();
  const lastHealth = lastRun && !lastRun.ok ? "error" : latestAge !== null && latestAge > 7 ? "warn" : "ok";

  // One plain answer to "am I protected?" above the numbers, coloured by how worrying it is.
  const statusTone = lastRun && !lastRun.ok ? "error" : !summary.latest || (latestAge !== null && latestAge > 7) ? "warn" : "ok";
  const statusHeadline =
    lastRun && !lastRun.ok
      ? t("BACKUPS_PAGE.STATUS.FAILED")
      : !summary.latest
        ? t("BACKUPS_PAGE.STATUS.NONE")
        : latestAge !== null && latestAge > 7
          ? t("BACKUPS_PAGE.STATUS.OLD", { days: latestAge })
          : t("BACKUPS_PAGE.STATUS.OK", { when: formatWhen(summary.latest.datecreated) });
  // The create menu lives in the header; the empty state opens it there rather than duplicating it.
  const emptyCreateButton = (
    <button
      type="button"
      className="bk-btn is-primary"
      disabled={busy}
      onClick={() => {
        window.scrollTo({ top: 0, behavior: "smooth" });
        setTimeout(() => {
          setRowMenu(null);
          setMenuOpen(true);
          // Keyboard users land on the first choice in the menu rather than back at the top of the page.
          requestAnimationFrame(() => menuRef.current?.querySelector('[role="menuitem"]:not(:disabled)')?.focus());
        }, 0);
      }}
    >
      <AddLineIcon size={15} aria-hidden="true" />
      {t("BACKUPS_PAGE.ACTIONS.CREATE")}
    </button>
  );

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
                <button type="button" role="menuitem" onClick={() => { setMenuOpen(false); setSettingsCreate({ pass: "", again: "", busy: false, error: "" }); }} disabled={busy}>
                  <Settings3LineIcon size={18} aria-hidden="true" />
                  <span>
                    <strong>{t("BACKUPS_PAGE.TYPES.SETTINGS_TITLE")}</strong>
                    <small>{t("BACKUPS_PAGE.TYPES.SETTINGS_HELP")}</small>
                  </span>
                </button>
                {remoteLocations.length ? (
                  <div className="bk-menu-targets" role="group" aria-label={t("BACKUPS_PAGE.LOCATIONS.COPY_TO")}>
                    <span>{t("BACKUPS_PAGE.LOCATIONS.COPY_TO")}</span>
                    <label className="bk-check is-static">
                      <input type="checkbox" checked disabled />
                      <span>{t("BACKUPS_PAGE.FILES.CHIP_LOCAL")}</span>
                    </label>
                    {remoteLocations.map((location) => (
                      <label className="bk-check" key={location.id}>
                        <input type="checkbox" checked={resolveTargets(remoteLocations, createTargets).includes(location.id)} onChange={() => setCreateTargets((current) => toggleTarget(remoteLocations, current, location.id))} />
                        <span>{location.name}</span>
                      </label>
                    ))}
                  </div>
                ) : null}
              </div>
            ) : null}
          </div>
          <label className={`bk-btn${busy ? " is-disabled" : ""}`}>
            {busyAction === "upload" ? <span className="bk-spinner" aria-hidden="true" /> : <UploadCloud2LineIcon size={15} aria-hidden="true" />}
            {busyAction === "upload" ? t("BACKUPS_PAGE.ACTIONS.UPLOADING", { percent: uploadProgress }) : t("BACKUPS_PAGE.ACTIONS.UPLOAD")}
            <input ref={fileInputRef} type="file" accept=".json,.gz,.dump,.zip,.jgsettings,application/json,application/gzip,application/zip" onChange={uploadBackup} disabled={busy} />
          </label>
        </div>
      </header>

      {settingsCreate ? (
        <form className="bk-card bk-settings-create" onSubmit={saveSettingsFile} aria-labelledby={`${uid}-settings-create`}>
          <strong id={`${uid}-settings-create`}>{t("BACKUPS_PAGE.SETTINGS_FILE.CREATE_TITLE")}</strong>
          <span className="bk-muted">{t("BACKUPS_PAGE.SETTINGS_FILE.CREATE_HELP")}</span>
          <div className="bk-settings-fields">
            <label className="bk-field">
              <span>{t("BACKUPS_PAGE.SETTINGS_FILE.PASSPHRASE")}</span>
              <input type="password" autoComplete="new-password" value={settingsCreate.pass} onChange={(event) => setSettingsCreate({ ...settingsCreate, pass: event.target.value, error: "" })} />
            </label>
            <label className="bk-field">
              <span>{t("BACKUPS_PAGE.SETTINGS_FILE.PASSPHRASE_AGAIN")}</span>
              <input type="password" autoComplete="new-password" value={settingsCreate.again} onChange={(event) => setSettingsCreate({ ...settingsCreate, again: event.target.value, error: "" })} />
            </label>
          </div>
          {settingsCreate.error ? <span className="is-error" role="alert">{settingsCreate.error}</span> : null}
          <div className="bk-actions">
            <button type="submit" className="bk-btn is-primary" disabled={settingsCreate.busy || !settingsCreate.pass}>
              {settingsCreate.busy ? t("BACKUPS_PAGE.SETTINGS_FILE.SAVING") : t("BACKUPS_PAGE.SETTINGS_FILE.SAVE")}
            </button>
            <button type="button" className="bk-btn" onClick={() => setSettingsCreate(null)} disabled={settingsCreate.busy}>
              {t("BACKUPS_PAGE.SETTINGS_FILE.CANCEL")}
            </button>
          </div>
        </form>
      ) : null}

      {message ? (
        <div className={`bk-notice is-${message.type}`} role={message.type === "danger" ? "alert" : "status"}>
          <span>{message.text}</span>
          <button type="button" onClick={() => setMessage(null)} aria-label={t("BACKUPS_PAGE.ACTIONS.DISMISS")}>
            <CloseLineIcon size={16} aria-hidden="true" />
          </button>
        </div>
      ) : null}

      <section className={`bk-status is-${statusTone}`} aria-labelledby={`${uid}-status`}>
        <div className="bk-status-verdict">
          <span className="bk-status-dot" aria-hidden="true" />
          <div>
            <h2 id={`${uid}-status`}>{statusHeadline}</h2>
            <p>
              {nextRun ? t("BACKUPS_PAGE.STATUS.NEXT", { when: formatWhen(nextRun) }) : t("BACKUPS_PAGE.STATUS.NO_SCHEDULE")}{" "}
              {!nextRun ? (
                <button type="button" className="bk-link" onClick={() => setTab("schedule")}>
                  {t("BACKUPS_PAGE.STATUS.SET_SCHEDULE")}
                </button>
              ) : null}
            </p>
          </div>
        </div>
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
            {scheduleOverview?.upcoming?.[0]?.name ? `${scheduleOverview.upcoming[0].name} · ${scheduleOverview.timezone || ""}` : scheduleOverview?.timezone || (enabledLocations.length ? t("BACKUPS_PAGE.LOCATIONS.COUNT", { count: enabledLocations.length }) : t("BACKUPS_PAGE.STATS.OFFBOX_LOCAL"))}
          </small>
        </li>
        <li>
          <span>{t("BACKUPS_PAGE.STATS.STORAGE")}</span>
          <strong>{formatFileSize(summary.totalSize)}</strong>
          <small>{t("BACKUPS_PAGE.FILES.COUNT", { count: summary.count })}</small>
        </li>
      </ul>
      </section>

      <div className="bk-alerts">
      {envBannerKey ? (
        <p className="bk-env" role="status">
          <InformationLineIcon size={16} aria-hidden="true" />
          <span>{t(envBannerKey)}</span>
        </p>
      ) : null}

      {upgradeNotice ? (
        <p className={`bk-env${upgradeNotice.error ? " is-error" : ""}`} role="status">
          <InformationLineIcon size={16} aria-hidden="true" />
          <span>
            {upgradeNotice.text}{" "}
            {upgradeNotice.canRollBack && !rollback ? (
              <button type="button" className="bk-btn is-small" onClick={() => setRollback({ typed: "", busy: false, error: "" })} disabled={busy}>
                {t("BACKUPS_PAGE.FILES.ROLLBACK", { version: previousVersion })}
              </button>
            ) : null}
          </span>
        </p>
      ) : null}
      <p className={`bk-verify${verification?.ok === false ? " is-error" : verification?.ok ? " is-ok" : ""}`} role="status">
        {verification?.ok ? <CheckboxCircleFillIcon size={15} aria-hidden="true" /> : verification?.ok === false ? <ErrorWarningFillIcon size={15} aria-hidden="true" /> : <InformationLineIcon size={15} aria-hidden="true" />}
        <span>
          {!verification
            ? t("BACKUPS_PAGE.FILES.VERIFY_NEVER")
            : verification.ok
              ? t("BACKUPS_PAGE.FILES.VERIFY_OK", { when: formatWhen(verification.at), file: verification.file, tables: verification.tables })
              : verification.ok === false
                ? t("BACKUPS_PAGE.FILES.VERIFY_FAILED", { when: formatWhen(verification.at), file: verification.file, error: verification.error })
                : t("BACKUPS_PAGE.FILES.VERIFY_SKIPPED", { error: verification.error })}{" "}
          <button type="button" className="bk-btn is-small" onClick={verifyNow} disabled={verifying || busy}>
            {verifying ? t("BACKUPS_PAGE.FILES.VERIFYING") : t("BACKUPS_PAGE.FILES.VERIFY_NOW")}
          </button>
        </span>
      </p>
      </div>
      {rollback ? (
        <div className={`bk-confirm bk-rollback${rollback.done ? " is-done" : ""}`} role={rollback.done ? "status" : "alertdialog"} aria-label={t("BACKUPS_PAGE.FILES.ROLLBACK_TITLE", { version: previousVersion })}>
          {rollback.done ? (
            <div className="bk-confirm-copy">
              <strong>{t("BACKUPS_PAGE.FILES.ROLLED_BACK", { version: previousVersion })}</strong>
            </div>
          ) : (
            <>
              <div className="bk-confirm-copy">
                <strong>{t("BACKUPS_PAGE.FILES.ROLLBACK_TITLE", { version: previousVersion })}</strong>
                <span>{t("BACKUPS_PAGE.FILES.ROLLBACK_BODY", { version: previousVersion, name: lastUpgrade?.backup?.name })}</span>
                <label className="bk-typed">
                  <span>{t("BACKUPS_PAGE.FILES.ROLLBACK_TYPE")}</span>
                  <input value={rollback.typed} onChange={(event) => setRollback({ ...rollback, typed: event.target.value })} placeholder="ROLLBACK" autoComplete="off" spellCheck={false} autoCapitalize="characters" />
                </label>
                {rollback.error ? <span className="is-error" role="alert">{t("BACKUPS_PAGE.FILES.ROLLBACK_FAILED", { error: rollback.error })}</span> : null}
              </div>
              <div className="bk-actions">
                <button type="button" className="bk-btn" onClick={() => setRollback(null)} disabled={rollback.busy}>
                  {t("BACKUPS_PAGE.ACTIONS.CANCEL")}
                </button>
                <button type="button" className="bk-btn is-danger-solid" onClick={rollBackUpgrade} disabled={rollback.busy || rollback.typed.trim() !== "ROLLBACK"}>
                  {rollback.busy ? t("BACKUPS_PAGE.FILES.ROLLING_BACK") : t("BACKUPS_PAGE.FILES.ROLLBACK_CONFIRM")}
                </button>
              </div>
            </>
          )}
        </div>
      ) : null}

      <div className="bk-tabs" role="tablist" aria-label={t("BACKUPS_PAGE.TABS.LABEL")}>
        {[
          ["files", "FILES"],
          ["locations", "LOCATIONS"],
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
                    {emptyCreateButton}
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
                {emptyCreateButton}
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

      {tab === "locations" ? (
        <div className="bk-pane" role="tabpanel" id={`${uid}-panel-locations`} aria-labelledby={`${uid}-tab-locations`}>
          <BackupLocations data={locData} loaded={loaded} onReload={fetchData} busy={busy} />
        </div>
      ) : null}

      {/* Always mounted: it also feeds the status panel's "next backup". It only draws on its own tabs,
          where it gets the same panel as the other tabs. */}
      <div
        className={tab === "schedule" || tab === "notifications" ? "bk-schedule-host bk-pane" : "bk-schedule-host"}
        role={tab === "notifications" ? "tabpanel" : undefined}
        id={tab === "notifications" ? `${uid}-panel-notifications` : undefined}
        aria-labelledby={tab === "notifications" ? `${uid}-tab-notifications` : undefined}
      >
        <BackupSchedule pane={tab} onOverview={setScheduleOverview} locations={remoteLocations} onManageLocations={() => setTab("locations")} retention={savedRetention} busy={busy} />
      </div>

      {tab === "schedule" ? (
        <div className="bk-pane" role="tabpanel" id={`${uid}-panel-schedule`} aria-labelledby={`${uid}-tab-schedule`}>
      <section className="bk-section" aria-labelledby={`${uid}-retention`}>
        <div className="bk-section-head">
          <h2 id={`${uid}-retention`}>{t("BACKUPS_PAGE.RETENTION.TITLE")}</h2>
          <span>{t("BACKUPS_PAGE.RETENTION.HINT")} {t("BACKUPS_PAGE.RETENTION.SCHEDULE_NOTE")}</span>
        </div>
        <form className="bk-card bk-retention" onSubmit={saveRetention}>
          {FILE_TYPES.filter((type) => retention?.[type]).map((type) => (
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
          {retentionDirty ? (
            <p className="bk-muted bk-retention-preview">{t("BACKUPS_PAGE.RETENTION.PREVIEW_UNSAVED")}</p>
          ) : retentionPreview?.next ? (
            <div className="bk-retention-preview" role="status">
              <p className={retentionPreview.files.length ? "" : "bk-muted"}>
                {retentionPreview.files.length
                  ? t("BACKUPS_PAGE.RETENTION.PREVIEW_SOME", { count: retentionPreview.files.length, when: formatWhen(retentionPreview.next.at) })
                  : t("BACKUPS_PAGE.RETENTION.PREVIEW_NONE", { when: formatWhen(retentionPreview.next.at) })}
              </p>
              {retentionPreview.files.length ? (
                <ul>
                  {retentionPreview.files.map((file) => (
                    <li key={file.name}>
                      <span title={file.name}>{file.name}</span> <small className="bk-muted">{formatWhen(file.datecreated)}</small>
                    </li>
                  ))}
                </ul>
              ) : null}
            </div>
          ) : null}
        </form>
      </section>


        </div>
      ) : null}

    </div>
  );
}


export default BackupPage;
