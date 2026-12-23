import { useEffect, useState } from "react";
import baseUrl from "./baseurl";

let deferredPrompt = null;
let installed = false;
const listeners = new Set();
const notify = () => listeners.forEach((listener) => listener());

export function isStandalone() {
  return window.matchMedia?.("(display-mode: standalone)").matches || window.navigator.standalone === true;
}

// On Android the install prompts offer the JellyGlance companion app (an APK from its GitHub
// releases) instead of installing the web app.
export const COMPANION_APP_URL = "https://github.com/JellyGlance/Companion-App/releases/latest";

export function isAndroid() {
  const platform = window.navigator.userAgentData?.platform;
  if (platform) return /android/i.test(platform);
  return /android/i.test(window.navigator.userAgent || "");
}

export function isIos() {
  const ua = window.navigator.userAgent || "";
  return /iphone|ipad|ipod/i.test(ua) || (ua.includes("Macintosh") && navigator.maxTouchPoints > 1);
}

export function registerAppWorker() {
  if (!window.isSecureContext || !("serviceWorker" in navigator)) return;
  navigator.serviceWorker.register(`${baseUrl}/sw.js`, { scope: `${baseUrl}/` }).catch(() => undefined);
}

export function initPwaInstall() {
  window.addEventListener("beforeinstallprompt", (event) => {
    event.preventDefault();
    deferredPrompt = event;
    notify();
  });
  window.addEventListener("appinstalled", () => {
    deferredPrompt = null;
    installed = true;
    notify();
  });
  if (document.readyState === "complete") registerAppWorker();
  else window.addEventListener("load", registerAppWorker, { once: true });
}

export function useInstallPrompt() {
  const [, setTick] = useState(0);
  useEffect(() => {
    const listener = () => setTick((tick) => tick + 1);
    listeners.add(listener);
    return () => listeners.delete(listener);
  }, []);
  const standalone = installed || isStandalone();
  const androidApp = !standalone && isAndroid();
  const iosManual = !standalone && !androidApp && !deferredPrompt && isIos() && window.isSecureContext;
  return {
    canInstall: !standalone && !androidApp && Boolean(deferredPrompt),
    iosManual,
    androidApp,
    async install() {
      if (!deferredPrompt) return false;
      const prompt = deferredPrompt;
      deferredPrompt = null;
      prompt.prompt();
      const choice = await prompt.userChoice.catch(() => null);
      notify();
      return choice?.outcome === "accepted";
    },
  };
}
