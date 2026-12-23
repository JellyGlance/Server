// The companion app's own set-up link (Companion-App SettingsBackup.link / parseLink):
// jellyglance://setup?server=<encoded address>&insecure=<true|false>. Scanning it as a QR code, or
// opening it on the phone, fills in this server's address on the app's setup screen.
export function companionSetupLink(serverUrl, { insecure = false } = {}) {
  const server = String(serverUrl || "").trim().replace(/\/+$/, "");
  return `jellyglance://setup?server=${encodeURIComponent(server)}&insecure=${insecure ? "true" : "false"}`;
}

// The app accepts only http(s) addresses with a host and no user name or password in them.
export function isServerAddress(value) {
  try {
    const url = new URL(String(value || "").trim());
    return ["http:", "https:"].includes(url.protocol) && Boolean(url.hostname) && !url.username && !url.password;
  } catch {
    return false;
  }
}
