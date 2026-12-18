import { useEffect, useMemo, useRef, useState } from "react";
import axios from "../../../lib/axios_instance";
import { Alert, Button, Form, Spinner } from "react-bootstrap";
import { useTranslation } from "react-i18next";
import AddLineIcon from "remixicon-react/AddLineIcon";
import ClipboardLineIcon from "remixicon-react/ClipboardLineIcon";
import DeleteBinLineIcon from "remixicon-react/DeleteBinLineIcon";
import EyeLineIcon from "remixicon-react/EyeLineIcon";
import Key2LineIcon from "remixicon-react/Key2LineIcon";

import { copyText, expiryFromDateInput, findNewKey, isKeyExpired, toDateInputValue } from "../../../lib/api-key-reveal";

import "../../css/settings/apiKeys.css";
import ApiExplorer from "./apiExplorer";

const token = localStorage.getItem("token");

function authHeaders() {
  return {
    Authorization: `Bearer ${token}`,
    "Content-Type": "application/json",
  };
}

function maskKey(key = "") {
  if (key.length <= 12) {
    return key;
  }

  return `${key.slice(0, 8)} ... ${key.slice(-6)}`;
}

function formatExpiry(expiresAt, t) {
  if (!expiresAt) return t("SETTINGS_PAGE.API_KEY_NO_EXPIRY");
  const date = new Date(expiresAt);
  if (Number.isNaN(date.getTime())) return t("SETTINGS_PAGE.API_KEY_NO_EXPIRY");
  const label = date.toLocaleDateString();
  return isKeyExpired(expiresAt) ? t("SETTINGS_PAGE.API_KEY_EXPIRED_ON", { date: label }) : t("SETTINGS_PAGE.API_KEY_EXPIRES_ON", { date: label });
}

function formatLastUsed(value, neverLabel) {
  if (!value) return neverLabel;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return neverLabel;
  return date.toLocaleString();
}

export default function ApiKeys() {
  const { t } = useTranslation();
  const [keys, setKeys] = useState([]);
  const [name, setName] = useState("");
  const [scope, setScope] = useState("widgets");
  const [expiresOn, setExpiresOn] = useState("");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState(null);
  // Full key shown in a read-only field, so it can be copied by hand where the clipboard is blocked (plain HTTP).
  const [revealed, setRevealed] = useState(null);
  const revealInput = useRef(null);

  const sortedKeys = useMemo(() => [...keys].sort((a, b) => a.name.localeCompare(b.name)), [keys]);
  const today = toDateInputValue(new Date());

  async function fetchKeys() {
    try {
      const response = await axios.get("/api/keys", { headers: authHeaders() });
      setKeys(response.data || []);
    } catch (error) {
      setMessage({ variant: "danger", text: error.response?.data?.error || t("SETTINGS_PAGE.API_KEY_LOAD_ERROR") });
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    fetchKeys();
  }, []);

  useEffect(() => {
    if (revealed) {
      revealInput.current?.focus();
      revealInput.current?.select();
    }
  }, [revealed]);

  async function addKey(event) {
    event.preventDefault();
    if (!name.trim()) {
      setMessage({ variant: "danger", text: t("SETTINGS_PAGE.API_KEY_NAME_REQUIRED") });
      return;
    }

    try {
      setSaving(true);
      const response = await axios.post("/api/keys", { name: name.trim(), scope, expiresAt: expiryFromDateInput(expiresOn) }, { headers: authHeaders() });
      const nextKeys = response.data || [];
      setRevealed(findNewKey(keys, nextKeys));
      setKeys(nextKeys);
      setName("");
      setExpiresOn("");
      setMessage({ variant: "success", text: t("SETTINGS_PAGE.API_KEY_CREATED") });
    } catch (error) {
      setMessage({ variant: "danger", text: error.response?.data?.error || t("SETTINGS_PAGE.API_KEY_CREATE_ERROR") });
    } finally {
      setSaving(false);
    }
  }

  async function updateKey(keyValue, changes, savedText, errorText) {
    try {
      const response = await axios.patch("/api/keys", { key: keyValue, ...changes }, { headers: authHeaders() });
      setKeys(response.data || []);
      setMessage({ variant: "success", text: savedText });
    } catch (error) {
      setMessage({ variant: "danger", text: error.response?.data?.error || errorText });
    }
  }

  function changeScope(keyValue, nextScope) {
    return updateKey(keyValue, { scope: nextScope }, t("SETTINGS_PAGE.API_KEY_SCOPE_SAVED"), t("SETTINGS_PAGE.API_KEY_SCOPE_ERROR"));
  }

  function changeExpiry(keyValue, dateValue) {
    return updateKey(
      keyValue,
      { expiresAt: expiryFromDateInput(dateValue) },
      t("SETTINGS_PAGE.API_KEY_EXPIRY_SAVED"),
      t("SETTINGS_PAGE.API_KEY_EXPIRY_ERROR")
    );
  }

  async function deleteKey(keyValue) {
    try {
      await axios.delete("/api/keys", {
        headers: authHeaders(),
        data: { key: keyValue },
      });
      setKeys((currentKeys) => currentKeys.filter((key) => key.key !== keyValue));
      setRevealed((current) => (current?.key === keyValue ? null : current));
      setMessage({ variant: "success", text: t("SETTINGS_PAGE.API_KEY_DELETED") });
    } catch (error) {
      setMessage({ variant: "danger", text: error.response?.data?.error || t("SETTINGS_PAGE.API_KEY_DELETE_ERROR") });
    }
  }

  async function copyKey(apiKey) {
    if (await copyText(apiKey.key)) {
      setMessage({ variant: "success", text: t("SETTINGS_PAGE.API_KEY_COPIED") });
      return;
    }
    setRevealed(apiKey);
    setMessage({ variant: "warning", text: t("SETTINGS_PAGE.API_KEY_COPY_MANUAL") });
  }

  if (loading) {
    return (
      <div className="api-keys-page">
        <Spinner animation="border" />
      </div>
    );
  }

  return (
    <div className="api-keys-page">
      <div className="api-keys-header">
        <div>
          <h1>{t("SETTINGS_PAGE.API_KEYS")}</h1>
          <p>{t("SETTINGS_PAGE.API_KEY_INTRO")}</p>
        </div>
        <span className="api-keys-count">{t("SETTINGS_PAGE.API_KEY_COUNT", { count: keys.length })}</span>
      </div>

      {message && (
        <Alert variant={message.variant} onClose={() => setMessage(null)} dismissible>
          {message.text}
        </Alert>
      )}

      <Form className="api-key-create" onSubmit={addKey}>
        <div>
          <Form.Label>{t("SETTINGS_PAGE.API_KEY_NAME")}</Form.Label>
          <Form.Control value={name} onChange={(event) => setName(event.target.value)} placeholder={t("SETTINGS_PAGE.API_KEY_NAME_PLACEHOLDER")} />
        </div>
        <div>
          <Form.Label>{t("SETTINGS_PAGE.API_KEY_SCOPE")}</Form.Label>
          <Form.Select value={scope} onChange={(event) => setScope(event.target.value)}>
            <option value="widgets">{t("SETTINGS_PAGE.API_KEY_SCOPE_WIDGETS")}</option>
            <option value="widgets-write">{t("SETTINGS_PAGE.API_KEY_SCOPE_WRITE")}</option>
            <option value="full">{t("SETTINGS_PAGE.API_KEY_SCOPE_FULL")}</option>
          </Form.Select>
        </div>
        <div>
          <Form.Label>{t("SETTINGS_PAGE.API_KEY_EXPIRY")}</Form.Label>
          <Form.Control type="date" value={expiresOn} min={today} onChange={(event) => setExpiresOn(event.target.value)} />
        </div>
        <Button type="submit" disabled={saving}>
          {saving ? <Spinner animation="border" size="sm" /> : <AddLineIcon size={18} />}
          {t("SETTINGS_PAGE.API_KEY_ADD")}
        </Button>
      </Form>
      <p className="api-key-scope-help">{t("SETTINGS_PAGE.API_KEY_SCOPE_HELP")}</p>

      {revealed && (
        <section className="api-key-reveal" aria-live="polite">
          <div className="api-key-reveal-header">
            <strong>{t("SETTINGS_PAGE.API_KEY_REVEAL_TITLE", { name: revealed.name })}</strong>
            <p>{t("SETTINGS_PAGE.API_KEY_REVEAL_HINT")}</p>
          </div>
          <div className="api-key-reveal-row">
            <Form.Control
              ref={revealInput}
              readOnly
              value={revealed.key}
              onFocus={(event) => event.target.select()}
              onClick={(event) => event.target.select()}
              aria-label={t("SETTINGS_PAGE.API_KEY_REVEAL_TITLE", { name: revealed.name })}
              spellCheck={false}
            />
            <Button variant="outline-primary" onClick={() => copyKey(revealed)} title={t("SETTINGS_PAGE.API_KEY_COPY")}>
              <ClipboardLineIcon size={17} />
            </Button>
            <Button variant="outline-secondary" onClick={() => setRevealed(null)}>
              {t("SETTINGS_PAGE.API_KEY_REVEAL_DONE")}
            </Button>
          </div>
        </section>
      )}

      {sortedKeys.length ? (
        <div className="api-key-list">
          {sortedKeys.map((apiKey) => (
            <article className={`api-key-card${isKeyExpired(apiKey.expiresAt) ? " is-expired" : ""}`} key={apiKey.key}>
              <div className="api-key-icon">
                <Key2LineIcon size={20} />
              </div>
              <div className="api-key-main">
                <strong>
                  {apiKey.name}
                  {isKeyExpired(apiKey.expiresAt) && <span className="api-key-expired-badge">{t("SETTINGS_PAGE.API_KEY_EXPIRED")}</span>}
                </strong>
                <code>{maskKey(apiKey.key)}</code>
                <span className="api-key-meta">
                  {t("SETTINGS_PAGE.API_KEY_LAST_USED")}: {formatLastUsed(apiKey.lastUsed, t("SETTINGS_PAGE.API_KEY_NEVER_USED"))} · {formatExpiry(apiKey.expiresAt, t)}
                </span>
              </div>
              <div className="api-key-actions">
                <Form.Select
                  className="api-key-scope-select"
                  value={apiKey.scope === "widgets" || apiKey.scope === "widgets-write" ? apiKey.scope : "full"}
                  onChange={(event) => changeScope(apiKey.key, event.target.value)}
                  aria-label={t("SETTINGS_PAGE.API_KEY_SCOPE")}
                >
                  <option value="widgets">{t("SETTINGS_PAGE.API_KEY_SCOPE_WIDGETS")}</option>
                  <option value="widgets-write">{t("SETTINGS_PAGE.API_KEY_SCOPE_WRITE")}</option>
                  <option value="full">{t("SETTINGS_PAGE.API_KEY_SCOPE_FULL")}</option>
                </Form.Select>
                <Form.Control
                  type="date"
                  className="api-key-expiry-input"
                  value={toDateInputValue(apiKey.expiresAt)}
                  min={today}
                  onChange={(event) => changeExpiry(apiKey.key, event.target.value)}
                  aria-label={t("SETTINGS_PAGE.API_KEY_EXPIRY")}
                  title={t("SETTINGS_PAGE.API_KEY_EXPIRY_HELP")}
                />
                <Button
                  variant="outline-primary"
                  onClick={() => setRevealed(revealed?.key === apiKey.key ? null : apiKey)}
                  title={t("SETTINGS_PAGE.API_KEY_SHOW")}
                  aria-pressed={revealed?.key === apiKey.key}
                >
                  <EyeLineIcon size={17} />
                </Button>
                <Button variant="outline-primary" onClick={() => copyKey(apiKey)} title={t("SETTINGS_PAGE.API_KEY_COPY")}>
                  <ClipboardLineIcon size={17} />
                </Button>
                <Button variant="outline-danger" onClick={() => deleteKey(apiKey.key)} title={t("SETTINGS_PAGE.API_KEY_DELETE")}>
                  <DeleteBinLineIcon size={17} />
                </Button>
              </div>
            </article>
          ))}
        </div>
      ) : (
        <div className="api-keys-empty">
          <Key2LineIcon size={32} />
          <strong>{t("SETTINGS_PAGE.API_KEY_EMPTY")}</strong>
          <p>{t("SETTINGS_PAGE.API_KEY_EMPTY_HINT")}</p>
        </div>
      )}

      <ApiExplorer onMessage={setMessage} />
    </div>
  );
}
