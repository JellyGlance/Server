import { useEffect, useId, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import AddLineIcon from "remixicon-react/AddLineIcon";
import ArrowDownSLineIcon from "remixicon-react/ArrowDownSLineIcon";
import CloseLineIcon from "remixicon-react/CloseLineIcon";
import SearchLineIcon from "remixicon-react/SearchLineIcon";
import CheckboxCircleFillIcon from "remixicon-react/CheckboxCircleFillIcon";
import CheckboxCircleLineIcon from "remixicon-react/CheckboxCircleLineIcon";
import DeleteBinLineIcon from "remixicon-react/DeleteBinLineIcon";
import EditLineIcon from "remixicon-react/EditLineIcon";
import ErrorWarningFillIcon from "remixicon-react/ErrorWarningFillIcon";
import ClipboardLineIcon from "remixicon-react/ClipboardLineIcon";
import DownloadCloud2FillIcon from "remixicon-react/DownloadCloud2FillIcon";
import EyeFillIcon from "remixicon-react/EyeFillIcon";
import EyeOffFillIcon from "remixicon-react/EyeOffFillIcon";
import HeartPulseLineIcon from "remixicon-react/HeartPulseLineIcon";
import Plug2FillIcon from "remixicon-react/Plug2FillIcon";
import PulseLineIcon from "remixicon-react/PulseLineIcon";
import UploadCloud2LineIcon from "remixicon-react/UploadCloud2LineIcon";
import axios from "../lib/axios_instance";
import baseUrl from "../lib/baseurl";
import { useTranslation } from "react-i18next";
import { formatDate as formatLocaleDate } from "../lib/format-date";
import { loadSavedIntegrations, saveSavedIntegrations } from "../lib/integrations-storage";
import JellyfinIntegrationSettings from "./components/settings/JellyfinIntegrationSettings";
import "./css/integrations.css";
import "./css/integrations-redesign.css";
import { selfhstIconUrl } from "../lib/selfhst-icons";
import { lookAssets, resolveLook } from "../lib/blobbo-looks";
import { getPrefs } from "../lib/blobbo-prefs";
import {
  configuredFirst,
  credentialState,
  displayUrl,
  filterApps,
  appDisplayName,
  groupArrApps,
  healthSummary,
  healthTimeline,
  failingInstanceIds,
  integrationState,
  markFailingChecks,
  isLiveConnected,
  recentChecks,
  summarizeStates,
  urlStatus,
} from "../lib/integrations-view";
import BlobboLook from "./components/general/BlobboLook";

const iconUrl = (slug) => {
  const safe = String(slug || "sonarr")
    .toLowerCase()
    .replace(/[^a-z0-9-]/g, "");
  const iconSlug = /^[a-z0-9][a-z0-9-]{0,63}$/.test(safe) ? safe : "sonarr";
  return selfhstIconUrl(iconSlug);
};
const tdarrLogoUrl = "https://home.tdarr.io/static/media/logo3-min.246d6df44c7f16ddebaf.png";
const sickChillLogoUrl = "https://cdn.jsdelivr.net/gh/walkxcode/dashboard-icons/png/sickchill.png";
const integrationTabItems = [
  ["media-server", "Media Server"],
  ["automation", "Arr Apps"],
  ["seerr", "Seerr Apps"],
  ["downloads", "Download Clients"],
  ["invites", "3rd party apps"],
  ["metadata", "Metadata"],
];
const integrationTabLabelKeys = {
  "media-server": "INTEGRATIONS_PAGE.TABS.MEDIA_SERVER",
  automation: "INTEGRATIONS_PAGE.TABS.AUTOMATION",
  seerr: "INTEGRATIONS_PAGE.TABS.SEERR",
  downloads: "INTEGRATIONS_PAGE.TABS.DOWNLOADS",
  invites: "INTEGRATIONS_PAGE.TABS.INVITES",
  metadata: "INTEGRATIONS_PAGE.TABS.METADATA",
};
const arrGroupKeys = {
  library: "INTEGRATIONS_PAGE.GROUPS.LIBRARY",
  indexers: "INTEGRATIONS_PAGE.GROUPS.INDEXERS",
  tvAlternative: "INTEGRATIONS_PAGE.GROUPS.TV_ALTERNATIVE",
};
const integrationTabKeys = integrationTabItems.map(([key]) => key);

function normalizeIntegrationTabSlug(value = "") {
  const normalized = String(value || "")
    .replace(/^#\/?/, "")
    .trim()
    .toLowerCase();
  const aliases = {
    media: "media-server",
    mediaserver: "media-server",
    "media-server": "media-server",
    jellyfin: "media-server",
    arr: "automation",
    arrapps: "automation",
    "arr-apps": "automation",
    automation: "automation",
    jellyseerr: "seerr",
    overseerr: "seerr",
    seerr: "seerr",
    download: "downloads",
    downloads: "downloads",
    "download-clients": "downloads",
    clients: "downloads",
    invite: "invites",
    invites: "invites",
    "invites-transcodes": "invites",
    transcodes: "invites",
    tdarr: "invites",
    metadata: "metadata",
    tmdb: "metadata",
    "metadata-providers": "metadata",
  };
  return aliases[normalized] || (integrationTabKeys.includes(normalized) ? normalized : "");
}

// Shown names come from the shared helper, so the cards and the search agree (Seerr/Overseerr).
const appName = appDisplayName;

const automationApps = [
  { name: "Sonarr", slug: "sonarr", purpose: "Series automation", accent: "#35c5f4" },
  { name: "SickChill", slug: "sickchill", purpose: "Series automation", accent: "#d35b5b" },
  { name: "Radarr", slug: "radarr", purpose: "Movie automation", accent: "#f4c430" },
  { name: "Lidarr", slug: "lidarr", purpose: "Music automation", accent: "var(--secondary-color)" },
  { name: "Readarr", slug: "readarr", purpose: "Book automation", accent: "#e8a87c" },
  { name: "Whisparr", slug: "whisparr", purpose: "Adult content automation", accent: "#e0567f" },
  { name: "Prowlarr", slug: "prowlarr", purpose: "Indexer management", accent: "#4aa8f0" },
  { name: "Bazarr", slug: "bazarr", purpose: "Subtitle automation", accent: "#84d160" },
  { name: "Jellyseerr", slug: "jellyseerr", purpose: "Request management", accent: "#6366f1" },
  { name: "Overseerr", slug: "overseerr", purpose: "Request management", accent: "#7dd3fc" },
];

const downloadClientOptions = [
  { name: "qBittorrent", slug: "qbittorrent", protocol: "Torrent", auth: "userpass" },
  { name: "Transmission", slug: "transmission", protocol: "Torrent", auth: "userpass" },
  { name: "Deluge", slug: "deluge", protocol: "Torrent", auth: "password" },
  { name: "SABnzbd", slug: "sabnzbd", protocol: "Usenet" },
  { name: "NZBGet", slug: "nzbget", protocol: "Usenet", auth: "userpass", authHint: "Use the Restricted username and password from NZBGet Settings > Security." },
  { name: "rTorrent", slug: "rtorrent", protocol: "Torrent", auth: "userpass" },
  { name: "BitTorrent", slug: null, protocol: "Torrent" },
];

// Saved clients keep the fields they were created with, so look the auth style up from the catalog too.
function downloadClientAuth(app = {}) {
  const slug = String(app.slug || app.name || "").toLowerCase();
  const option = downloadClientOptions.find((item) => item.slug && slug.includes(item.slug));
  return { auth: option?.auth || app.auth, authHint: option?.authHint || app.authHint };
}

const thirdPartyOptions = [
  { name: "Tdarr", slug: "tdarr", purpose: "Active transcodes", accent: "var(--primary-light-color)", secretOptional: true },
  { name: "Wizarr", slug: "wizarr", purpose: "Jellyfin invite links", accent: "#8b5cf6" },
  { name: "Maintainerr", slug: "maintainerr", purpose: "Cleanup schedule", accent: "#1abca1" },
  { name: "Unpackerr", slug: "unpackerr", purpose: "Extract status", accent: "#f59e0b", secretOptional: true },
  { name: "Kometa", slug: "kometa", purpose: "Collections and overlays", accent: "#ec4899", secretOptional: true },
  { name: "Notifiarr", slug: "notifiarr", purpose: "Arr notify status", accent: "#f97316" },
  { name: "Recyclarr", slug: "recyclarr", purpose: "Arr config health", accent: "#22d3ee", secretOptional: true },
  { name: "autobrr", slug: "autobrr", purpose: "Filter hits", accent: "#fb7185" },
  { name: "Cleanuparr", slug: "cleanuparr", purpose: "Strikes, cleanup and health", accent: "#38bdf8" },
  { name: "Audiobookshelf", slug: "audiobookshelf", purpose: "Audiobook listening", accent: "#e0b865", secretLabel: "API token" },
];
const seerrAppNames = new Set(["seerr", "jellyseerr", "overseerr"]);
const firstRunIntegrationPickerOptions = [
  ...automationApps.map((app) => ({
    ...app,
    key: `arr:${app.slug}`,
    label: appName(app),
    description: app.purpose,
    kind: seerrAppNames.has(app.slug) ? "Requests" : "Arr Apps",
  })),
  ...thirdPartyOptions.map((app) => ({ ...app, key: `third:${app.slug}`, label: app.name, description: app.purpose, kind: "3rd party apps" })),
  ...downloadClientOptions.map((app) => ({ ...app, key: `download:${app.name}`, label: app.name, description: app.protocol, kind: "Download Clients" })),
];

// First-run setup walks through the picker options one group at a time.
const firstRunGroups = [
  { id: "arr", kind: "Arr Apps", label: "Arr apps", hint: "Library automation, indexers and subtitles." },
  { id: "requests", kind: "Requests", label: "Requests", hint: "Jellyseerr or Seerr/Overseerr, so requests show up in JellyGlance." },
  { id: "download", kind: "Download Clients", label: "Download clients", hint: "Torrent and Usenet clients. Add the same one more than once if you run several." },
  { id: "third", kind: "3rd party apps", label: "Other apps", hint: "Extra apps JellyGlance can show status for." },
];

// Other apps are shown in small labelled sections during first-run setup.
const firstRunOtherSections = [
  { label: "Media and transcoding", slugs: ["tdarr", "unpackerr", "kometa"] },
  { label: "Users and invites", slugs: ["wizarr"] },
  { label: "Cleanup", slugs: ["maintainerr", "cleanuparr"] },
  { label: "Arr helpers", slugs: ["notifiarr", "recyclarr", "autobrr"] },
  { label: "Audiobooks", slugs: ["audiobookshelf"] },
];

// The 3rd party tab reuses the first-run sections so the same apps sit together in both places.
function groupThirdPartyApps(apps = []) {
  const slugOf = (app) => String(app?.slug || app?.name || "").trim().toLowerCase();
  const claimed = new Set();
  const groups = firstRunOtherSections
    .map((section, index) => {
      const members = apps.filter((app) => section.slugs.includes(slugOf(app)));
      members.forEach((app) => claimed.add(app));
      return { id: `third-${index}`, label: section.label, apps: members };
    })
    .filter((group) => group.apps.length);
  const rest = apps.filter((app) => !claimed.has(app));
  if (rest.length) groups.push({ id: "third-other", label: "Other apps", apps: rest });
  return groups;
}

const initialThirdPartyApps = thirdPartyOptions.map((app, index) => ({
  ...app,
  instanceId: `${app.name}-${index}`,
  connected: false,
  values: {},
}));

const initialAutomationApps = automationApps.map((app, index) => ({
  ...app,
  instanceId: `${app.name}-${index}`,
  connected: false,
  values: {},
}));

const repeatableArrApps = automationApps.filter((app) =>
  ["sonarr", "radarr", "lidarr", "readarr", "whisparr", "prowlarr", "bazarr"].includes(app.slug)
);

function arrKind(app) {
  return String(app?.slug || app?.name || "").trim().toLowerCase();
}

function arrDisplayName(app) {
  const label = String(app?.values?.label || "").trim();
  return label || appName(app) || "Arr";
}

function nextArrLabel(name, existing = []) {
  const used = new Set(existing.map((app) => arrDisplayName(app).toLowerCase()));
  if (!used.has(String(name).toLowerCase())) return name;
  let n = 2;
  while (used.has(`${name} ${n}`.toLowerCase())) n += 1;
  return `${name} ${n}`;
}

function pairedIdList(value) {
  const list = Array.isArray(value) ? value : typeof value === "string" ? value.split(",") : [];
  return list.map((id) => String(id || "").trim()).filter(Boolean);
}

// Sonarr and Radarr instances a Bazarr can be paired with.
function bazarrPairOptions(apps = []) {
  return apps
    .filter((app) => ["sonarr", "radarr"].includes(arrKind(app)) && integrationState(app) !== "unset")
    .map((app) => ({ instanceId: app.instanceId, label: arrDisplayName(app) }));
}

function isExtraArrInstance(app, all = []) {
  return all.filter((item) => arrKind(item) === arrKind(app)).length > 1;
}

const defaultAgentOptions = {
  tv: ["Sonarr", "SickChill"],
  movies: ["Radarr"],
  videos: ["Lidarr"],
};

const defaultAgentMeta = {
  Sonarr: { slug: "sonarr", accent: "#35c5f4", role: "Series automation" },
  SickChill: { slug: "sickchill", accent: "#d35b5b", role: "Series automation" },
  Radarr: { slug: "radarr", accent: "#f4c430", role: "Movie automation" },
  Tdarr: { slug: "tdarr", accent: "#38bdf8", role: "Media processing" },
  Lidarr: { slug: "lidarr", accent: "var(--secondary-color)", role: "Music automation" },
  Readarr: { slug: "readarr", accent: "#e8a87c", role: "Book automation" },
  Whisparr: { slug: "whisparr", accent: "#e0567f", role: "Adult content automation" },
  Jellyfin: { slug: "jellyfin", accent: "#8b5cf6", role: "Media server" },
};


function isSeerrApp(app) {
  return seerrAppNames.has(String(app.name || app.slug || "").toLowerCase());
}

function normalizeAutomationApps(savedApps) {
  const automationSavedApps = Array.isArray(savedApps)
    ? savedApps.filter((app) => !["tdarr", "wizarr"].includes(String(app.name || app.slug || "").toLowerCase()))
    : [];
  if (!automationSavedApps.length) {
    return initialAutomationApps;
  }

  const savedKinds = new Set(automationSavedApps.map((app) => arrKind(app)).filter(Boolean));
  const missingDefaults = initialAutomationApps.filter((app) => !savedKinds.has(arrKind(app)));
  return [...automationSavedApps, ...missingDefaults];
}

function normalizeThirdPartyApps(savedApps, legacyAutomationApps = []) {
  const byName = new Map();
  const addUnique = (apps = []) => {
    apps.forEach((app) => {
      const name = String(app.name || app.slug || "").trim().toLowerCase();
      if (name && !byName.has(name)) byName.set(name, app);
    });
  };

  addUnique(Array.isArray(savedApps) ? savedApps : []);
  addUnique(
    Array.isArray(legacyAutomationApps)
      ? legacyAutomationApps.filter((app) => ["tdarr", "wizarr"].includes(String(app.name || app.slug || "").toLowerCase()))
      : []
  );

  const savedThirdPartyApps = [...byName.values()];
  if (!savedThirdPartyApps.length) {
    return initialThirdPartyApps;
  }

  const savedNames = new Set(savedThirdPartyApps.map((app) => String(app.name || "").toLowerCase()));
  const missingDefaults = initialThirdPartyApps.filter((app) => !savedNames.has(app.name.toLowerCase()));
  return [...savedThirdPartyApps, ...missingDefaults];
}

function AppIcon({ app }) {
  const [imageFailed, setImageFailed] = useState(false);
  const normalizedName = String(app.name || "").toLowerCase();
  const fallback = <span className="integration-fallback-icon">{app.name.slice(0, 2)}</span>;
  if (imageFailed) return fallback;

  if (normalizedName.includes("tdarr")) {
    return <img src={tdarrLogoUrl} alt="" loading="lazy" decoding="async" onError={() => setImageFailed(true)} />;
  }

  const iconSlug =
    normalizedName.includes("home assistant") || normalizedName.includes("hacs")
      ? "home-assistant"
      : app.slug;

  if (!iconSlug) {
    return fallback;
  }

  const source = normalizedName.includes("sickchill") ? sickChillLogoUrl : iconUrl(iconSlug);
  return <img src={source} alt="" loading="lazy" decoding="async" onError={() => setImageFailed(true)} />;
}

function formatHealthDate(value) {
  return formatLocaleDate(value, {
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  }, { fallback: "Never" });
}

// Shows where Cleanuparr should send notifications (its Gotify provider) and the token it must use.
function CleanuparrReceiver({ onCopySecret }) {
  const [receiver, setReceiver] = useState(null);
  const [error, setError] = useState("");
  const headers = { Authorization: `Bearer ${localStorage.getItem("token")}` };
  const serverUrl = new URL(`${String(baseUrl || "").replace(/\/+$/, "")}/cleanuparr`, window.location.origin).href;

  useEffect(() => {
    axios
      .get("/api/integrations/cleanuparr/webhook", { headers })
      .then((response) => setReceiver(response.data))
      .catch(() => setError("Unable to load the notification receiver"));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- load once
  }, []);

  async function rotate() {
    try {
      const response = await axios.post("/api/integrations/cleanuparr/webhook/rotate", {}, { headers });
      setReceiver((current) => ({ ...(current || {}), ...response.data }));
    } catch {
      setError("Unable to rotate the token");
    }
  }

  return (
    <div className="integration-receiver">
      <strong>Notifications from Cleanuparr</strong>
      <small>
        In Cleanuparr, add a <b>Gotify</b> notification provider with these values and enable Failed Import, Stalled, Slow, Errored
        Strike, Queue Item Deleted, Download Cleaned and Download Stopped. Failed imports, errored downloads and repeated stalls become
        alerts here; everything else is shown on the Downloads page.
      </small>
      <label>
        Server URL
        <span className="integration-secret-field">
          <input value={serverUrl} readOnly />
          <button type="button" title="Copy server URL" onClick={() => onCopySecret(serverUrl)}>
            <ClipboardLineIcon size={17} />
          </button>
        </span>
      </label>
      <label>
        Application token
        <span className="integration-secret-field">
          <input value={receiver?.token || ""} readOnly placeholder={error || "Loading..."} />
          <button type="button" title="Copy token" onClick={() => onCopySecret(receiver?.token || "")} disabled={!receiver?.token}>
            <ClipboardLineIcon size={17} />
          </button>
        </span>
      </label>
      <div className="integration-actions integration-receiver-rotate">
        <button type="button" onClick={rotate}>
          New token
        </button>
      </div>
    </div>
  );
}

function StatusPill({ state, label }) {
  const Icon = state === "connected" ? CheckboxCircleFillIcon : state === "attention" || state === "error" ? ErrorWarningFillIcon : null;
  return (
    <span className={`jg-int-pill is-${state}`}>
      {Icon ? <Icon size={13} aria-hidden="true" /> : <span className="jg-int-pill-dot" aria-hidden="true" />}
      <span>{label}</span>
    </span>
  );
}

// Last check, percent healthy and a small uptime strip, from the Health History of one app.
function HealthCell({ entries }) {
  const { t } = useTranslation();
  const summary = healthSummary(entries);
  if (!summary.total) return <span className="jg-int-muted">{t("INTEGRATIONS_PAGE.HEALTH.NONE")}</span>;
  const strip = healthTimeline(entries);
  const latestOk = Boolean(summary.latest?.ok);
  return (
    <div className="jg-int-health-cell">
      <span
        className="jg-int-spark"
        role="img"
        aria-label={t("INTEGRATIONS_PAGE.HEALTH.STRIP", { percent: summary.percent, count: summary.total })}
      >
        {strip.map((entry, index) => (
          <i key={`${entry.checkedAt || index}-${index}`} className={entry.ok ? "is-ok" : "is-error"} title={`${formatHealthDate(entry.checkedAt)} · ${entry.ok ? t("INTEGRATIONS_PAGE.HEALTH.OK") : t("INTEGRATIONS_PAGE.HEALTH.FAILED")}`} />
        ))}
      </span>
      <small className={latestOk ? "" : "is-error"}>
        {summary.failingSince
          ? t("INTEGRATIONS_PAGE.HEALTH.FAILING_SINCE", { date: formatHealthDate(summary.failingSince) })
          : t("INTEGRATIONS_PAGE.HEALTH.SUMMARY", { percent: summary.percent, date: formatHealthDate(summary.latest?.checkedAt) })}
      </small>
    </div>
  );
}

// Empty state with Blobbo on the mild idle (still when motion is reduced). Decorative only.
function IntegrationEmpty({ title, children, action = null }) {
  const reduced = typeof window !== "undefined" && Boolean(window.matchMedia?.("(prefers-reduced-motion: reduce)").matches);
  const art = lookAssets(resolveLook(getPrefs()).id);
  return (
    <div className="jg-int-empty">
      <span className="jg-int-empty-art" aria-hidden="true">
        <BlobboLook svg={art.svg} still={art.still} size={72} animate={!reduced} />
      </span>
      <strong>{title}</strong>
      <span>{children}</span>
      {action}
    </div>
  );
}

function SectionHead({ title, description, aside = null, level = 2 }) {
  const Heading = `h${level}`;
  return (
    <div className="jg-int-section-head">
      <div>
        <Heading>{title}</Heading>
        {description ? <p>{description}</p> : null}
      </div>
      {aside}
    </div>
  );
}

// Menu of apps to add: logo, name and what it does, one step instead of pick-then-add.
function AddMenu({ label, buttonLabel, options, onPick }) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef(null);
  const buttonRef = useRef(null);
  const menuId = useId();

  useEffect(() => {
    if (!open) return undefined;
    rootRef.current?.querySelector('[role="menuitem"]')?.focus();
    function onPointer(event) {
      if (rootRef.current && !rootRef.current.contains(event.target)) setOpen(false);
    }
    document.addEventListener("mousedown", onPointer);
    return () => document.removeEventListener("mousedown", onPointer);
  }, [open]);

  function onKeyDown(event) {
    const items = [...(rootRef.current?.querySelectorAll('[role="menuitem"]') || [])];
    const index = items.indexOf(document.activeElement);
    if (event.key === "Escape") {
      event.preventDefault();
      setOpen(false);
      buttonRef.current?.focus();
    } else if (event.key === "ArrowDown") {
      event.preventDefault();
      items[(index + 1) % items.length]?.focus();
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      items[(index - 1 + items.length) % items.length]?.focus();
    } else if (event.key === "Home") {
      event.preventDefault();
      items[0]?.focus();
    } else if (event.key === "End") {
      event.preventDefault();
      items[items.length - 1]?.focus();
    } else if (event.key === "Tab") {
      setOpen(false);
    }
  }

  return (
    <div className="jg-int-menu" ref={rootRef} onKeyDown={onKeyDown}>
      <button
        type="button"
        ref={buttonRef}
        className="jg-int-btn is-primary"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        onClick={() => setOpen(!open)}
      >
        <AddLineIcon size={15} aria-hidden="true" />
        {buttonLabel}
        <ArrowDownSLineIcon size={15} aria-hidden="true" />
      </button>
      {open ? (
        <ul id={menuId} role="menu" aria-label={label} className="jg-int-menu-list">
          {options.map((option) => (
            <li role="none" key={option.name}>
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setOpen(false);
                  onPick(option.name);
                }}
              >
                <span className="jg-int-logo is-small">
                  <AppIcon app={option} />
                </span>
                <span className="jg-int-menu-copy">
                  <strong>{option.name}</strong>
                  <small>{option.purpose || option.protocol || ""}</small>
                </span>
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

// Search box and status chips for the list tabs.
function FilterBar({ query, onQuery, status, onStatus, counts }) {
  const { t } = useTranslation();
  const searchId = useId();
  const chips = [
    ["all", t("INTEGRATIONS_PAGE.FILTER.ALL"), counts.total],
    ["connected", t("INTEGRATIONS_PAGE.STATUS.CONNECTED"), counts.connected],
    ["attention", t("INTEGRATIONS_PAGE.SUMMARY.ATTENTION"), counts.attention],
    ["unset", t("INTEGRATIONS_PAGE.SUMMARY.UNSET"), counts.unset],
  ];
  return (
    <div className="jg-int-filterbar">
      <div className="jg-int-search">
        <label className="jg-int-sr" htmlFor={searchId}>
          {t("INTEGRATIONS_PAGE.FILTER.SEARCH_LABEL")}
        </label>
        <SearchLineIcon size={15} aria-hidden="true" />
        <input
          id={searchId}
          type="search"
          value={query}
          onChange={(event) => onQuery(event.target.value)}
          placeholder={t("INTEGRATIONS_PAGE.FILTER.SEARCH_PLACEHOLDER")}
          autoComplete="off"
          spellCheck={false}
        />
        {query ? (
          <button type="button" onClick={() => onQuery("")} aria-label={t("INTEGRATIONS_PAGE.FILTER.CLEAR")} title={t("INTEGRATIONS_PAGE.FILTER.CLEAR")}>
            <CloseLineIcon size={15} aria-hidden="true" />
          </button>
        ) : null}
      </div>
      <div className="jg-int-chips" role="group" aria-label={t("INTEGRATIONS_PAGE.FILTER.STATUS_LABEL")}>
        {chips.map(([key, label, count]) => (
          <button
            type="button"
            key={key}
            className={`jg-int-chipbtn is-${key}${status === key ? " is-active" : ""}`}
            aria-pressed={status === key}
            onClick={() => onStatus(key)}
          >
            {label}
            <span>{count}</span>
          </button>
        ))}
      </div>
    </div>
  );
}

// What needs attention across every tab, one click to the row.
function AttentionStrip({ items, onJump, onRekey }) {
  const { t } = useTranslation();
  if (!items.length) return null;
  const shown = items.slice(0, 8);
  return (
    <section className="jg-int-attention" aria-label={t("INTEGRATIONS_PAGE.ATTENTION.TITLE", { count: items.length })}>
      <ErrorWarningFillIcon size={16} aria-hidden="true" />
      <strong>{t("INTEGRATIONS_PAGE.ATTENTION.TITLE", { count: items.length })}</strong>
      <ul>
        {shown.map(({ tab, app }) => (
          <li key={app.instanceId}>
            <button type="button" onClick={() => onJump(tab, app)} aria-label={t("INTEGRATIONS_PAGE.ATTENTION.JUMP", { name: app.values?.label || appName(app) })}>
              {app.values?.label || appName(app)}
            </button>
          </li>
        ))}
        {items.length > shown.length ? <li className="jg-int-attention-more">+{items.length - shown.length}</li> : null}
      </ul>
      {items.some(({ app }) => app.secretUnreadable) ? (
        <p className="jg-int-attention-note">
          {t("INTEGRATIONS_PAGE.ATTENTION.KEYS_UNREADABLE")}{" "}
          {onRekey ? (
            <button type="button" className="jg-int-btn jg-int-rekey-open" onClick={onRekey}>
              {t("INTEGRATIONS_PAGE.ATTENTION.REKEY_OPEN")}
            </button>
          ) : null}
        </p>
      ) : null}
    </section>
  );
}

// One form for every app whose saved key can no longer be decrypted, instead of editing them one by one.
function RekeyPanel({ apps, onSave, onCancel }) {
  const { t } = useTranslation();
  const uid = useId();
  const [values, setValues] = useState({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const filled = Object.values(values).filter((value) => String(value || "").trim()).length;

  async function submit(event) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      await onSave(values);
    } catch {
      setError(t("INTEGRATIONS_PAGE.ATTENTION.REKEY_FAILED"));
      setBusy(false);
    }
  }

  return (
    <form className="jg-int-rekey" onSubmit={submit} aria-labelledby={`${uid}-title`}>
      <h2 id={`${uid}-title`}>{t("INTEGRATIONS_PAGE.ATTENTION.REKEY_TITLE")}</h2>
      <p>{t("INTEGRATIONS_PAGE.ATTENTION.REKEY_HELP")}</p>
      <ul>
        {apps.map((app) => {
          const name = app.values?.label || appName(app);
          return (
            <li key={app.instanceId}>
              <label htmlFor={`${uid}-${app.instanceId}`}>
                <strong>{name}</strong>
                <small>{displayUrl(app.values?.url)}</small>
              </label>
              <input
                id={`${uid}-${app.instanceId}`}
                type="password"
                autoComplete="off"
                spellCheck={false}
                aria-label={t("INTEGRATIONS_PAGE.ATTENTION.REKEY_FIELD", { name })}
                value={values[app.instanceId] || ""}
                onChange={(event) => setValues((current) => ({ ...current, [app.instanceId]: event.target.value }))}
              />
            </li>
          );
        })}
      </ul>
      {error ? <p className="is-error" role="alert">{error}</p> : null}
      <div className="jg-int-rekey-actions">
        <button type="submit" className="jg-int-btn is-primary" disabled={busy || !filled}>
          {busy ? t("INTEGRATIONS_PAGE.ATTENTION.REKEY_SAVING") : t("INTEGRATIONS_PAGE.ATTENTION.REKEY_SAVE")}
        </button>
        <button type="button" className="jg-int-btn" onClick={onCancel} disabled={busy}>
          {t("INTEGRATIONS_PAGE.ATTENTION.REKEY_CANCEL")}
        </button>
      </div>
    </form>
  );
}

function ListSkeleton() {
  const { t } = useTranslation();
  return (
    <div className="jg-int-card jg-int-skeleton" role="status" aria-busy="true">
      <span className="jg-int-sr">{t("INTEGRATIONS_PAGE.LOADING")}</span>
      {[0, 1, 2, 3].map((index) => (
        <div className="jg-int-skel-row" key={index} aria-hidden="true">
          <i className="is-logo" />
          <i className="is-line" />
          <i className="is-line is-short" />
          <i className="is-pill" />
        </div>
      ))}
    </div>
  );
}

// The last few checks of one app, opened from its row.
// "2 d 3 h", "4 h 10 m", "25 m" for the longest outage.
function shortDuration(seconds) {
  const total = Math.max(0, Math.round(Number(seconds) || 0));
  const days = Math.floor(total / 86400);
  const hours = Math.floor((total % 86400) / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  if (days) return hours ? `${days} d ${hours} h` : `${days} d`;
  if (hours) return minutes ? `${hours} h ${minutes} m` : `${hours} h`;
  return `${Math.max(minutes, 1)} m`;
}

// Uptime and outages from the status checks (every 5 minutes), from GET /api/integrations/outages.
function OutageSummary({ outage }) {
  const { t } = useTranslation();
  if (!outage || outage.uptime == null) return null;
  const parts = [t("INTEGRATIONS_PAGE.HEALTH.UPTIME", { percent: outage.uptime, days: outage.days })];
  if (!outage.outages) parts.push(t("INTEGRATIONS_PAGE.HEALTH.OUTAGES_NONE"));
  else {
    parts.push(t("INTEGRATIONS_PAGE.HEALTH.OUTAGES", { count: outage.outages }));
    if (outage.outages7d) parts.push(t("INTEGRATIONS_PAGE.HEALTH.OUTAGES_WEEK", { count: outage.outages7d }));
    if (outage.longestSeconds) parts.push(t("INTEGRATIONS_PAGE.HEALTH.OUTAGES_LONGEST", { duration: shortDuration(outage.longestSeconds) }));
  }
  return <p className="jg-int-outages">{parts.join(" · ")}</p>;
}

function HealthDetail({ id, entries, latestText, outage = null }) {
  const { t } = useTranslation();
  const checks = recentChecks(entries, 6);
  return (
    <div id={id} className="jg-int-detail">
      <div className="jg-int-detail-head">
        <strong>{t("INTEGRATIONS_PAGE.HEALTH.RECENT")}</strong>
        {latestText ? <span title={latestText}>{latestText}</span> : null}
      </div>
      <OutageSummary outage={outage} />
      {checks.length ? (
        <ul>
          {checks.map((entry, index) => (
            <li key={`${entry.checkedAt || index}-${index}`} className={entry.ok ? "is-ok" : "is-error"}>
              {entry.ok ? <CheckboxCircleFillIcon size={14} aria-hidden="true" /> : <ErrorWarningFillIcon size={14} aria-hidden="true" />}
              <time dateTime={entry.checkedAt}>{formatHealthDate(entry.checkedAt)}</time>
              <span>{entry.message || (entry.ok ? t("INTEGRATIONS_PAGE.HEALTH.OK") : t("INTEGRATIONS_PAGE.HEALTH.FAILED"))}</span>
              {entry.version && !String(entry.message || "").includes(entry.version) ? <code>{entry.version}</code> : null}
            </li>
          ))}
        </ul>
      ) : (
        <p>{t("INTEGRATIONS_PAGE.HEALTH.NO_CHECKS_HELP")}</p>
      )}
    </div>
  );
}

function IntegrationCard({ app, type, onChange, onRemove, onSave, onTest, onCopySecret, removable = false, collapsible = false, startOpen = false, healthEntries = [], outage = null, diagnostic = null, highlight = false, pairOptions = [] }) {
  const { t } = useTranslation();
  const uid = useId();
  const urlInputRef = useRef(null);
  const focusOnOpen = useRef(false);
  const [open, setOpen] = useState(startOpen);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [confirmingRemove, setConfirmingRemove] = useState(false);
  const { auth: clientAuth, authHint } = type === "download" ? downloadClientAuth(app) : {};
  const usesUserPass = clientAuth === "userpass";
  const usesPasswordOnly = clientAuth === "password";
  const secretOptional =
    Boolean(app.secretOptional) ||
    ["tdarr", "unpackerr", "kometa", "recyclarr"].some((slug) => String(app.name || app.slug || "").toLowerCase().includes(slug));
  // Saved apps keep only the fields they were created with, so read the label from the catalog too.
  const secretLabel =
    app.secretLabel || thirdPartyOptions.find((option) => String(app.slug || app.name || "").toLowerCase().includes(option.slug))?.secretLabel || "API key";
  const authLabel = usesUserPass || usesPasswordOnly ? "Password" : secretOptional ? `${secretLabel} (optional)` : secretLabel;
  const connected = isLiveConnected(app);
  const values = app.values || {};
  const hasStoredSecret = Boolean(values.secret) || connected;
  const secretPlaceholder = usesPasswordOnly || usesUserPass
    ? `${app.name} password`
    : secretOptional
      ? "Paste API key if auth is enabled"
      : hasStoredSecret && !values.secret
        ? "Saved on server — paste to replace"
        : `Paste ${secretLabel}`;
  const [showSecret, setShowSecret] = useState(false);
  const isCleanuparr = String(app.slug || app.name || "").toLowerCase().includes("cleanuparr");
  // Words next to the status light: never set up, set up but not answering, or connected.
  const isSetUp = connected || Boolean(String(values.url || "").trim());
  const statusLabel = connected ? "Connected" : isSetUp ? "Not connected" : "Not set up";
  const statusKey = connected ? "is-connected" : isSetUp ? "is-disconnected" : "is-unset";
  const state = integrationState(app);
  const displayName = type === "automation" ? arrDisplayName(app) : appName(app);
  const subtitle = type === "download" ? app.protocol : app.purpose;
  const showKindChip = type === "automation" && arrDisplayName(app) !== appName(app);
  const urlState = urlStatus(values.url);
  const urlProblem = urlState === "invalid";

  useEffect(() => {
    if (open && focusOnOpen.current) {
      focusOnOpen.current = false;
      urlInputRef.current?.focus();
    }
  }, [open]);

  if (!collapsible) {
    return (
      <article
        className={`integration-card${isSetUp ? "" : " is-unset"}`}
        style={{ "--integration-accent": app.accent || "var(--primary-light-color)" }}
      >
        <div className="integration-card-header">
          <span className="integration-icon">
            <AppIcon app={app} />
          </span>
          <div>
            <h2>{displayName}</h2>
            <p>{subtitle}{showKindChip ? ` · ${appName(app)}` : ""}</p>
          </div>
          <span className={`integration-status ${statusKey}`} title={statusLabel}>
            <span className={`integration-status-light ${statusKey}`} aria-hidden="true" />
            <span className="integration-status-text">{statusLabel}</span>
          </span>
        </div>
        <div className="integration-fields">
          {type === "automation" ? (
            <label>
              Name
              <input
                value={values.label || ""}
                onChange={(event) => onChange(app.instanceId, "label", event.target.value)}
                placeholder={app.name}
              />
            </label>
          ) : null}
          <label>
            URL
            <input
              value={values.url || ""}
              onChange={(event) => onChange(app.instanceId, "url", event.target.value)}
              placeholder={`https://${app.name.toLowerCase().replaceAll(" ", "-")}.local`}
            />
          </label>
          {usesUserPass ? (
            <label>
              Username
              <input
                value={values.username || ""}
                onChange={(event) => onChange(app.instanceId, "username", event.target.value)}
                placeholder={`${app.name} username`}
                autoComplete="username"
              />
            </label>
          ) : null}
          <label>
            {authLabel}
            <span className="integration-secret-field">
              <input
                value={values.secret || ""}
                onChange={(event) => onChange(app.instanceId, "secret", event.target.value)}
                placeholder={secretPlaceholder}
                type={showSecret ? "text" : "password"}
                autoComplete={usesUserPass || usesPasswordOnly ? "current-password" : "off"}
              />
              <button type="button" title={showSecret ? "Hide secret" : "Reveal secret"} onClick={() => setShowSecret(!showSecret)}>
                {showSecret ? <EyeOffFillIcon size={17} /> : <EyeFillIcon size={17} />}
              </button>
              <button type="button" title="Copy secret" onClick={() => onCopySecret(values.secret || "")} disabled={!values.secret}>
                <ClipboardLineIcon size={17} />
              </button>
            </span>
          </label>
          {authHint ? <small className="integration-auth-hint">{authHint}</small> : null}
          {isCleanuparr ? (
            <small className="integration-auth-hint">Uses the stats API (/api/v2/stats). Include Cleanuparr&apos;s BASE_PATH in the URL if you set one.</small>
          ) : null}
        </div>
        {isCleanuparr ? <CleanuparrReceiver onCopySecret={onCopySecret} /> : null}
        {app.message ? <p className={`integration-message ${app.messageType === "error" ? "is-error" : ""}`}>{app.message}</p> : null}
        <div className="integration-actions">
          <button type="button" onClick={() => onTest(app.instanceId)}>
            Test
          </button>
          <button type="button" onClick={() => onSave(app.instanceId)}>
            Save
          </button>
          {removable ? (
            <button type="button" className="is-danger" onClick={() => onRemove(app.instanceId)}>
              Remove
            </button>
          ) : null}
        </div>
      </article>
    );
  }

  const stateLabel =
    state === "connected"
      ? t("INTEGRATIONS_PAGE.STATUS.CONNECTED")
      : state === "attention"
        ? app.messageType === "error" || app.lastCheckFailed
          ? t("INTEGRATIONS_PAGE.STATUS.ERROR")
          : t("INTEGRATIONS_PAGE.STATUS.NOT_CONNECTED")
        : t("INTEGRATIONS_PAGE.STATUS.UNSET");
  const pillState = state === "attention" && (app.messageType === "error" || app.lastCheckFailed) ? "error" : state;
  const credentialField = usesUserPass || usesPasswordOnly ? t("INTEGRATIONS_PAGE.FIELDS.PASSWORD") : secretLabel;
  const keyState = credentialState(app, { secretOptional });
  const keyMissing = keyState === "missing";
  const editing = open;
  const urlId = `${uid}-url`;
  const urlHelpId = `${uid}-url-help`;
  const secretId = `${uid}-secret`;
  const secretHelpId = `${uid}-secret-help`;
  const panelId = `${uid}-panel`;
  const detailId = `${uid}-detail`;
  const resultText = app.message || diagnostic?.message || "";
  const resultIsError = app.message ? app.messageType === "error" : diagnostic ? !diagnostic.ok : false;
  const canTest = urlState === "valid";

  function startEditing() {
    focusOnOpen.current = true;
    setOpen(true);
  }

  function submit(event) {
    event.preventDefault();
    onSave(app.instanceId);
  }

  return (
    <li id={`jg-int-row-${app.instanceId}`} className={`jg-int-row is-${state}${editing ? " is-editing" : ""}${highlight ? " is-highlight" : ""}`} data-app={arrKind(app)}>
      <div className="jg-int-row-main">
        <span className="jg-int-logo">
          <AppIcon app={app} />
        </span>
        <div className="jg-int-name">
          <strong title={displayName}>{displayName}</strong>
          <span>
            {subtitle}
            {showKindChip ? <span className="jg-int-chip">{t("INTEGRATIONS_PAGE.CARD.INSTANCE_OF", { app: appName(app) })}</span> : null}
          </span>
        </div>
        <div className="jg-int-addr">
          {state === "unset" ? (
            <span className="jg-int-muted">{t("INTEGRATIONS_PAGE.CARD.UNSET_SHORT")}</span>
          ) : (
            <>
              <span className="jg-int-sr">{t("INTEGRATIONS_PAGE.CARD.SUMMARY_URL")}: </span>
              <span title={values.url}>{displayUrl(values.url)}</span>
              <small className={keyMissing ? "is-warn" : ""}>
                {keyMissing
                  ? t("INTEGRATIONS_PAGE.CARD.KEY_NEEDED")
                  : keyState === "optional"
                    ? t("INTEGRATIONS_PAGE.CARD.KEY_OPTIONAL")
                    : t("INTEGRATIONS_PAGE.CARD.KEY_SAVED")}
              </small>
            </>
          )}
        </div>
        <div className="jg-int-status">
          <StatusPill state={pillState} label={stateLabel} />
          {resultText && state !== "unset" ? (
            <small className={resultIsError ? "is-error" : ""} title={resultText} role={app.messageType === "error" ? "alert" : "status"}>
              {resultText}
            </small>
          ) : keyMissing ? (
            <small className="is-warn">{t("INTEGRATIONS_PAGE.CARD.KEY_NEEDED_HELP")}</small>
          ) : null}
        </div>
        <div className="jg-int-health">
          {state === "unset" ? null : (
            <button
              type="button"
              className="jg-int-health-btn"
              aria-expanded={detailsOpen}
              aria-controls={detailsOpen ? detailId : undefined}
              aria-label={t("INTEGRATIONS_PAGE.HEALTH.TOGGLE", { name: displayName })}
              onClick={() => setDetailsOpen(!detailsOpen)}
            >
              <HealthCell entries={healthEntries} />
              <ArrowDownSLineIcon size={14} className="jg-int-caret" aria-hidden="true" />
            </button>
          )}
        </div>
        <div className="jg-int-row-actions">
          {state === "unset" ? (
            <button
              type="button"
              className="jg-int-btn is-primary"
              onClick={startEditing}
              aria-expanded={editing}
              aria-controls={panelId}
              aria-label={`${t("INTEGRATIONS_PAGE.ACTIONS.SET_UP")} ${displayName}`}
            >
              <AddLineIcon size={15} aria-hidden="true" />
              <span>{t("INTEGRATIONS_PAGE.ACTIONS.SET_UP")}</span>
            </button>
          ) : (
            <>
              <button
                type="button"
                className="jg-int-btn"
                onClick={() => onTest(app.instanceId)}
                disabled={!canTest}
                title={t("INTEGRATIONS_PAGE.ACTIONS.TEST")}
                aria-label={`${t("INTEGRATIONS_PAGE.ACTIONS.TEST")} ${displayName}`}
              >
                <PulseLineIcon size={15} aria-hidden="true" />
                <span>{t("INTEGRATIONS_PAGE.ACTIONS.TEST_SHORT")}</span>
              </button>
              <button
                type="button"
                className="jg-int-btn"
                onClick={editing ? () => setOpen(false) : startEditing}
                aria-expanded={editing}
                aria-controls={panelId}
                title={t("INTEGRATIONS_PAGE.ACTIONS.EDIT")}
                aria-label={`${t("INTEGRATIONS_PAGE.ACTIONS.EDIT")} ${displayName}`}
              >
                <EditLineIcon size={15} aria-hidden="true" />
                <span>{t("INTEGRATIONS_PAGE.ACTIONS.EDIT")}</span>
              </button>
              {removable ? (
                <button
                  type="button"
                  className="jg-int-btn is-icon is-danger"
                  onClick={() => setConfirmingRemove(true)}
                  title={t("INTEGRATIONS_PAGE.ACTIONS.REMOVE")}
                  aria-label={`${t("INTEGRATIONS_PAGE.ACTIONS.REMOVE")} ${displayName}`}
                >
                  <DeleteBinLineIcon size={15} aria-hidden="true" />
                </button>
              ) : null}
            </>
          )}
        </div>
      </div>

      {detailsOpen && state !== "unset" ? <HealthDetail id={detailId} entries={healthEntries} latestText={resultText} outage={outage} /> : null}

      {confirmingRemove ? (
        <div className="jg-int-confirm" role="alertdialog" aria-label={t("INTEGRATIONS_PAGE.CARD.REMOVE_QUESTION", { name: displayName })}>
          <div>
            <strong>{t("INTEGRATIONS_PAGE.CARD.REMOVE_QUESTION", { name: displayName })}</strong>
            <span>{t("INTEGRATIONS_PAGE.CARD.REMOVE_HINT")}</span>
          </div>
          <div className="jg-int-actions">
            <button type="button" className="jg-int-btn" autoFocus onClick={() => setConfirmingRemove(false)}>
              {t("INTEGRATIONS_PAGE.ACTIONS.CANCEL")}
            </button>
            <button type="button" className="jg-int-btn is-danger-solid" onClick={() => onRemove(app.instanceId)}>
              {t("INTEGRATIONS_PAGE.ACTIONS.CONFIRM_REMOVE")}
            </button>
          </div>
        </div>
      ) : null}

      {editing ? (
        <form id={panelId} className="jg-int-panel" onSubmit={submit} noValidate>
          <div className="jg-int-panel-fields">
            {type === "automation" ? (
              <div className="jg-int-field">
                <label htmlFor={`${uid}-name`}>{t("INTEGRATIONS_PAGE.FIELDS.NAME")}</label>
                <input
                  id={`${uid}-name`}
                  value={values.label || ""}
                  onChange={(event) => onChange(app.instanceId, "label", event.target.value)}
                  placeholder={app.name}
                  aria-describedby={`${uid}-name-help`}
                />
                <small id={`${uid}-name-help`}>{t("INTEGRATIONS_PAGE.FIELDS.HELP_NAME")}</small>
              </div>
            ) : null}
            {type === "automation" && !seerrAppNames.has(arrKind(app)) ? (
              <div className="jg-int-field">
                <label htmlFor={`${uid}-tags`}>{t("INTEGRATIONS_PAGE.FIELDS.TAGS")}</label>
                <input
                  id={`${uid}-tags`}
                  value={Array.isArray(values.tags) ? values.tags.join(", ") : values.tags || ""}
                  onChange={(event) => onChange(app.instanceId, "tags", event.target.value)}
                  placeholder="4k, anime"
                  autoCapitalize="off"
                  spellCheck={false}
                  aria-describedby={`${uid}-tags-help`}
                />
                <small id={`${uid}-tags-help`}>{t("INTEGRATIONS_PAGE.FIELDS.HELP_TAGS")}</small>
              </div>
            ) : null}
            {type === "automation" && arrKind(app) === "bazarr" && pairOptions.length ? (
              <fieldset className="jg-int-field jg-int-field-wide jg-int-pairs" aria-describedby={`${uid}-serves-help`}>
                <legend>{t("INTEGRATIONS_PAGE.FIELDS.SERVES")}</legend>
                <div>
                  {pairOptions.map((option) => {
                    const paired = pairedIdList(values.pairedWith);
                    const checked = paired.includes(option.instanceId);
                    return (
                      <label key={option.instanceId}>
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() =>
                            onChange(
                              app.instanceId,
                              "pairedWith",
                              checked ? paired.filter((id) => id !== option.instanceId) : [...paired, option.instanceId]
                            )
                          }
                        />
                        <span>{option.label}</span>
                      </label>
                    );
                  })}
                </div>
                <small id={`${uid}-serves-help`}>{t("INTEGRATIONS_PAGE.FIELDS.HELP_SERVES")}</small>
              </fieldset>
            ) : null}
            <div className="jg-int-field jg-int-field-wide">
              <label htmlFor={urlId}>{t("INTEGRATIONS_PAGE.FIELDS.URL")}</label>
              <input
                id={urlId}
                ref={urlInputRef}
                value={values.url || ""}
                onChange={(event) => onChange(app.instanceId, "url", event.target.value)}
                placeholder={`https://${app.name.toLowerCase().replaceAll(" ", "-")}.local`}
                inputMode="url"
                autoCapitalize="off"
                spellCheck={false}
                aria-invalid={urlProblem}
                aria-describedby={urlHelpId}
              />
              <small id={urlHelpId} className={urlProblem ? "is-error" : ""}>
                {urlProblem ? t("INTEGRATIONS_PAGE.FIELDS.ERROR_URL") : t("INTEGRATIONS_PAGE.FIELDS.HELP_URL")}
              </small>
            </div>
            {usesUserPass ? (
              <div className="jg-int-field">
                <label htmlFor={`${uid}-username`}>{t("INTEGRATIONS_PAGE.FIELDS.USERNAME")}</label>
                <input
                  id={`${uid}-username`}
                  value={values.username || ""}
                  onChange={(event) => onChange(app.instanceId, "username", event.target.value)}
                  placeholder={`${app.name} username`}
                  autoComplete="username"
                  spellCheck={false}
                />
              </div>
            ) : null}
            <div className="jg-int-field">
              <label htmlFor={secretId}>
                {secretOptional && !(usesUserPass || usesPasswordOnly)
                  ? t("INTEGRATIONS_PAGE.FIELDS.OPTIONAL", { label: secretLabel })
                  : credentialField}
              </label>
              <span className="jg-int-secret">
                <input
                  id={secretId}
                  value={values.secret || ""}
                  onChange={(event) => onChange(app.instanceId, "secret", event.target.value)}
                  placeholder={secretPlaceholder}
                  type={showSecret ? "text" : "password"}
                  autoComplete={usesUserPass || usesPasswordOnly ? "current-password" : "off"}
                  spellCheck={false}
                  aria-describedby={secretHelpId}
                />
                <button
                  type="button"
                  title={showSecret ? t("INTEGRATIONS_PAGE.ACTIONS.HIDE") : t("INTEGRATIONS_PAGE.ACTIONS.REVEAL")}
                  aria-label={showSecret ? t("INTEGRATIONS_PAGE.ACTIONS.HIDE") : t("INTEGRATIONS_PAGE.ACTIONS.REVEAL")}
                  aria-pressed={showSecret}
                  onClick={() => setShowSecret(!showSecret)}
                >
                  {showSecret ? <EyeOffFillIcon size={16} /> : <EyeFillIcon size={16} />}
                </button>
                <button
                  type="button"
                  title={t("INTEGRATIONS_PAGE.ACTIONS.COPY")}
                  aria-label={t("INTEGRATIONS_PAGE.ACTIONS.COPY")}
                  onClick={() => onCopySecret(values.secret || "")}
                  disabled={!values.secret}
                >
                  <ClipboardLineIcon size={16} />
                </button>
              </span>
              <small id={secretHelpId} className={keyMissing ? "is-warn" : ""}>
                {authHint ||
                  (keyMissing
                    ? t("INTEGRATIONS_PAGE.CARD.KEY_NEEDED_HELP")
                    : hasStoredSecret && !values.secret
                      ? t("INTEGRATIONS_PAGE.FIELDS.HELP_SECRET_SAVED")
                      : t("INTEGRATIONS_PAGE.FIELDS.HELP_SECRET"))}
              </small>
            </div>
          </div>
          {isCleanuparr ? (
            <small className="jg-int-note">Uses the stats API (/api/v2/stats). Include Cleanuparr&apos;s BASE_PATH in the URL if you set one.</small>
          ) : null}
          {isCleanuparr ? <CleanuparrReceiver onCopySecret={onCopySecret} /> : null}
          <div className="jg-int-actions">
            <button type="submit" className="jg-int-btn is-primary">
              {t("INTEGRATIONS_PAGE.ACTIONS.SAVE")}
            </button>
            <button type="button" className="jg-int-btn" onClick={() => onTest(app.instanceId)} disabled={!canTest}>
              <PulseLineIcon size={15} aria-hidden="true" />
              {t("INTEGRATIONS_PAGE.ACTIONS.TEST")}
            </button>
            <button type="button" className="jg-int-btn is-quiet" onClick={() => setOpen(false)}>
              {isSetUp ? t("INTEGRATIONS_PAGE.ACTIONS.DONE") : t("INTEGRATIONS_PAGE.ACTIONS.CANCEL")}
            </button>
            {removable ? (
              <button type="button" className="jg-int-btn is-danger is-quiet jg-int-actions-end" onClick={() => setConfirmingRemove(true)}>
                <DeleteBinLineIcon size={15} aria-hidden="true" />
                {t("INTEGRATIONS_PAGE.ACTIONS.REMOVE")}
              </button>
            ) : null}
          </div>
        </form>
      ) : null}
    </li>
  );
}

// Metadata providers JellyGlance calls directly (not apps on your network), e.g. TMDB for auto collections.
function TmdbMetadataCard() {
  const [status, setStatus] = useState({ configured: false, source: null, hint: "" });
  const [apiKey, setApiKey] = useState("");
  const [showKey, setShowKey] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState({ text: "", error: false });

  useEffect(() => {
    axios
      .get("/auto-collections/tmdb")
      .then(({ data }) => setStatus(data || {}))
      .catch(() => setMessage({ text: "Unable to load the TMDB settings.", error: true }));
  }, []);

  async function save(nextKey) {
    setBusy(true);
    setMessage({ text: nextKey ? "Checking the key with TMDB…" : "", error: false });
    try {
      const { data } = await axios.put("/auto-collections/tmdb", { apiKey: nextKey });
      setStatus(data || {});
      setApiKey("");
      setMessage({ text: nextKey ? "Saved · TMDB accepted the key" : data?.configured ? "Saved key removed · using TMDB_API_KEY from the environment" : "TMDB key removed", error: false });
    } catch (error) {
      setMessage({ text: error?.response?.data?.error || "Unable to save the TMDB key", error: true });
    } finally {
      setBusy(false);
    }
  }

  const statusKey = status.configured ? "is-connected" : "is-unset";
  const statusLabel = status.configured ? "Connected" : "Not set up";

  return (
    <article className={`integration-card integration-metadata-card${status.configured ? "" : " is-unset"}`} style={{ "--integration-accent": "#01b4e4" }}>
      <div className="integration-card-header">
        <span className="integration-icon">
          <AppIcon app={{ name: "TMDB", slug: "tmdb" }} />
        </span>
        <div>
          <h2>TMDB</h2>
          <p>The Movie Database</p>
        </div>
        <span className={`integration-status ${statusKey}`} title={statusLabel}>
          <span className={`integration-status-light ${statusKey}`} aria-hidden="true" />
          <span className="integration-status-text">{statusLabel}</span>
        </span>
      </div>
      <div className="integration-fields integration-fields-single">
        <label>
          API key or read access token
          <span className="integration-secret-field">
            <input
              value={apiKey}
              onChange={(event) => setApiKey(event.target.value)}
              placeholder={
                status.source === "settings"
                  ? `Saved (${status.hint}) — paste to replace`
                  : status.source === "env"
                    ? `Using TMDB_API_KEY (${status.hint}) — paste to override`
                    : "Paste your TMDB API key"
              }
              type={showKey ? "text" : "password"}
              autoComplete="off"
              onKeyDown={(event) => {
                if (event.key === "Enter" && apiKey.trim()) save(apiKey.trim());
              }}
            />
            <button type="button" title={showKey ? "Hide key" : "Reveal key"} onClick={() => setShowKey(!showKey)}>
              {showKey ? <EyeOffFillIcon size={17} /> : <EyeFillIcon size={17} />}
            </button>
          </span>
        </label>
        <small className="integration-auth-hint">
          Free from{" "}
          <a href="https://www.themoviedb.org/settings/api" target="_blank" rel="noreferrer">
            themoviedb.org → Settings → API
          </a>
          . Either the v3 API key or the v4 read access token works. Used by auto collections (Trending, Oscar winners, IMDb Top 250, franchises).
        </small>
      </div>
      {message.text ? <p className={`integration-message ${message.error ? "is-error" : ""}`}>{message.text}</p> : null}
      <div className="integration-actions">
        <button type="button" disabled={busy || !apiKey.trim()} onClick={() => save(apiKey.trim())}>
          {busy ? "Checking…" : "Save"}
        </button>
        {status.source === "settings" ? (
          <button type="button" className="is-danger" disabled={busy} onClick={() => save("")}>
            Remove
          </button>
        ) : null}
      </div>
    </article>
  );
}

function TraktMetadataCard() {
  const [status, setStatus] = useState({ configured: false, hint: "" });
  const [clientId, setClientId] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState({ text: "", error: false });

  useEffect(() => {
    axios
      .get("/auto-collections/trakt")
      .then(({ data }) => setStatus(data || {}))
      .catch(() => setMessage({ text: "Unable to load the Trakt settings.", error: true }));
  }, []);

  async function save(next) {
    setBusy(true);
    setMessage({ text: next ? "Checking the Client ID with Trakt…" : "", error: false });
    try {
      const { data } = await axios.put("/auto-collections/trakt", { clientId: next });
      setStatus(data || {});
      setClientId("");
      setMessage({ text: next ? "Saved · Trakt accepted the Client ID" : "Trakt Client ID removed", error: false });
    } catch (error) {
      setMessage({ text: error?.response?.data?.error || "Unable to save the Trakt Client ID", error: true });
    } finally {
      setBusy(false);
    }
  }

  const statusKey = status.configured ? "is-connected" : "is-unset";
  return (
    <article className={`integration-card integration-metadata-card${status.configured ? "" : " is-unset"}`} style={{ "--integration-accent": "#ed1c24" }}>
      <div className="integration-card-header">
        <span className="integration-icon">
          <AppIcon app={{ name: "Trakt", slug: "trakt" }} />
        </span>
        <div>
          <h2>Trakt</h2>
          <p>Lists and watchlists</p>
        </div>
        <span className={`integration-status ${statusKey}`}>
          <span className={`integration-status-light ${statusKey}`} aria-hidden="true" />
          <span className="integration-status-text">{status.configured ? "Connected" : "Not set up"}</span>
        </span>
      </div>
      <div className="integration-fields integration-fields-single">
        <label>
          Client ID
          <span className="integration-secret-field">
            <input
              value={clientId}
              onChange={(event) => setClientId(event.target.value)}
              placeholder={status.configured ? `Saved (${status.hint}) — paste to replace` : "Paste your Trakt Client ID"}
              autoComplete="off"
              onKeyDown={(event) => {
                if (event.key === "Enter" && clientId.trim()) save(clientId.trim());
              }}
            />
          </span>
        </label>
        <small className="integration-auth-hint">
          Create an app at{" "}
          <a href="https://trakt.tv/oauth/applications/new" target="_blank" rel="noreferrer">
            trakt.tv/oauth/applications
          </a>{" "}
          and copy its Client ID. Shared with the Trakt history import. Used by Trakt list collections.
        </small>
      </div>
      {message.text ? <p className={`integration-message ${message.error ? "is-error" : ""}`}>{message.text}</p> : null}
      <div className="integration-actions">
        <button type="button" disabled={busy || !clientId.trim()} onClick={() => save(clientId.trim())}>
          {busy ? "Checking…" : "Save"}
        </button>
        {status.configured ? (
          <button type="button" className="is-danger" disabled={busy} onClick={() => save("")}>
            Remove
          </button>
        ) : null}
      </div>
    </article>
  );
}

function LetterboxdMetadataCard() {
  return (
    <article className="integration-card integration-metadata-card" style={{ "--integration-accent": "#00e054" }}>
      <div className="integration-card-header">
        <span className="integration-icon">
          <AppIcon app={{ name: "Letterboxd", slug: "letterboxd" }} />
        </span>
        <div>
          <h2>Letterboxd</h2>
          <p>Public lists</p>
        </div>
        <span className="integration-status is-connected">
          <span className="integration-status-light is-connected" aria-hidden="true" />
          <span className="integration-status-text">Ready</span>
        </span>
      </div>
      <p className="integration-metadata-copy">
        No key needed. Paste any public Letterboxd list or watchlist link into a “Letterboxd list” collection builder and JellyGlance matches the films to your library by title and year.
        Each person can also link their own profile on <Link to="/me">My Glance</Link>: their diary, the household&rsquo;s ratings and their friends&rsquo; reviews then show on film pages, their watchlist can be requested, and their Jellyfin history exports in Letterboxd&rsquo;s import format.
      </p>
    </article>
  );
}

export default function Integrations({
  embedded = false,
  firstRun = false,
  activeTab: controlledActiveTab = "",
  onTabChange,
  actions = null,
  firstRunGroup = "arr",
  onFirstRunGroupChange,
}) {
  // Also re-renders dates and numbers in the new locale when the language changes.
  const { t } = useTranslation();
  const fileInputRef = useRef(null);
  const firstRunDefaultTab = firstRun ? "automation" : "media-server";
  const availableTabItems = firstRun ? integrationTabItems.filter(([key]) => key !== "media-server" && key !== "metadata") : integrationTabItems;
  const [internalActiveTab, setInternalActiveTab] = useState(normalizeIntegrationTabSlug(controlledActiveTab) || firstRunDefaultTab);
  const activeTab = normalizeIntegrationTabSlug(controlledActiveTab) || internalActiveTab;
  const [arrApps, setArrApps] = useState(initialAutomationApps);
  const [clients, setClients] = useState([]);
  const [thirdParty, setThirdParty] = useState(initialThirdPartyApps);
  const [agentDefaults, setAgentDefaults] = useState(() => {
    try {
      return JSON.parse(localStorage.getItem("jellyglance_agent_defaults") || "{}") || {};
    } catch {
      return {};
    }
  });
  const [firstRunVisibleIds, setFirstRunVisibleIds] = useState([]);
  const [healthHistory, setHealthHistory] = useState([]);
  const [diagnostics, setDiagnostics] = useState([]);
  const [busyAction, setBusyAction] = useState("");
  const arrAppsRef = useRef(arrApps);
  const clientsRef = useRef(clients);
  const thirdPartyRef = useRef(thirdParty);
  arrAppsRef.current = arrApps;
  clientsRef.current = clients;
  thirdPartyRef.current = thirdParty;
  const [notice, setNotice] = useState("");
  const [rekeyOpen, setRekeyOpen] = useState(false);
  const [outages, setOutages] = useState({});

  useEffect(() => {
    axios
      .get("/api/integrations/outages", { headers: { Authorization: `Bearer ${localStorage.getItem("token")}` } })
      .then((response) => setOutages(response.data || {}))
      .catch(() => setOutages({}));
  }, []);
  // The card just added opens straight into its form.
  const [justAddedId, setJustAddedId] = useState("");
  const [savedIntegrationsAvailable, setSavedIntegrationsAvailable] = useState(false);
  const [loadedSavedIntegrations, setLoadedSavedIntegrations] = useState(!firstRun);
  const [ready, setReady] = useState(firstRun);
  const [query, setQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");
  const [highlightId, setHighlightId] = useState("");
  const connectorCount = useMemo(() => arrApps.length + clients.length + thirdParty.length, [arrApps.length, clients.length, thirdParty.length]);
  // Display copies: an app whose newest health check failed shows as needing attention.
  const failingIds = useMemo(() => failingInstanceIds(healthHistory), [healthHistory]);
  const viewArrApps = useMemo(() => markFailingChecks(arrApps, failingIds), [arrApps, failingIds]);
  const viewClients = useMemo(() => markFailingChecks(clients, failingIds), [clients, failingIds]);
  const viewThirdParty = useMemo(() => markFailingChecks(thirdParty, failingIds), [thirdParty, failingIds]);
  const automationOnlyApps = useMemo(() => viewArrApps.filter((app) => !isSeerrApp(app)), [viewArrApps]);
  const sickChillApps = useMemo(() => automationOnlyApps.filter((app) => String(app.name).toLowerCase() === "sickchill"), [automationOnlyApps]);
  const primaryAutomationApps = useMemo(() => automationOnlyApps.filter((app) => String(app.name).toLowerCase() !== "sickchill"), [automationOnlyApps]);
  const seerrApps = useMemo(() => viewArrApps.filter(isSeerrApp), [viewArrApps]);
  const firstRunConfiguredIntegrations = useMemo(
    () =>
      [...arrApps, ...clients, ...thirdParty].filter((item) => {
        const hasValues = Object.values(item.values || {}).some((value) => String(value || "").trim());
        return firstRunVisibleIds.includes(item.instanceId) || item.connected || hasValues || item.message;
      }),
    [arrApps, clients, thirdParty, firstRunVisibleIds]
  );

  // Which list an app lives in ("arr", "download" or "third"), matching the picker key prefix.
  function firstRunListOf(app) {
    if (clients.some((client) => client.instanceId === app.instanceId)) return "download";
    if (thirdParty.some((item) => item.instanceId === app.instanceId)) return "third";
    return "arr";
  }

  // Which first-run group it is shown in: Seerr apps live in the Arr list but get their own group.
  function firstRunGroupOf(app) {
    const list = firstRunListOf(app);
    return list === "arr" && isSeerrApp(app) ? "requests" : list;
  }

  const activeFirstRunGroup = firstRunGroups.find((group) => group.id === firstRunGroup) || firstRunGroups[0];
  const firstRunGroupOptions = firstRunIntegrationPickerOptions.filter((option) => option.kind === activeFirstRunGroup.kind);
  const firstRunGroupCards = firstRunConfiguredIntegrations.filter((app) => firstRunGroupOf(app) === activeFirstRunGroup.id);

  // How many of a tile's app are in the setup list (download clients can be added more than once).
  function firstRunAddedCount(option) {
    const [kind, identifier] = option.key.split(":");
    return firstRunConfiguredIntegrations.filter((app) =>
      kind === "download" ? firstRunListOf(app) === "download" && app.name === identifier : firstRunListOf(app) === kind && app.slug === identifier
    ).length;
  }

  function pickFirstRunTile(option) {
    const [kind] = option.key.split(":");
    const added = firstRunAddedCount(option);
    if (added && kind !== "download") {
      document.getElementById(`first-run-card-${option.key}`)?.scrollIntoView({ behavior: "smooth", block: "nearest" });
      return;
    }
    addFirstRunIntegration(option.key);
  }

  function updateAgentDefault(type, value) {
    setAgentDefaults((current) => {
      const next = { ...current, [type]: value };
      localStorage.setItem("jellyglance_agent_defaults", JSON.stringify(next));
      return next;
    });
  }

  useEffect(() => {
    const normalized = normalizeIntegrationTabSlug(controlledActiveTab);
    if (normalized) {
      setInternalActiveTab(normalized);
    }
  }, [controlledActiveTab]);

  useEffect(() => {
    if (firstRun && activeTab === "media-server") {
      setInternalActiveTab("automation");
      onTabChange?.("automation");
    }
  }, [activeTab, firstRun, onTabChange]);

  function selectIntegrationTab(tabKey) {
    const normalized = normalizeIntegrationTabSlug(tabKey) || firstRunDefaultTab;
    setInternalActiveTab(normalized);
    setQuery("");
    setStatusFilter("all");
    onTabChange?.(normalized);
  }

  useEffect(() => {
    async function loadIntegrations() {
      if (firstRun && !loadedSavedIntegrations) {
        // Setup can restore a backup or settings file before this step. If the server already has
        // configured integrations, start from those: the blank templates below would be saved over
        // them on the first change, erasing every address (only the encrypted keys survived).
        try {
          const response = await axios.get("/api/integrations", {
            headers: { Authorization: `Bearer ${localStorage.getItem("token")}` },
          });
          const saved = response.data || {};
          const configured = ["arrApps", "clients", "thirdParty"]
            .flatMap((list) => (Array.isArray(saved[list]) ? saved[list] : []))
            .some((item) => item?.connected || String(item?.values?.url || "").trim());
          if (configured) {
            setLoadedSavedIntegrations(true);
            return;
          }
        } catch {
          /* nothing saved or not reachable: start from the blank templates */
        }
        setArrApps(initialAutomationApps);
        setClients([]);
        setThirdParty(initialThirdPartyApps);
        setFirstRunVisibleIds([]);
        setHealthHistory([]);
        setSavedIntegrationsAvailable(true);
        return;
      }

      try {
        const response = await axios.get("/api/integrations", {
          headers: { Authorization: `Bearer ${localStorage.getItem("token")}` },
        });
        let saved = response.data || {};
        const localSaved = loadSavedIntegrations();
        const backendIsEmpty = !saved.arrApps?.length && !saved.clients?.length && !saved.thirdParty?.length;
        const localHasIntegrations = localSaved.arrApps?.length || localSaved.clients?.length || localSaved.thirdParty?.length;

        if (backendIsEmpty && localHasIntegrations) {
          saved = localSaved;
          axios
            .post("/api/integrations", saved, {
              headers: { Authorization: `Bearer ${localStorage.getItem("token")}` },
            })
            .catch((error) => console.log("Unable to migrate local integrations", error));
        }

        saveSavedIntegrations(saved);
        // Only replace the history when this response carries one, so it cannot wipe what loadHealthHistory fetched.
        if (Array.isArray(saved.healthHistory)) setHealthHistory(saved.healthHistory);
        setArrApps(normalizeAutomationApps(saved.arrApps));
        if (Array.isArray(saved.clients)) {
          setClients(saved.clients);
        }
        const normalizedThirdParty = normalizeThirdPartyApps(saved.thirdParty, saved.arrApps);
        setThirdParty(normalizedThirdParty);
        if (firstRun) {
          const visibleIds = [...normalizeAutomationApps(saved.arrApps), ...(Array.isArray(saved.clients) ? saved.clients : []), ...normalizedThirdParty]
            .filter((item) => item.connected || Object.values(item.values || {}).some((value) => String(value || "").trim()))
            .map((item) => item.instanceId);
          setFirstRunVisibleIds(visibleIds);
        }
      } catch {
        const saved = loadSavedIntegrations();
        const normalizedArrApps = normalizeAutomationApps(saved.arrApps);
        setArrApps(normalizedArrApps);
        if (Array.isArray(saved.clients)) {
          setClients(saved.clients);
        }
        const normalizedThirdParty = normalizeThirdPartyApps(saved.thirdParty, saved.arrApps);
        setThirdParty(normalizedThirdParty);
        if (firstRun) {
          const visibleIds = [...normalizedArrApps, ...(Array.isArray(saved.clients) ? saved.clients : []), ...normalizedThirdParty]
            .filter((item) => item.connected || Object.values(item.values || {}).some((value) => String(value || "").trim()))
            .map((item) => item.instanceId);
          setFirstRunVisibleIds(visibleIds);
        }
      }
    }
    loadIntegrations().finally(() => setReady(true));
    if (!firstRun || loadedSavedIntegrations) {
      loadHealthHistory();
    }
  }, [firstRun, loadedSavedIntegrations]);

  async function loadHealthHistory() {
    try {
      const response = await axios.get("/api/integrations/health-history", {
        headers: { Authorization: `Bearer ${localStorage.getItem("token")}` },
      });
      setHealthHistory(response.data || []);
    } catch (error) {
      console.log("Unable to load integration health history", error);
    }
  }

  function persist(nextArrApps = arrApps, nextClients = clients, nextThirdParty = thirdParty) {
    const payload = { arrApps: nextArrApps, clients: nextClients, thirdParty: nextThirdParty };
    saveSavedIntegrations(payload);
    window.dispatchEvent(new CustomEvent("jellyglance-integrations-updated", { detail: payload }));
    axios
      .post("/api/integrations", payload, {
        headers: { Authorization: `Bearer ${localStorage.getItem("token")}` },
      })
      .then(() => window.dispatchEvent(new CustomEvent("jellyglance-integrations-updated", { detail: payload })))
      .catch((error) => console.log("Unable to save integrations", error));
  }

  function loadExistingIntegrations() {
    setLoadedSavedIntegrations(true);
    setNotice("Loaded saved integrations into first-run setup.");
  }

  function showFirstRunIntegration(instanceId) {
    setFirstRunVisibleIds((current) => (current.includes(instanceId) ? current : [...current, instanceId]));
  }

  function removeFirstRunIntegration(instanceId, listName, setList, type) {
    setFirstRunVisibleIds((current) => current.filter((id) => id !== instanceId));
    if (type === "download") {
      removeIntegration(listName, setList, instanceId);
      return;
    }
    setList((current) => {
      const next = current.map((item) =>
        item.instanceId === instanceId
          ? {
              ...item,
              connected: false,
              message: "",
              messageType: "",
              values: {},
            }
          : item
      );
      const nextArrApps = listName === "arrApps" ? next : arrApps;
      const nextThirdParty = listName === "thirdParty" ? next : thirdParty;
      persist(nextArrApps, clients, nextThirdParty);
      return next;
    });
  }

  function exportIntegrations() {
    const payload = {
      exportedAt: new Date().toISOString(),
      version: 1,
      integrations: { arrApps, clients, thirdParty },
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
    const link = document.createElement("a");
    link.href = URL.createObjectURL(blob);
    link.download = `jellyglance-integrations-${new Date().toISOString().slice(0, 10)}.json`;
    document.body.appendChild(link);
    link.click();
    URL.revokeObjectURL(link.href);
    link.remove();
    setNotice("Integration config exported.");
  }

  async function importIntegrations(event) {
    const file = event.target.files?.[0];
    if (!file) return;

    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      const imported = parsed.integrations || parsed;
      const nextArrApps = normalizeAutomationApps(imported.arrApps);
      const nextClients = Array.isArray(imported.clients) ? imported.clients : [];
      const nextThirdParty = normalizeThirdPartyApps(imported.thirdParty, imported.arrApps);
      setArrApps(nextArrApps);
      setClients(nextClients);
      setThirdParty(nextThirdParty);
      persist(nextArrApps, nextClients, nextThirdParty);
      setNotice(`${file.name} imported.`);
    } catch (error) {
      setNotice("Import failed. Choose a JellyGlance integrations JSON file.");
    } finally {
      if (fileInputRef.current) fileInputRef.current.value = "";
    }
  }

  async function copySecret(secret) {
    if (!secret) return;
    await navigator.clipboard.writeText(secret);
    if (!firstRun) {
      setNotice("Secret copied.");
    }
  }

  function persistForList(listName, next) {
    persist(
      listName === "arrApps" ? next : arrAppsRef.current,
      listName === "clients" ? next : clientsRef.current,
      listName === "thirdParty" ? next : thirdPartyRef.current
    );
  }

  function applyTestResults(results = []) {
    const byId = new Map(results.map((row) => [row.instanceId, row]));
    const patch = (list) =>
      list.map((item) => {
        const row = byId.get(item.instanceId);
        if (!row) return item;
        return {
          ...item,
          connected: Boolean(row.ok),
          version: row.version || item.version,
          message: row.message || item.message,
          messageType: row.ok ? "success" : "error",
        };
      });
    const nextArrApps = patch(arrAppsRef.current);
    const nextClients = patch(clientsRef.current);
    const nextThirdParty = patch(thirdPartyRef.current);
    setArrApps(nextArrApps);
    setClients(nextClients);
    setThirdParty(nextThirdParty);
    persist(nextArrApps, nextClients, nextThirdParty);
  }

  async function testAllIntegrations() {
    try {
      setBusyAction("test-all");
      setNotice("");
      const response = await axios.post(
        "/api/integrations/test-all",
        {},
        {
          headers: { Authorization: `Bearer ${localStorage.getItem("token")}` },
        }
      );
      setDiagnostics(response.data.results || []);
      setHealthHistory(response.data.history || []);
      applyTestResults(response.data.results || []);
      setNotice("Integration diagnostics complete.");
    } catch (error) {
      setNotice(error?.response?.data?.error || "Unable to run integration diagnostics.");
    } finally {
      setBusyAction("");
    }
  }

  function updateIntegration(listName, setList, instanceId, field, value) {
    setList((current) => {
      const next = current.map((item) =>
        item.instanceId === instanceId
          ? {
              ...item,
              connected: false,
              message: "",
              values: {
                ...(item.values || {}),
                [field]: value,
              },
            }
          : item
      );
      persistForList(listName, next);
      return next;
    });
  }

  function removeIntegration(listName, setList, instanceId) {
    setList((current) => {
      const next = current.filter((item) => item.instanceId !== instanceId);
      persistForList(listName, next);
      return next;
    });
  }

  function saveIntegration(listName, setList, instanceId) {
    const currentList = listName === "clients" ? clients : listName === "thirdParty" ? thirdParty : arrApps;
    const selectedIntegration = currentList.find((item) => item.instanceId === instanceId);
    const hasUrl = Boolean(String(selectedIntegration?.values?.url || "").trim());
    setList((current) => {
      const next = current.map((item) =>
        item.instanceId === instanceId
          ? {
              ...item,
              message: hasUrl ? "Saved — running health check..." : "Saved",
              messageType: "success",
            }
          : item
      );
      persistForList(listName, next);
      return next;
    });
    // Every save runs a health check so the card status and Health History stay current.
    if (hasUrl) {
      testIntegration(listName, setList, instanceId, { recordHealth: true, afterSave: true });
    }
  }

  async function testIntegration(listName, setList, instanceId, { recordHealth = false, afterSave = false } = {}) {
    const currentList = listName === "clients" ? clients : listName === "thirdParty" ? thirdParty : arrApps;
    const selectedIntegration = currentList.find((item) => item.instanceId === instanceId);

    if (!selectedIntegration) {
      return;
    }

    const values = selectedIntegration.values || {};
    const needsUsername = listName === "clients" && downloadClientAuth(selectedIntegration).auth === "userpass";
    const missingUrl = !values.url?.trim();
    const missingUsername = needsUsername && !values.username?.trim();
    const secretOptional =
      listName === "thirdParty" &&
      (selectedIntegration.secretOptional ||
        ["tdarr", "unpackerr", "kometa", "recyclarr"].some((slug) => String(selectedIntegration.name || selectedIntegration.slug || "").toLowerCase().includes(slug)));
    const missingSecret = !secretOptional && !values.secret?.trim() && !isLiveConnected(selectedIntegration);
    const invalidUrl = values.url?.trim() && !/^https?:\/\//i.test(values.url.trim());
    const validationError = invalidUrl
      ? `${afterSave ? "Saved, but " : ""}URL must start with http:// or https://`
      : afterSave
        ? "Saved — fill in the remaining fields to run a health check"
        : "Fill in all required fields before testing";

    setList((current) =>
      current.map((item) => {
        if (item.instanceId !== instanceId) return item;

        if (missingUrl || missingUsername || missingSecret || invalidUrl) {
          return {
            ...item,
            connected: false,
            message: validationError,
            messageType: "error",
          };
        }

        return {
          ...item,
          message: afterSave ? "Saved — running health check..." : "Testing connection...",
          messageType: "success",
        };
      })
    );

    if (missingUrl || missingUsername || missingSecret || invalidUrl) {
      return;
    }

    try {
      const response = await axios.post(
        "/api/integrations/test",
        {
          type: listName === "clients" ? "download" : listName === "thirdParty" ? "thirdParty" : "automation",
          integration: selectedIntegration,
          recordHealth,
        },
        {
          headers: { Authorization: `Bearer ${localStorage.getItem("token")}` },
        }
      );

      setList((current) => {
        const next = current.map((item) =>
          item.instanceId === instanceId
            ? {
                ...item,
                connected: true,
                version: response.data.version,
                message: `${afterSave ? "Saved · " : ""}${response.data.message || `Connected to ${response.data.version}`}`,
                messageType: "success",
              }
            : item
        );
        persistForList(listName, next);
        return next;
      });
      if (Array.isArray(response.data?.history)) setHealthHistory(response.data.history);
    } catch (error) {
      if (Array.isArray(error?.response?.data?.history)) setHealthHistory(error.response.data.history);
      const message = `${afterSave ? "Saved, but health check failed: " : ""}${error?.response?.data?.error || error?.response?.data?.message || "Connection test failed"}`;
      setList((current) => {
        const next = current.map((item) =>
          item.instanceId === instanceId
            ? {
                ...item,
                connected: false,
                message,
                messageType: "error",
              }
            : item
        );
        persistForList(listName, next);
        return next;
      });
    }
  }

  function addClient(name) {
    const client = downloadClientOptions.find((item) => item.name === name);
    if (!client) return;
    setClients((current) => {
      const addedId = `${client.name}-${Date.now()}-${current.length}`;
      setJustAddedId(addedId);
      const next = [
        ...current,
        {
          ...client,
          instanceId: addedId,
          connected: false,
          values: {},
        },
      ];
      persist(arrApps, next, thirdParty);
      return next;
    });
  }

  function addArrInstance(name) {
    const template = automationApps.find((item) => item.name === name);
    if (!template) return;
    setArrApps((current) => {
      const same = current.filter((item) => arrKind(item) === template.slug);
      const addedId = `${template.name}-${Date.now()}-${current.length}`;
      setJustAddedId(addedId);
      const next = [
        ...current,
        {
          ...template,
          instanceId: addedId,
          connected: false,
          values: { label: nextArrLabel(template.name, same) },
        },
      ];
      persist(next, clients, thirdParty);
      return next;
    });
  }

  function removeArrInstance(instanceId) {
    setArrApps((current) => {
      const removed = current.find((item) => item.instanceId === instanceId);
      let next = current.filter((item) => item.instanceId !== instanceId);
      if (removed && !next.some((item) => arrKind(item) === arrKind(removed))) {
        const template = initialAutomationApps.find((item) => arrKind(item) === arrKind(removed));
        if (template) {
          const instanceIdForDefault = next.some((item) => item.instanceId === template.instanceId)
            ? `${template.name}-${Date.now()}`
            : template.instanceId;
          next = [...next, { ...template, instanceId: instanceIdForDefault, connected: false, values: {} }];
        }
      }
      persist(next, clients, thirdParty);
      return next;
    });
  }

  function addFirstRunIntegration(key) {
    const [kind, identifier] = String(key || "").split(":");
    if (kind === "arr") {
      const match = arrApps.find((item) => item.slug === identifier);
      if (match) showFirstRunIntegration(match.instanceId);
      return;
    }

    if (kind === "third") {
      const match = thirdParty.find((item) => item.slug === identifier);
      if (match) showFirstRunIntegration(match.instanceId);
      return;
    }

    if (kind === "download") {
      const existing = clients.find((item) => item.name === identifier && !firstRunVisibleIds.includes(item.instanceId));
      if (existing) {
        showFirstRunIntegration(existing.instanceId);
        return;
      }
      const client = downloadClientOptions.find((item) => item.name === identifier);
      if (!client) return;
      setClients((current) => {
        const nextClient = {
          ...client,
          instanceId: `${client.name}-${Date.now()}-${current.length}`,
          connected: false,
          values: {},
        };
        const next = [...current, nextClient];
        persist(arrApps, next, thirdParty);
        setFirstRunVisibleIds((visible) => [...visible, nextClient.instanceId]);
        return next;
      });
    }
  }

  const overallStates = useMemo(() => summarizeStates([...viewArrApps, ...viewClients, ...viewThirdParty]), [viewArrApps, viewClients, viewThirdParty]);
  const tabLists = { automation: automationOnlyApps, seerr: seerrApps, downloads: viewClients, invites: viewThirdParty };

  const healthByInstance = useMemo(() => {
    const map = new Map();
    healthHistory.forEach((entry) => {
      if (!entry?.instanceId) return;
      if (!map.has(entry.instanceId)) map.set(entry.instanceId, []);
      map.get(entry.instanceId).push(entry);
    });
    return map;
  }, [healthHistory]);
  const diagnosticById = useMemo(() => new Map(diagnostics.map((result) => [result.instanceId, result])), [diagnostics]);

  function renderToolbar() {
    return (
      <div className="jg-int-toolbar" role="group" aria-label={t("INTEGRATIONS_PAGE.TOOLBAR_LABEL")}>
        <button type="button" className="jg-int-btn" onClick={testAllIntegrations} disabled={busyAction === "test-all"}>
          <HeartPulseLineIcon size={15} aria-hidden="true" />
          {busyAction === "test-all" ? t("INTEGRATIONS_PAGE.ACTIONS.TESTING_ALL") : t("INTEGRATIONS_PAGE.ACTIONS.TEST_ALL")}
        </button>
        <button type="button" className="jg-int-btn" onClick={exportIntegrations}>
          <DownloadCloud2FillIcon size={15} aria-hidden="true" />
          {t("INTEGRATIONS_PAGE.ACTIONS.EXPORT")}
        </button>
        <label className="jg-int-btn jg-int-file">
          <UploadCloud2LineIcon size={15} aria-hidden="true" />
          {t("INTEGRATIONS_PAGE.ACTIONS.IMPORT")}
          <input ref={fileInputRef} type="file" accept=".json,application/json" onChange={importIntegrations} />
        </label>
      </div>
    );
  }

  function sectionCount(apps) {
    const summary = summarizeStates(apps);
    return <span className="jg-int-count">{t("INTEGRATIONS_PAGE.GROUPS.COUNT", { connected: summary.connected, total: summary.total })}</span>;
  }

  const showLists = !firstRun && ready;
  const attentionItems = useMemo(
    () =>
      Object.entries(tabLists).flatMap(([tab, list]) => list.filter((app) => integrationState(app) === "attention").map((app) => ({ tab, app }))),
    [automationOnlyApps, seerrApps, viewClients, viewThirdParty],
  );

  const unreadableApps = useMemo(() => [...arrApps, ...clients, ...thirdParty].filter((app) => app.secretUnreadable), [arrApps, clients, thirdParty]);

  // Saves the re-entered keys in one request, reloads the lists from the server (which clears the
  // unreadable flags) and tests every app.
  async function saveRekeyed(values) {
    const patch = (list) =>
      list.map((app) => {
        const secret = String(values[app.instanceId] || "").trim();
        if (!secret) return app;
        const { secretUnreadable, ...rest } = app;
        return { ...rest, values: { ...(rest.values || {}), secret } };
      });
    const payload = { arrApps: patch(arrAppsRef.current), clients: patch(clientsRef.current), thirdParty: patch(thirdPartyRef.current) };
    const response = await axios.post("/api/integrations", payload, { headers: { Authorization: `Bearer ${localStorage.getItem("token")}` } });
    const saved = response.data || payload;
    saveSavedIntegrations(saved);
    setArrApps(normalizeAutomationApps(saved.arrApps));
    if (Array.isArray(saved.clients)) setClients(saved.clients);
    setThirdParty(normalizeThirdPartyApps(saved.thirdParty, saved.arrApps));
    window.dispatchEvent(new CustomEvent("jellyglance-integrations-updated", { detail: saved }));
    setRekeyOpen(false);
    setNotice(t("INTEGRATIONS_PAGE.ATTENTION.REKEY_SAVED", { count: Object.values(values).filter((value) => String(value || "").trim()).length }));
    testAllIntegrations();
  }

  function jumpTo(tab, app) {
    setQuery("");
    setStatusFilter("all");
    selectIntegrationTab(tab);
    setHighlightId(app.instanceId);
  }

  useEffect(() => {
    if (!highlightId || !ready) return undefined;
    const frame = window.requestAnimationFrame(() => {
      document.getElementById(`jg-int-row-${highlightId}`)?.scrollIntoView({ block: "center", behavior: "smooth" });
    });
    const timer = window.setTimeout(() => setHighlightId(""), 2600);
    return () => {
      window.cancelAnimationFrame(frame);
      window.clearTimeout(timer);
    };
  }, [highlightId, ready, activeTab]);

  function onTabKeyDown(event) {
    const keys = ["ArrowLeft", "ArrowRight", "Home", "End"];
    if (!keys.includes(event.key)) return;
    const buttons = [...event.currentTarget.querySelectorAll("button")];
    const index = buttons.indexOf(document.activeElement);
    if (index < 0) return;
    event.preventDefault();
    const next =
      event.key === "Home" ? 0 : event.key === "End" ? buttons.length - 1 : (index + (event.key === "ArrowRight" ? 1 : -1) + buttons.length) % buttons.length;
    buttons[next].focus();
    buttons[next].click();
  }

  function renderFilter(list) {
    return (
      <FilterBar query={query} onQuery={setQuery} status={statusFilter} onStatus={setStatusFilter} counts={summarizeStates(list)} />
    );
  }

  function renderNoMatch() {
    return (
      <IntegrationEmpty
        title={t("INTEGRATIONS_PAGE.FILTER.NO_MATCH_TITLE")}
        action={
          <button
            type="button"
            className="jg-int-btn"
            onClick={() => {
              setQuery("");
              setStatusFilter("all");
            }}
          >
            {t("INTEGRATIONS_PAGE.FILTER.CLEAR_FILTERS")}
          </button>
        }
      >
        {t("INTEGRATIONS_PAGE.FILTER.NO_MATCH_BODY")}
      </IntegrationEmpty>
    );
  }

  // One bordered card: optional group header, column header, then the rows.
  function renderList({ apps, listName, setList, type, removable, onRemove, groupHead = null }) {
    return (
      <div className="jg-int-card">
        {groupHead}
        <div className="jg-int-colhead" aria-hidden="true">
          <span>{t("INTEGRATIONS_PAGE.COLUMNS.APP")}</span>
          <span>{t("INTEGRATIONS_PAGE.COLUMNS.ADDRESS")}</span>
          <span>{t("INTEGRATIONS_PAGE.COLUMNS.STATUS")}</span>
          <span>{t("INTEGRATIONS_PAGE.COLUMNS.HEALTH")}</span>
          <span />
        </div>
        <ul className="jg-int-list">
          {configuredFirst(apps).map((app) => (
            <IntegrationCard
              key={app.instanceId}
              app={app}
              type={type}
              collapsible
              startOpen={app.instanceId === justAddedId}
              highlight={app.instanceId === highlightId}
              healthEntries={healthByInstance.get(app.instanceId) || []}
              outage={outages[app.instanceId] || null}
              diagnostic={diagnosticById.get(app.instanceId) || null}
              onChange={(instanceId, field, value) => updateIntegration(listName, setList, instanceId, field, value)}
              onRemove={onRemove || ((instanceId) => removeIntegration(listName, setList, instanceId))}
              onSave={(instanceId) => saveIntegration(listName, setList, instanceId)}
              onTest={(instanceId) => testIntegration(listName, setList, instanceId)}
              onCopySecret={copySecret}
              removable={typeof removable === "function" ? removable(app) : Boolean(removable)}
              pairOptions={listName === "arrApps" ? bazarrPairOptions(arrApps) : []}
            />
          ))}
        </ul>
      </div>
    );
  }

  return (
    <div className={`integrations-page${embedded ? " is-embedded" : ""}${firstRun ? " is-first-run" : ""}`}>
      {firstRun ? (
        <section className="integrations-hero">
          <div>
            <p>Media control</p>
            <h1>Integrations</h1>
            <span>Connect as many Sonarr, Radarr and other Arr instances as your stack needs, plus download clients.</span>
          </div>
          <div className="integrations-status">
            <Plug2FillIcon />
            <strong>{connectorCount}</strong>
            <span>connectors</span>
          </div>
        </section>
      ) : (
        <section className="integrations-hero jg-int-hero">
          <div className="jg-int-hero-copy">
            <p>{t("INTEGRATIONS_PAGE.EYEBROW")}</p>
            <h1>{t("INTEGRATIONS_PAGE.TITLE")}</h1>
            <span>{t("INTEGRATIONS_PAGE.SUBTITLE")}</span>
          </div>
          <ul className="jg-int-stats" aria-label={t("INTEGRATIONS_PAGE.SUMMARY_LABEL")}>
            <li className="is-connected">
              <i aria-hidden="true" />
              <strong>{overallStates.connected}</strong>
              <span>{t("INTEGRATIONS_PAGE.SUMMARY.CONNECTED")}</span>
            </li>
            <li className="is-attention">
              <i aria-hidden="true" />
              <strong>{overallStates.attention}</strong>
              <span>{t("INTEGRATIONS_PAGE.SUMMARY.ATTENTION")}</span>
            </li>
            <li className="is-unset">
              <i aria-hidden="true" />
              <strong>{overallStates.unset}</strong>
              <span>{t("INTEGRATIONS_PAGE.SUMMARY.UNSET")}</span>
            </li>
            <li className="is-total">
              <strong>{connectorCount}</strong>
              <span>{t("INTEGRATIONS_PAGE.CONNECTORS")}</span>
            </li>
          </ul>
        </section>
      )}

      {firstRun ? (
        <section className="first-run-groups">
          <nav className="first-run-group-tabs" aria-label="Integration groups">
            {firstRunGroups.map((group, index) => {
              const count = firstRunConfiguredIntegrations.filter((app) => firstRunGroupOf(app) === group.id).length;
              return (
                <button
                  type="button"
                  key={group.id}
                  className={group.id === activeFirstRunGroup.id ? "is-active" : ""}
                  aria-current={group.id === activeFirstRunGroup.id ? "step" : undefined}
                  onClick={() => onFirstRunGroupChange?.(group.id)}
                >
                  <span className="first-run-group-num">{index + 1}</span>
                  {group.label}
                  {count ? <span className="first-run-group-count">{count}</span> : null}
                </button>
              );
            })}
            <span className="first-run-group-tools">
              {loadedSavedIntegrations && firstRunConfiguredIntegrations.length ? (
                <button type="button" onClick={testAllIntegrations} disabled={busyAction === "test-all"}>
                  <HeartPulseLineIcon size={16} />
                  {busyAction === "test-all" ? "Testing" : "Test all"}
                </button>
              ) : null}
              <label title="Import integrations from a JellyGlance export">
                <UploadCloud2LineIcon size={16} />
                Import
                <input ref={fileInputRef} type="file" accept=".json,application/json" onChange={importIntegrations} />
              </label>
            </span>
          </nav>

          <p className="first-run-group-hint">{activeFirstRunGroup.hint} Pick the ones you use, or skip this group.</p>

          <div className={`first-run-tile-sections${activeFirstRunGroup.id === "third" ? " is-sectioned" : ""}`}>
          {(activeFirstRunGroup.id === "third"
            ? firstRunOtherSections.map((section) => ({
                label: section.label,
                options: firstRunGroupOptions.filter((option) => section.slugs.includes(option.slug)),
              }))
            : [{ label: "", options: firstRunGroupOptions }]
          ).map((section) => (
            <div className="first-run-tile-section" key={section.label || "all"}>
              {section.label ? <h3 className="first-run-tile-heading">{section.label}</h3> : null}
              <div className="first-run-tiles">
                {section.options.map((option) => {
                  const added = firstRunAddedCount(option);
                  const [kind] = option.key.split(":");
                  return (
                    <button
                      type="button"
                      key={option.key}
                      className={`first-run-tile${added ? " is-added" : ""}`}
                      onClick={() => pickFirstRunTile(option)}
                      title={added && kind === "download" ? `Add another ${option.label}` : option.description}
                    >
                      <span className="first-run-app-picker-icon">
                        <AppIcon app={option} />
                      </span>
                      <span className="first-run-tile-copy">
                        <strong>{option.label}</strong>
                        <small>{option.description}</small>
                      </span>
                      <span className="first-run-tile-state" aria-hidden="true">
                        {added ? (
                          kind === "download" && added > 1 ? `×${added}` : <CheckboxCircleLineIcon size={18} />
                        ) : (
                          <AddLineIcon size={18} />
                        )}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          ))}
          </div>

          {firstRunGroupCards.length ? (
            <div className="integration-grid first-run-group-cards">
              {firstRunGroupCards.map((app) => {
                const group = firstRunListOf(app);
                const type = group === "download" ? "download" : group === "third" ? "thirdParty" : "automation";
                const listName = type === "download" ? "clients" : type === "thirdParty" ? "thirdParty" : "arrApps";
                const setList = type === "download" ? setClients : type === "thirdParty" ? setThirdParty : setArrApps;
                const anchorKey = group === "download" ? null : `${group}:${app.slug}`;
                return (
                  <div key={app.instanceId} id={anchorKey ? `first-run-card-${anchorKey}` : undefined} className="first-run-card-wrap">
                    <IntegrationCard
                      app={app}
                      type={type}
                      onChange={(instanceId, field, value) => updateIntegration(listName, setList, instanceId, field, value)}
                      onRemove={(instanceId) => removeFirstRunIntegration(instanceId, listName, setList, type)}
                      onSave={(instanceId) => saveIntegration(listName, setList, instanceId)}
                      onTest={(instanceId) => testIntegration(listName, setList, instanceId)}
                      onCopySecret={copySecret}
                      removable
                    />
                  </div>
                );
              })}
            </div>
          ) : (
            <div className="first-run-integrations-empty is-compact">
              <span>Nothing added from this group yet.</span>
            </div>
          )}

          {actions ? <div className="first-run-integrations-actions">{actions}</div> : null}
        </section>
      ) : null}

      {showLists ? <AttentionStrip items={attentionItems} onJump={jumpTo} onRekey={unreadableApps.length ? () => setRekeyOpen(true) : null} /> : null}
      {showLists && rekeyOpen && unreadableApps.length ? <RekeyPanel apps={unreadableApps} onSave={saveRekeyed} onCancel={() => setRekeyOpen(false)} /> : null}

      {firstRun ? null : (

      <nav className="integration-subtabs jg-int-tabs" aria-label={t("INTEGRATIONS_PAGE.CATEGORIES_LABEL")} onKeyDown={onTabKeyDown}>
        {availableTabItems.map(([key, label]) => {
          const list = tabLists[key];
          const configured = list ? list.filter((app) => integrationState(app) !== "unset").length : null;
          const attentionCount = list ? list.filter((app) => integrationState(app) === "attention").length : 0;
          const needsAttention = attentionCount > 0;
          return (
            <button
              type="button"
              className={activeTab === key ? "is-active" : ""}
              aria-current={activeTab === key ? "page" : undefined}
              onClick={() => selectIntegrationTab(key)}
              key={key}
            >
              {t(integrationTabLabelKeys[key], { defaultValue: label })}
              {configured !== null ? (
                <span className={`jg-int-tab-count${needsAttention ? " has-attention" : ""}`}>
                  {needsAttention ? attentionCount : configured}
                  {needsAttention ? <span className="jg-int-sr"> ({t("INTEGRATIONS_PAGE.SUMMARY.ATTENTION")})</span> : null}
                </span>
              ) : null}
            </button>
          );
        })}
      </nav>
      )}

      {activeTab === "media-server" ? <JellyfinIntegrationSettings compact firstRun={firstRun} /> : null}

      {activeTab === "media-server" ? (
        <section className="integration-agent-panel">
          <div className="integration-subsection-title">
            <strong>Default media agents</strong>
            <span>Choose the preferred service for TV, movies, and audio workflows.</span>
          </div>
          <div className="integration-agent-grid">
            {Object.entries(defaultAgentOptions).map(([type, options]) => {
              const typeLabel = type === "tv" ? "TV shows" : type === "movies" ? "Movies" : "Audio";
              const selected = agentDefaults[type] || options[0];
              return (
                <div key={type} className="integration-agent-category">
                  <span className="integration-agent-type-label">{typeLabel}</span>
                  <div className="integration-agent-choices">
                    {options.map((option) => {
                      const meta = defaultAgentMeta[option] || {};
                      const isSelected = selected === option;
                      return (
                        <button
                          type="button"
                          key={option}
                          className={`integration-agent-choice${isSelected ? " is-selected" : ""}`}
                          style={{ "--agent-accent": meta.accent || "var(--primary-color)" }}
                          onClick={() => updateAgentDefault(type, option)}
                          aria-pressed={isSelected}
                        >
                          <span className="integration-agent-choice-icon">
                            <AppIcon app={{ name: option, ...meta }} />
                          </span>
                          <span className="integration-agent-choice-copy">
                            <strong>{option}</strong>
                            <small>{meta.role || ""}</small>
                          </span>
                          {isSelected ? <span className="integration-agent-check">✓</span> : null}
                        </button>
                      );
                    })}
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      ) : null}

      {!firstRun && notice ? <div className="integration-notice">{notice}</div> : null}

      {!firstRun && !ready && activeTab !== "media-server" && activeTab !== "metadata" ? <ListSkeleton /> : null}

      {showLists && activeTab === "automation" ? (
        <section className="integration-section jg-int-section">
          <SectionHead
            title={t("INTEGRATIONS_PAGE.SECTIONS.AUTOMATION.TITLE")}
            description={t("INTEGRATIONS_PAGE.SECTIONS.AUTOMATION.DESCRIPTION")}
            aside={
              <div className="jg-int-actionbar">
                <AddMenu
                  label={t("INTEGRATIONS_PAGE.ADD.APP_TYPE")}
                  buttonLabel={t("INTEGRATIONS_PAGE.ACTIONS.ADD_INSTANCE")}
                  options={repeatableArrApps}
                  onPick={addArrInstance}
                />
                {renderToolbar()}
              </div>
            }
          />
          {renderFilter(automationOnlyApps)}
          {(() => {
            const fullGroups = groupArrApps(automationOnlyApps);
            const groups = groupArrApps(filterApps(automationOnlyApps, { query, status: statusFilter })).filter((group) => group.apps.length);
            if (!groups.length) return renderNoMatch();
            return groups.map((group) => (
              <section className="jg-int-group" key={group.id} aria-labelledby={`jg-int-group-${group.id}`}>
                {renderList({
                  apps: group.apps,
                  listName: "arrApps",
                  setList: setArrApps,
                  type: "automation",
                  removable: group.id === "tvAlternative" ? false : (app) => isExtraArrInstance(app, primaryAutomationApps),
                  onRemove: group.id === "tvAlternative" ? undefined : (instanceId) => removeArrInstance(instanceId),
                  groupHead: (
                    <div className="jg-int-group-head">
                      <h3 id={`jg-int-group-${group.id}`}>{t(`${arrGroupKeys[group.id]}.TITLE`)}</h3>
                      {sectionCount(fullGroups.find((full) => full.id === group.id)?.apps || group.apps)}
                      <p>{t(`${arrGroupKeys[group.id]}.DESCRIPTION`)}</p>
                    </div>
                  ),
                })}
              </section>
            ));
          })()}
          <div className="integration-link-panel jg-int-link">
            <div>
              <strong>Automation health</strong>
              <span>Review Bazarr subtitles and Prowlarr indexer status from one JellyGlance view.</span>
            </div>
            <div className="integration-link-actions">
              <Link to="/automation-health">Open Automation Health</Link>
            </div>
          </div>
        </section>
      ) : null}

      {showLists && activeTab === "seerr" ? (
        <section className="integration-section jg-int-section">
          <SectionHead
            title={t("INTEGRATIONS_PAGE.SECTIONS.SEERR.TITLE")}
            description={t("INTEGRATIONS_PAGE.SECTIONS.SEERR.DESCRIPTION")}
            aside={<div className="jg-int-actionbar">{renderToolbar()}</div>}
          />
          {renderFilter(seerrApps)}
          {(() => {
            const visible = filterApps(seerrApps, { query, status: statusFilter });
            if (!visible.length) return renderNoMatch();
            return renderList({ apps: visible, listName: "arrApps", setList: setArrApps, type: "automation", removable: false });
          })()}
        </section>
      ) : null}

      {showLists && activeTab === "downloads" ? (
        <section className="integration-section jg-int-section">
          <SectionHead
            title={t("INTEGRATIONS_PAGE.SECTIONS.DOWNLOADS.TITLE")}
            description={t("INTEGRATIONS_PAGE.SECTIONS.DOWNLOADS.DESCRIPTION")}
            aside={
              <div className="jg-int-actionbar">
                <AddMenu
                  label={t("INTEGRATIONS_PAGE.ADD.CLIENT_TYPE")}
                  buttonLabel={t("INTEGRATIONS_PAGE.ACTIONS.ADD_CLIENT")}
                  options={downloadClientOptions}
                  onPick={addClient}
                />
                {renderToolbar()}
              </div>
            }
          />
          {clients.length ? (
            <>
              {renderFilter(viewClients)}
              {(() => {
                const visible = filterApps(viewClients, { query, status: statusFilter });
                if (!visible.length) return renderNoMatch();
                return renderList({ apps: visible, listName: "clients", setList: setClients, type: "download", removable: true });
              })()}
            </>
          ) : (
            <IntegrationEmpty title={t("INTEGRATIONS_PAGE.EMPTY.DOWNLOADS_TITLE")}>{t("INTEGRATIONS_PAGE.EMPTY.DOWNLOADS_BODY")}</IntegrationEmpty>
          )}
        </section>
      ) : null}

      {showLists && activeTab === "invites" ? (
        <section className="integration-section jg-int-section">
          <SectionHead
            title={t("INTEGRATIONS_PAGE.SECTIONS.INVITES.TITLE")}
            description={t("INTEGRATIONS_PAGE.SECTIONS.INVITES.DESCRIPTION")}
            aside={<div className="jg-int-actionbar">{renderToolbar()}</div>}
          />
          {renderFilter(viewThirdParty)}
          {(() => {
            const fullGroups = groupThirdPartyApps(viewThirdParty);
            const groups = groupThirdPartyApps(filterApps(viewThirdParty, { query, status: statusFilter }));
            if (!groups.length) return renderNoMatch();
            return groups.map((group) => (
              <section className="jg-int-group" key={group.label} aria-labelledby={`jg-int-group-${group.id}`}>
                {renderList({
                  apps: group.apps,
                  listName: "thirdParty",
                  setList: setThirdParty,
                  type: "thirdParty",
                  removable: false,
                  groupHead: (
                    <div className="jg-int-group-head">
                      <h3 id={`jg-int-group-${group.id}`}>{group.label}</h3>
                      {sectionCount(fullGroups.find((full) => full.label === group.label)?.apps || group.apps)}
                    </div>
                  ),
                })}
              </section>
            ));
          })()}
          <div className="integration-link-panel jg-int-link">
            <div>
              <strong>Open connected tools</strong>
              <span>Manage Wizarr invitations, monitor Tdarr transcodes, and review Maintainerr cleanup activity from JellyGlance.</span>
            </div>
            <div className="integration-link-actions">
              <Link to="/wizarr">Open Wizarr links</Link>
              <Link to="/active-transcodes">Open Active Transcodes</Link>
              <Link to="/maintainerr">Open Maintainerr</Link>
            </div>
          </div>
        </section>
      ) : null}

      {!firstRun && activeTab === "metadata" ? (
        <section className="integration-section jg-int-section">
          <SectionHead title={t("INTEGRATIONS_PAGE.SECTIONS.METADATA.TITLE")} description={t("INTEGRATIONS_PAGE.SECTIONS.METADATA.DESCRIPTION")} />
          <div className="jg-int-grid">
            <TmdbMetadataCard />
            <TraktMetadataCard />
            <LetterboxdMetadataCard />
          </div>
          <div className="integration-link-panel jg-int-link">
            <div>
              <strong>Auto collections</strong>
              <span>Build collections from TMDB (Trending, Oscar winners, IMDb Top 250, franchises), Trakt lists and Letterboxd lists, then apply them to your media server.</span>
            </div>
            <div className="integration-link-actions">
              <Link to="/server-management?tab=collections">Open Collections</Link>
            </div>
          </div>
        </section>
      ) : null}

    </div>
  );
}
