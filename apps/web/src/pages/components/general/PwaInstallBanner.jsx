import { useState } from "react";
import { useTranslation } from "react-i18next";
import { COMPANION_APP_URL, useInstallPrompt } from "../../../lib/pwa-install";

const DISMISS_KEY = "jellyglance_pwa_install_dismissed";

// One shared install prompt (lib/pwa-install) so the banner and the "Install app" menu button never fight over the event.
export default function PwaInstallBanner({ enabled = true, viewerStart = false }) {
  const { t } = useTranslation();
  const { canInstall, iosManual, androidApp, install } = useInstallPrompt();
  const [dismissed, setDismissed] = useState(() => localStorage.getItem(DISMISS_KEY) === "true");

  if (!enabled || dismissed || (!canInstall && !iosManual && !androidApp)) return null;

  const dismiss = () => {
    localStorage.setItem(DISMISS_KEY, "true");
    setDismissed(true);
  };

  return (
    <div className="pwa-install-banner" role="status">
      <span>{androidApp ? t("PWA_INSTALL.ANDROID_APP") : iosManual ? t("PWA_INSTALL.IOS_HINT") : viewerStart ? t("PWA_INSTALL.VIEWER") : t("PWA_INSTALL.OPS")}</span>
      <div>
        {androidApp ? (
          <a className="pwa-install-link" href={COMPANION_APP_URL} target="_blank" rel="noopener noreferrer">
            {t("PWA_INSTALL.GET_APP")}
          </a>
        ) : null}
        {canInstall ? (
          <button type="button" onClick={() => install()}>
            {t("PWA_INSTALL.INSTALL")}
          </button>
        ) : null}
        <button type="button" className="is-quiet" onClick={dismiss}>
          {t("PWA_INSTALL.NOT_NOW")}
        </button>
      </div>
    </div>
  );
}
