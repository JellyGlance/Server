import { useState } from "react";
import SmartphoneLineIcon from "remixicon-react/SmartphoneLineIcon";
import { COMPANION_APP_URL, useInstallPrompt } from "../../../lib/pwa-install";

export default function InstallAppButton({ className = "" }) {
  const { canInstall, iosManual, androidApp, install } = useInstallPrompt();
  const [showHint, setShowHint] = useState(false);
  if (androidApp) {
    return (
      <div className={`install-app ${className}`}>
        <a className="install-app-button" href={COMPANION_APP_URL} target="_blank" rel="noopener noreferrer" title="Get the JellyGlance companion app for Android">
          <SmartphoneLineIcon size={16} />
          <span>Get the Android app</span>
        </a>
      </div>
    );
  }
  if (!canInstall && !iosManual) return null;
  return (
    <div className={`install-app ${className}`}>
      <button type="button" className="install-app-button" onClick={() => (canInstall ? install() : setShowHint((value) => !value))} title="Install JellyGlance as an app">
        <SmartphoneLineIcon size={16} />
        <span>Install app</span>
      </button>
      {showHint ? <p className="install-app-hint">Tap the Share button in Safari, then choose &ldquo;Add to Home Screen&rdquo;.</p> : null}
    </div>
  );
}
