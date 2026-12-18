// Absolute links and poster URLs for newsletter emails. Email clients will not
// send a session cookie, so artwork goes through the already-public image proxy
// and every href is rooted at a configured public base (or the request host in
// previews). When no base is available, callers should render a text fallback.

function trimBase(value) {
  let text = String(value || "").trim();
  while (text.endsWith("/")) text = text.slice(0, -1);
  return text;
}

function looksLikeHttpUrl(value) {
  return /^https?:\/\//i.test(String(value || "").trim());
}

function configuredPublicBase(settings = {}) {
  const env = trimBase(process.env.JS_PUBLIC_URL || process.env.JS_EXTERNAL_URL);
  if (looksLikeHttpUrl(env)) return env;
  const setting = trimBase(settings.EXTERNAL_URL || settings.externalUrl || settings.publicUrl || settings.PublicUrl);
  if (looksLikeHttpUrl(setting)) return setting;
  return "";
}

function resolvePublicBase({ assetBase = "", publicBase = "", settings = {} } = {}) {
  const configured = trimBase(publicBase) || configuredPublicBase(settings);
  if (looksLikeHttpUrl(configured)) return configured;
  const requestBase = trimBase(assetBase);
  if (looksLikeHttpUrl(requestBase)) return requestBase;
  return "";
}

function absoluteUrl(base, path) {
  const root = trimBase(base);
  if (!root || path == null || path === "") return "";
  const suffix = String(path).startsWith("/") ? path : `/${path}`;
  return `${root}${suffix}`;
}

function itemHref(base, itemId) {
  const id = String(itemId || "").trim();
  return id ? absoluteUrl(base, `/libraries/item/${encodeURIComponent(id)}`) : "";
}

function requestsHref(base, requestId) {
  const id = String(requestId || "").trim();
  return absoluteUrl(base, id ? `/requests?request=${encodeURIComponent(id)}` : "/requests");
}

function statusPageHref(base) {
  return absoluteUrl(base, "/status");
}

function posterSrc(base, itemId, { width = 200, quality = 80 } = {}) {
  const root = trimBase(base);
  const id = String(itemId || "").trim();
  if (!root || !id) return "";
  const fillWidth = Number.isFinite(Number(width)) ? Math.max(40, Math.min(800, Math.round(Number(width)))) : 200;
  const imageQuality = Number.isFinite(Number(quality)) ? Math.max(10, Math.min(100, Math.round(Number(quality)))) : 80;
  return `${root}/proxy/Items/Images/Primary/?id=${encodeURIComponent(id)}&fillWidth=${fillWidth}&quality=${imageQuality}`;
}

function backdropSrc(base, itemId, { width = 1200, quality = 70 } = {}) {
  const root = trimBase(base);
  const id = String(itemId || "").trim();
  if (!root || !id) return "";
  const fillWidth = Number.isFinite(Number(width)) ? Math.max(80, Math.min(1920, Math.round(Number(width)))) : 1200;
  const imageQuality = Number.isFinite(Number(quality)) ? Math.max(10, Math.min(100, Math.round(Number(quality)))) : 70;
  return `${root}/proxy/Items/Images/Backdrop/?id=${encodeURIComponent(id)}&fillWidth=${fillWidth}&quality=${imageQuality}`;
}

function safeHttpUrl(value) {
  const text = String(value || "").trim();
  if (!looksLikeHttpUrl(text)) return "";
  try {
    const url = new URL(text);
    if (url.protocol !== "http:" && url.protocol !== "https:") return "";
    return text;
  } catch {
    return "";
  }
}

module.exports = {
  trimBase,
  looksLikeHttpUrl,
  safeHttpUrl,
  configuredPublicBase,
  resolvePublicBase,
  absoluteUrl,
  itemHref,
  requestsHref,
  statusPageHref,
  posterSrc,
  backdropSrc,
};
