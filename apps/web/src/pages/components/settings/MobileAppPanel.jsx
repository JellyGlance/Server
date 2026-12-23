import { useEffect, useMemo, useState } from "react";
import { Button, Form } from "react-bootstrap";
import QRCode from "qrcode";
import ClipboardLineIcon from "remixicon-react/ClipboardLineIcon";
import DownloadLineIcon from "remixicon-react/DownloadLineIcon";
import SmartphoneLineIcon from "remixicon-react/SmartphoneLineIcon";
import axios from "../../../lib/axios_instance";
import baseUrl from "../../../lib/baseurl";
import { companionSetupLink, isServerAddress } from "../../../lib/companion-setup-link";
import { COMPANION_APP_URL } from "../../../lib/pwa-install";

function defaultServerUrl() {
  return `${window.location.origin}${baseUrl || ""}`.replace(/\/+$/, "");
}

function formatDate(value) {
  if (!value) return "-";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "-" : date.toLocaleString();
}

export default function MobileAppPanel() {
  const [serverUrl, setServerUrl] = useState(defaultServerUrl);
  const [qr, setQr] = useState("");
  const [copied, setCopied] = useState(false);
  const [devices, setDevices] = useState(null);

  const validUrl = isServerAddress(serverUrl);
  const link = useMemo(() => companionSetupLink(serverUrl), [serverUrl]);

  useEffect(() => {
    if (!validUrl) {
      setQr("");
      return undefined;
    }
    let cancelled = false;
    QRCode.toDataURL(link, { margin: 1, width: 220, errorCorrectionLevel: "M" })
      .then((url) => !cancelled && setQr(url))
      .catch(() => !cancelled && setQr(""));
    return () => {
      cancelled = true;
    };
  }, [link, validUrl]);

  // App sign-ins (Settings > Sessions); admins see everyone's.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const first = await axios.get("/api/login-sessions");
        const all = first.data?.canManageAll ? await axios.get("/api/login-sessions", { params: { scope: "all" } }) : first;
        if (!cancelled) setDevices((all.data?.sessions || []).filter((session) => session.client === "app"));
      } catch {
        if (!cancelled) setDevices([]);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  async function copyLink() {
    try {
      await navigator.clipboard.writeText(link);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
    }
  }

  return (
    <section className="notification-panel mobile-app-panel">
      <div className="notification-panel-title">
        <SmartphoneLineIcon size={20} />
        <h3>Mobile app</h3>
      </div>
      <p className="notification-device-copy">
        Alerts on your phone come from the JellyGlance companion app for Android. It uses the notification settings on this page, so changing them here or in
        the app changes both. Get the app, then scan the code below on the phone (or open the link there) to set it up with this server.
      </p>
      <div className="mobile-app-grid">
        <div className="mobile-app-qr">
          {qr ? <img src={qr} alt="QR code that sets up the JellyGlance app with this server" width={220} height={220} /> : <span>Enter a valid server address</span>}
        </div>
        <div className="mobile-app-actions">
          <Button as="a" href={COMPANION_APP_URL} target="_blank" rel="noopener noreferrer" variant="primary">
            <DownloadLineIcon size={17} /> Get the Android app
          </Button>
          <Form.Group>
            <Form.Label>Server address for the app</Form.Label>
            <Form.Control value={serverUrl} onChange={(event) => setServerUrl(event.target.value)} spellCheck={false} />
            <Form.Text>Use the address the phone can reach, such as your public HTTPS address.</Form.Text>
          </Form.Group>
          <div className="mobile-app-link">
            <a href={validUrl ? link : undefined}>Open set-up link on this phone</a>
            <Button type="button" variant="outline-secondary" size="sm" disabled={!validUrl} onClick={copyLink}>
              <ClipboardLineIcon size={15} /> {copied ? "Copied" : "Copy link"}
            </Button>
          </div>
        </div>
      </div>
      <div className="mobile-app-devices">
        <strong>Phones signed in to the app</strong>
        {devices === null ? (
          <p className="notification-device-copy">Loading…</p>
        ) : devices.length ? (
          <ul>
            {devices.map((device) => (
              <li key={device.id}>
                <span>
                  {device.device}
                  {device.clientVersion ? ` (${device.clientVersion})` : ""}
                  {device.userName ? ` · ${device.userName}` : ""}
                </span>
                <small>Last active {formatDate(device.lastSeenAt)}</small>
              </li>
            ))}
          </ul>
        ) : (
          <p className="notification-device-copy">No phones are signed in to the app yet. Manage sign-ins in Settings → Sessions.</p>
        )}
      </div>
    </section>
  );
}
