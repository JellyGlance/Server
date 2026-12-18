import { useEffect, useMemo, useState } from "react";
import axios from "../../../lib/axios_instance";
import { Alert, Spinner } from "react-bootstrap";
import { useTranslation } from "react-i18next";

import "../../css/settings/apiKeys.css";
import ApiKeyWidgets from "./apiKeyWidgets";
import { isKeyExpired } from "../../../lib/api-key-reveal";

const token = localStorage.getItem("token");

// Settings → Homarr & Homepage: the widget files, on their own page instead of under API keys.
export default function WidgetKit() {
  const { t } = useTranslation();
  const [keys, setKeys] = useState([]);
  const [loading, setLoading] = useState(true);
  const [message, setMessage] = useState(null);

  useEffect(() => {
    axios
      .get("/api/keys", { headers: { Authorization: `Bearer ${token}` } })
      .then((response) => setKeys(response.data || []))
      .catch((error) => setMessage({ variant: "danger", text: error.response?.data?.error || t("SETTINGS_PAGE.API_KEY_LOAD_ERROR") }))
      .finally(() => setLoading(false));
  }, [t]);

  // Expired keys would only produce widgets that answer 401, so they are left out of the picker.
  const usableKeys = useMemo(
    () => keys.filter((apiKey) => !isKeyExpired(apiKey.expiresAt)).sort((a, b) => a.name.localeCompare(b.name)),
    [keys]
  );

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
          <h1>{t("SETTINGS_PAGE.WIDGET_KIT_TAB")}</h1>
          <p>{t("SETTINGS_PAGE.WIDGET_KIT_PAGE_INTRO")}</p>
        </div>
      </div>

      {message && (
        <Alert variant={message.variant} onClose={() => setMessage(null)} dismissible>
          {message.text}
        </Alert>
      )}
      {!usableKeys.length && <Alert variant="warning">{t("SETTINGS_PAGE.WIDGET_KIT_NO_KEYS")}</Alert>}

      <ApiKeyWidgets keys={usableKeys} onMessage={setMessage} />
    </div>
  );
}
