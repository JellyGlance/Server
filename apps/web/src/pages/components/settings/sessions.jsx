import { useCallback, useEffect, useMemo, useState } from "react";
import axios from "../../../lib/axios_instance";
import { Alert, Button, Form, Spinner } from "react-bootstrap";
import { useTranslation } from "react-i18next";
import ComputerLineIcon from "remixicon-react/ComputerLineIcon";
import LogoutBoxRLineIcon from "remixicon-react/LogoutBoxRLineIcon";
import SmartphoneLineIcon from "remixicon-react/SmartphoneLineIcon";
import UserUnfollowLineIcon from "remixicon-react/UserUnfollowLineIcon";

import { clearSessionStorage } from "../../../lib/auth-storage";

import "../../css/settings/apiKeys.css";
import "../../css/settings/sessions.css";

function formatDate(value, fallback) {
  if (!value) return fallback;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? fallback : date.toLocaleString();
}

// Signing out the session in use leaves the same way the Sign out button does.
function leaveThisSession() {
  clearSessionStorage(localStorage);
  localStorage.setItem("jellyglance_logged_out", "true");
  window.location.reload();
}

export default function Sessions() {
  const { t } = useTranslation();
  const [data, setData] = useState(null);
  const [scope, setScope] = useState("mine");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState("");
  const [message, setMessage] = useState(null);

  const load = useCallback(async () => {
    try {
      const response = await axios.get("/api/login-sessions", { params: scope === "all" ? { scope: "all" } : {} });
      setData(response.data || null);
    } catch (error) {
      setMessage({ variant: "danger", text: error.response?.data?.error || t("SETTINGS_PAGE.SESSIONS_LOAD_ERROR") });
    } finally {
      setLoading(false);
    }
  }, [scope, t]);

  useEffect(() => {
    load();
  }, [load]);

  const sessions = useMemo(() => data?.sessions || [], [data]);
  const otherOwnCount = sessions.filter((session) => session.mine && !session.current).length;

  async function run(key, request, successText, { leaves = false } = {}) {
    setBusy(key);
    try {
      const response = await request();
      if (leaves || response.data?.current) return leaveThisSession();
      setMessage({ variant: "success", text: successText(response.data) });
      await load();
    } catch (error) {
      setMessage({ variant: "danger", text: error.response?.data?.error || t("SETTINGS_PAGE.SESSIONS_REVOKE_ERROR") });
    } finally {
      setBusy("");
    }
  }

  function revoke(session) {
    if (session.current && !window.confirm(t("SETTINGS_PAGE.SESSIONS_CONFIRM_CURRENT"))) return;
    run(session.id, () => axios.delete(`/api/login-sessions/${encodeURIComponent(session.id)}`), () => t("SETTINGS_PAGE.SESSIONS_REVOKED_ONE"));
  }

  function revokeOthers() {
    if (!window.confirm(t("SETTINGS_PAGE.SESSIONS_CONFIRM_OTHERS"))) return;
    run("others", () => axios.post("/api/login-sessions/revoke-others"), (body) => t("SETTINGS_PAGE.SESSIONS_REVOKED_COUNT", { count: body?.revoked || 0 }));
  }

  function revokeUser(session) {
    if (!window.confirm(t("SETTINGS_PAGE.SESSIONS_CONFIRM_USER", { name: session.userName || session.userKey }))) return;
    run(
      `user:${session.userKey}`,
      () => axios.post("/api/login-sessions/revoke-user", { userKey: session.userKey }),
      (body) => t("SETTINGS_PAGE.SESSIONS_REVOKED_COUNT", { count: body?.revoked || 0 }),
      { leaves: session.userKey === sessions.find((item) => item.current)?.userKey }
    );
  }

  function revokeLegacy() {
    if (!window.confirm(t("SETTINGS_PAGE.SESSIONS_CONFIRM_LEGACY"))) return;
    run("legacy", () => axios.post("/api/login-sessions/revoke-legacy"), () => t("SETTINGS_PAGE.SESSIONS_LEGACY_DONE"), {
      leaves: data && !data.currentSessionTracked,
    });
  }

  if (loading) {
    return (
      <div className="api-keys-page">
        <Spinner animation="border" />
      </div>
    );
  }

  return (
    <div className="api-keys-page sessions-page">
      <div className="api-keys-header">
        <div>
          <h1>{t("SETTINGS_PAGE.SESSIONS")}</h1>
          <p>{t("SETTINGS_PAGE.SESSIONS_INTRO")}</p>
        </div>
        <span className="api-keys-count">{t("SETTINGS_PAGE.SESSIONS_COUNT", { count: sessions.length })}</span>
      </div>

      {message && (
        <Alert variant={message.variant} onClose={() => setMessage(null)} dismissible>
          {message.text}
        </Alert>
      )}

      {data && !data.currentSessionTracked && <Alert variant="info">{t("SETTINGS_PAGE.SESSIONS_UNTRACKED")}</Alert>}

      <div className="sessions-toolbar">
        {data?.canManageAll && (
          <Form.Select className="sessions-scope" value={scope} onChange={(event) => setScope(event.target.value)} aria-label={t("SETTINGS_PAGE.SESSIONS_SCOPE")}>
            <option value="mine">{t("SETTINGS_PAGE.SESSIONS_SCOPE_MINE")}</option>
            <option value="all">{t("SETTINGS_PAGE.SESSIONS_SCOPE_ALL")}</option>
          </Form.Select>
        )}
        <Button variant="outline-danger" disabled={!otherOwnCount || Boolean(busy)} onClick={revokeOthers}>
          {busy === "others" ? <Spinner animation="border" size="sm" /> : <LogoutBoxRLineIcon size={17} />}
          {t("SETTINGS_PAGE.SESSIONS_REVOKE_OTHERS")}
        </Button>
      </div>

      {sessions.length ? (
        <div className="api-key-list">
          {sessions.map((session) => {
            const DeviceIcon = session.client === "app" ? SmartphoneLineIcon : ComputerLineIcon;
            return (
              <article className={`api-key-card${session.current ? " is-current" : ""}`} key={session.id}>
                <div className="api-key-icon">
                  <DeviceIcon size={20} />
                </div>
                <div className="api-key-main">
                  <strong>
                    {session.device}
                    {session.clientVersion ? ` (${session.clientVersion})` : ""}
                    {session.current && <span className="sessions-current-badge">{t("SETTINGS_PAGE.SESSIONS_THIS_DEVICE")}</span>}
                  </strong>
                  {scope === "all" && <span className="api-key-meta">{session.userName || session.userKey}</span>}
                  <span className="api-key-meta">
                    {t("SETTINGS_PAGE.SESSIONS_LAST_ACTIVE")}: {formatDate(session.lastSeenAt, "-")}
                    {session.ip ? ` · ${session.ip}` : ""}
                  </span>
                  <span className="api-key-meta">
                    {t("SETTINGS_PAGE.SESSIONS_SIGNED_IN")}: {formatDate(session.createdAt, "-")} · {t("SETTINGS_PAGE.SESSIONS_EXPIRES")}:{" "}
                    {formatDate(session.expiresAt, t("SETTINGS_PAGE.SESSIONS_NEVER"))}
                  </span>
                </div>
                <div className="api-key-actions">
                  {scope === "all" && !session.mine && (
                    <Button
                      variant="outline-danger"
                      disabled={Boolean(busy)}
                      onClick={() => revokeUser(session)}
                      title={t("SETTINGS_PAGE.SESSIONS_REVOKE_USER", { name: session.userName || session.userKey })}
                    >
                      <UserUnfollowLineIcon size={17} />
                    </Button>
                  )}
                  <Button variant="outline-danger" disabled={Boolean(busy)} onClick={() => revoke(session)} title={t("SETTINGS_PAGE.SESSIONS_REVOKE")}>
                    {busy === session.id ? <Spinner animation="border" size="sm" /> : <LogoutBoxRLineIcon size={17} />}
                  </Button>
                </div>
              </article>
            );
          })}
        </div>
      ) : (
        <div className="api-keys-empty">
          <ComputerLineIcon size={32} />
          <strong>{t("SETTINGS_PAGE.SESSIONS_EMPTY")}</strong>
        </div>
      )}

      {data?.canManageAll && (
        <section className="sessions-legacy">
          <div>
            <strong>{t("SETTINGS_PAGE.SESSIONS_LEGACY_TITLE")}</strong>
            <p>
              {t("SETTINGS_PAGE.SESSIONS_LEGACY_HINT")}
              {data.legacyRevokedAt ? ` ${t("SETTINGS_PAGE.SESSIONS_LEGACY_LAST", { date: formatDate(data.legacyRevokedAt, "") })}` : ""}
            </p>
          </div>
          <Button variant="outline-danger" disabled={Boolean(busy)} onClick={revokeLegacy}>
            {busy === "legacy" ? <Spinner animation="border" size="sm" /> : <LogoutBoxRLineIcon size={17} />}
            {t("SETTINGS_PAGE.SESSIONS_LEGACY_BUTTON")}
          </Button>
        </section>
      )}
    </div>
  );
}
