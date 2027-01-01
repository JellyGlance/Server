import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import LockPasswordLineIcon from "remixicon-react/LockPasswordLineIcon";
import axios from "../../../lib/axios_instance";
import "../../css/settings/locked-secrets.css";

// Shown after a backup from another server is restored: its saved keys (integrations, webhooks, SMTP,
// OIDC) were encrypted with that server's JWT_SECRET, so this one cannot read them until the old
// secret is given once. Renders nothing when every saved key is readable.
export default function LockedSecretsNotice({ onUnlocked }) {
  const { t } = useTranslation();
  const [status, setStatus] = useState(null);
  const [secret, setSecret] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState(null);

  // A failed refresh keeps the last known status, so the unlock form does not vanish while keys are
  // still locked. 403 (not Owner/Admin) hides the card.
  async function refresh() {
    try {
      const { data } = await axios.get("/backup/secrets/status");
      setStatus(data);
    } catch (error) {
      if (error.response?.status === 403) setStatus(null);
    }
  }

  useEffect(() => {
    refresh();
    // A restore can bring in keys from another server; check again when one finishes.
    window.addEventListener("jellyglance-backup-restored", refresh);
    return () => window.removeEventListener("jellyglance-backup-restored", refresh);
  }, []);

  async function unlock(event) {
    event.preventDefault();
    if (!secret.trim()) return;
    setBusy(true);
    setMessage(null);
    try {
      const { data } = await axios.post("/backup/secrets/unlock", { secret });
      setSecret("");
      setMessage({ tone: "success", text: t("LOCKED_SECRETS.UNLOCKED", { count: data.unlocked }) });
      // The unlock response already knows what is left; the refresh only confirms it.
      setStatus((current) => ({ ...(current || {}), locked: Number(data.stillLocked || 0) }));
      await refresh();
      onUnlocked?.(data);
    } catch (error) {
      setMessage({ tone: "error", text: error.response?.data?.error || t("LOCKED_SECRETS.FAILED") });
    } finally {
      setBusy(false);
    }
  }

  if (!status?.locked && message?.tone !== "success") return null;

  return (
    <section className={`locked-secrets${status?.locked ? "" : " is-done"}`} aria-labelledby="locked-secrets-title">
      <LockPasswordLineIcon size={22} aria-hidden="true" />
      <div className="locked-secrets-body">
        <strong id="locked-secrets-title">
          {status?.locked ? t("LOCKED_SECRETS.TITLE", { count: status.locked }) : t("LOCKED_SECRETS.ALL_UNLOCKED")}
        </strong>
        {status?.locked ? (
          <>
            <p>{t("LOCKED_SECRETS.BODY")}</p>
            <form className="locked-secrets-form" onSubmit={unlock}>
              <input
                type="password"
                autoComplete="off"
                value={secret}
                onChange={(event) => setSecret(event.target.value)}
                placeholder={t("LOCKED_SECRETS.PLACEHOLDER")}
                aria-label={t("LOCKED_SECRETS.PLACEHOLDER")}
                disabled={busy}
              />
              <button type="submit" disabled={busy || !secret.trim()}>
                {busy ? t("LOCKED_SECRETS.UNLOCKING") : t("LOCKED_SECRETS.UNLOCK")}
              </button>
            </form>
            <small>{t("LOCKED_SECRETS.NOTE")}</small>
          </>
        ) : null}
        {message ? <p className={`locked-secrets-message is-${message.tone}`} role="status">{message.text}</p> : null}
      </div>
    </section>
  );
}
