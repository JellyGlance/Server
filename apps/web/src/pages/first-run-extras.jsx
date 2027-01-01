import { useEffect, useState } from "react";
import Button from "react-bootstrap/Button";
import RefreshLineIcon from "remixicon-react/RefreshLineIcon";
import RocketLineIcon from "remixicon-react/RocketLineIcon";
import ServerLineIcon from "remixicon-react/ServerLineIcon";
import Database2LineIcon from "remixicon-react/Database2LineIcon";
import DashboardLineIcon from "remixicon-react/DashboardLineIcon";
import axios from "../lib/axios_instance";
import Config from "../lib/config";
import baseUrl from "../lib/baseurl";
import { FIRST_RUN_EXTRAS_KEY } from "../lib/first-run";
import Integrations from "./integrations";
import JellystatImport from "./components/settings/JellystatImport";
import TautulliImport from "./components/settings/TautulliImport";
import JellyfinSyncImport from "./components/settings/JellyfinSyncImport";
import TraktImport from "./components/settings/TraktImport";
import { ImportSourceLabel } from "../lib/import-source-logos";
import SetupShell from "./components/setup/SetupShell";
import "./css/settings/settings.css";
import { mediaServerName } from "../lib/media-server";
import { appDisplayName } from "../lib/integrations-view";

// Integrations are set up one group at a time; see firstRunGroups in integrations.jsx.
const INTEGRATION_GROUPS = [
  { id: "arr", label: "Arr apps" },
  { id: "requests", label: "Requests" },
  { id: "download", label: "Download clients" },
  { id: "third", label: "Other apps" },
];

// The first sync's stages, in the order they run (matches classes/first-run-progress.js).
const LAUNCH_STEPS = [
  { key: "JellyfinSync", label: "Libraries and users" },
  { key: "PartialJellyfinSync", label: "Recently added" },
  { key: "JellyfinPlaybackReportingPluginSync", label: "Playback history" },
  { key: "RefreshDashboardStats", label: "Dashboard stats" },
];

// Step 4 offers the same history sources as Settings > Imports.
const IMPORT_SOURCES = [
  { id: "jellystat", label: "Jellystat" },
  { id: "tautulli", label: "Tautulli" },
  { id: "jellyfin", label: "media-server" },
  { id: "trakt", label: "Trakt" },
];

// The wizard's step is kept in the address (?step=imports) and for the browser tab, so a reload or a
// link (once signed in) lands on the same step instead of starting over at integrations. Sign-in
// redirects to the home path and drops the address part, which the tab copy covers.
const EXTRAS_PANELS = ["integrations", "imports", "sync"];
const EXTRAS_STEP_KEY = "jellyglance-first-run-step";

function initialPanel() {
  try {
    const fromUrl = new URLSearchParams(window.location.search).get("step");
    if (EXTRAS_PANELS.includes(fromUrl)) return fromUrl;
    const fromTab = sessionStorage.getItem(EXTRAS_STEP_KEY);
    return EXTRAS_PANELS.includes(fromTab) ? fromTab : "integrations";
  } catch {
    return "integrations";
  }
}

export default function FirstRunExtras() {
  const [activePanel, setActivePanel] = useState(initialPanel);
  // What the final step recaps: the server, how people sign in, and which integrations are connected.
  const [launchSummary, setLaunchSummary] = useState({ server: "", signIn: "", integrations: null });

  useEffect(() => {
    if (activePanel !== "sync") return undefined;
    let ignore = false;
    (async () => {
      const next = { server: "", signIn: "", integrations: [] };
      try {
        const config = await Config.getConfig();
        next.server = config?.hostUrl ? `${mediaServerName()} at ${String(config.hostUrl).replace(/^https?:\/\//, "")}` : "";
        next.signIn = config?.settings?.auth?.label || "";
      } catch {
        /* the recap is a nicety; the step works without it */
      }
      try {
        const { data } = await axios.get("/api/integrations", { headers: { Authorization: `Bearer ${localStorage.getItem("token")}` } });
        next.integrations = ["arrApps", "clients", "thirdParty"]
          .flatMap((list) => (Array.isArray(data?.[list]) ? data[list] : []))
          .filter((app) => app?.connected || String(app?.values?.url || "").trim())
          .map((app) => String(app?.values?.label || appDisplayName(app) || "").trim())
          .filter(Boolean);
      } catch {
        next.integrations = [];
      }
      if (!ignore) setLaunchSummary(next);
    })();
    return () => {
      ignore = true;
    };
  }, [activePanel]);

  useEffect(() => {
    try {
      sessionStorage.setItem(EXTRAS_STEP_KEY, activePanel);
      const url = new URL(window.location.href);
      if (url.searchParams.get("step") === activePanel) return;
      url.searchParams.set("step", activePanel);
      window.history.replaceState(window.history.state, "", url);
    } catch {
      /* address bar not writable: the step just is not remembered */
    }
  }, [activePanel]);
  const [activeImportSource, setActiveImportSource] = useState("jellystat");
  const [integrationGroup, setIntegrationGroup] = useState(INTEGRATION_GROUPS[0].id);
  const groupIndex = INTEGRATION_GROUPS.findIndex((group) => group.id === integrationGroup);
  const nextGroup = INTEGRATION_GROUPS[groupIndex + 1];
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");

  const currentStep = activePanel === "integrations" ? 3 : activePanel === "imports" ? 4 : 5;

  // After "Start first sync" the wizard stays here and shows the sync's progress, then opens the
  // dashboard when it is done (or straight away with "Continue in the background").
  const [syncProgress, setSyncProgress] = useState(null);

  async function openDashboard() {
    localStorage.removeItem(FIRST_RUN_EXTRAS_KEY);
    try {
      sessionStorage.removeItem(EXTRAS_STEP_KEY);
    } catch {
      /* nothing to clear */
    }
    localStorage.removeItem("config");
    await Config.setConfig().catch(() => {});
    window.location.assign(`${baseUrl || ""}/`);
  }

  async function startFirstSync() {
    try {
      setBusy(true);
      setMessage("");
      await axios.post(
        "/api/first-run/start-sync",
        {},
        {
          headers: {
            Authorization: `Bearer ${localStorage.getItem("token")}`,
            "Content-Type": "application/json",
          },
        }
      );
      setSyncProgress({ status: "running", percent: 0, steps: [] });
    } catch (error) {
      setMessage(error.response?.data?.error || "Unable to start the first sync.");
      setBusy(false);
    }
  }

  const syncFinished = syncProgress?.status === "complete" || syncProgress?.status === "finished_with_errors";

  useEffect(() => {
    if (!syncProgress || syncFinished) return undefined;
    let ignore = false;
    const poll = async () => {
      try {
        const { data } = await axios.get("/api/first-run/sync-status", {
          headers: { Authorization: `Bearer ${localStorage.getItem("token")}` },
        });
        if (!ignore && data) setSyncProgress(data);
      } catch {
        /* keep the last known progress; the next poll tries again */
      }
    };
    poll();
    const timer = setInterval(poll, 1500);
    return () => {
      ignore = true;
      clearInterval(timer);
    };
  }, [Boolean(syncProgress), syncFinished]); // eslint-disable-line react-hooks/exhaustive-deps

  // A clean finish opens the dashboard on its own after a moment; with errors, people read first.
  useEffect(() => {
    if (syncProgress?.status !== "complete") return undefined;
    const timer = setTimeout(openDashboard, 2500);
    return () => clearTimeout(timer);
  }, [syncProgress?.status]); // eslint-disable-line react-hooks/exhaustive-deps

  function goNext() {
    if (activePanel === "integrations") {
      if (nextGroup) {
        setIntegrationGroup(nextGroup.id);
        document.querySelector(".setup-content")?.scrollTo({ top: 0 });
        return;
      }
      setActivePanel("imports");
      return;
    }

    if (activePanel === "imports") {
      setActivePanel("sync");
      return;
    }

    startFirstSync();
  }

  function goBack() {
    if (activePanel === "integrations" && groupIndex > 0) {
      setIntegrationGroup(INTEGRATION_GROUPS[groupIndex - 1].id);
      return;
    }

    if (activePanel === "imports") {
      setIntegrationGroup(INTEGRATION_GROUPS[INTEGRATION_GROUPS.length - 1].id);
      setActivePanel("integrations");
      return;
    }

    if (activePanel === "sync") {
      setActivePanel("imports");
    }
  }

  const actionRow = syncProgress ? (
    <div className="setup-button-row setup-extra-actions">
      {!syncFinished ? (
        <Button type="button" className="setup-secondary-button" onClick={openDashboard}>
          Continue in the background
        </Button>
      ) : null}
      <Button type="button" className="setup-button setup-launch-button" onClick={openDashboard} disabled={!syncFinished}>
        {syncFinished ? "Open dashboard" : `Syncing... ${syncProgress.percent || 0}%`}
      </Button>
    </div>
  ) : (
    <div className="setup-button-row setup-extra-actions">
      {activePanel !== "integrations" || groupIndex > 0 ? (
        <Button type="button" className="setup-secondary-button" onClick={goBack} disabled={busy}>
          Back
        </Button>
      ) : null}
      {activePanel === "integrations" ? (
        <Button type="button" className="setup-secondary-button" onClick={() => setActivePanel("sync")} disabled={busy}>
          Skip to sync
        </Button>
      ) : null}
      <Button type="button" className={`setup-button${activePanel === "sync" ? " setup-launch-button" : ""}`} onClick={goNext} disabled={busy}>
        {busy
          ? "Starting sync..."
          : activePanel === "sync"
            ? "Start first sync"
            : activePanel === "integrations" && nextGroup
              ? `Next: ${nextGroup.label}`
              : activePanel === "integrations"
                ? "Next: History import"
                : "Next: First sync"}
      </Button>
    </div>
  );

  return (
    <SetupShell
      step={currentStep}
      eyebrow={activePanel === "integrations" ? "" : activePanel === "imports" ? "Legacy history" : "Build dashboard"}
      title={
        activePanel === "integrations"
          ? ""
          : activePanel === "imports"
            ? "Import old watch history"
            : "Start the first sync"
      }
      description={
        activePanel === "integrations"
          ? ""
          : activePanel === "imports"
            ? `Import history from Jellystat, Tautulli, ${mediaServerName()} or Trakt and match users before the initial ${mediaServerName()} sync fills the rest of the dashboard.`
            : `JellyGlance will run the first full ${mediaServerName()} sync, recently added sync, Playback Reporting import, and dashboard stat refresh.`
      }
      minimal
    >
      <div className={`setup-extras ${activePanel === "integrations" ? "is-integrations-step" : ""}`}>
        {message ? <div className="setup-connection-status is-error">{message}</div> : null}

        <div className="setup-extra-panel">
          {activePanel === "integrations" ? <Integrations
              embedded
              firstRun
              actions={actionRow}
              firstRunGroup={integrationGroup}
              onFirstRunGroupChange={setIntegrationGroup}
            /> : null}
          {activePanel === "imports" ? (
            <>
              <div className="setup-import-intro">
                <div>
                  <strong>
                    Bring in old watch history <span className="setup-optional-badge">Optional</span>
                  </strong>
                  <span>
                    Moving from Jellystat or Tautulli, already tracking plays in {mediaServerName()}, or logging on Trakt? Import it so
                    your stats start with the full picture. Starting fresh? Just continue.
                  </span>
                </div>
                <div className="setup-import-source-tabs" role="tablist" aria-label="History import source">
                  {IMPORT_SOURCES.map((source) => (
                    <button
                      key={source.id}
                      type="button"
                      role="tab"
                      aria-selected={activeImportSource === source.id}
                      className={activeImportSource === source.id ? "is-active" : ""}
                      onClick={() => setActiveImportSource(source.id)}
                    >
                      <ImportSourceLabel source={source.id} label={source.label === "media-server" ? mediaServerName() : source.label} />
                    </button>
                  ))}
                </div>
              </div>
              {activeImportSource === "jellystat" ? <JellystatImport compact /> : null}
              {activeImportSource === "tautulli" ? <TautulliImport compact /> : null}
              {activeImportSource === "jellyfin" ? <JellyfinSyncImport compact /> : null}
              {activeImportSource === "trakt" ? <TraktImport compact /> : null}
            </>
          ) : null}
          {activePanel === "sync" ? (
            <section className="setup-launch" aria-labelledby="setup-launch-title">
              <div className="setup-launch-hero">
                <span className="setup-launch-orb" aria-hidden="true">
                  <RocketLineIcon size={30} />
                </span>
                <div>
                  <h3 id="setup-launch-title">{syncProgress ? "First sync" : "Ready to build your dashboard"}</h3>
                  <p>
                    {syncProgress
                      ? `Reading your libraries, users and history from ${mediaServerName()}.`
                      : `JellyGlance reads everything from ${mediaServerName()} once, then keeps it up to date. Anything you skipped can be set up later in Settings.`}
                  </p>
                </div>
              </div>

              {syncProgress ? (
                <div className="setup-launch-progress" role="status" aria-live="polite">
                  <div className="setup-launch-progress-head">
                    <strong>
                      {syncProgress.status === "complete"
                        ? "Your dashboard is ready"
                        : syncProgress.status === "finished_with_errors"
                          ? "Finished, with some problems"
                          : "Building your dashboard..."}
                    </strong>
                    <span>{syncProgress.percent || 0}%</span>
                  </div>
                  <div
                    className={`setup-launch-bar is-${syncProgress.status}`}
                    role="progressbar"
                    aria-label="First sync progress"
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-valuenow={syncProgress.percent || 0}
                  >
                    <span style={{ width: `${Math.max(3, syncProgress.percent || 0)}%` }} />
                  </div>
                  <ol className="setup-launch-progress-steps">
                    {(syncProgress.steps?.length ? syncProgress.steps : LAUNCH_STEPS.map((step) => ({ ...step, status: "pending" }))).map((step) => (
                      <li key={step.key || step.label} className={`is-${step.status}`}>
                        <span className="setup-launch-step-state" aria-hidden="true" />
                        <div>
                          <strong>{step.label}</strong>
                          <small>
                            {step.status === "running"
                              ? step.detail || "Working..."
                              : step.status === "done"
                                ? "Done"
                                : step.status === "failed"
                                  ? "Did not finish. You can run it again later under Server › Jobs."
                                  : step.status === "skipped"
                                    ? "Skipped (already running or not needed)"
                                    : "Waiting"}
                          </small>
                        </div>
                      </li>
                    ))}
                  </ol>
                </div>
              ) : (
              <div className="setup-launch-body">
                  <section className="setup-launch-recap" aria-labelledby="setup-launch-recap-title">
                    <h4 id="setup-launch-recap-title">Your setup</h4>
                    <dl>
                      <div>
                        <dt>Media server</dt>
                        <dd>{launchSummary.server || mediaServerName()}</dd>
                      </div>
                      <div>
                        <dt>Sign-in</dt>
                        <dd>{launchSummary.signIn || "Set"}</dd>
                      </div>
                      <div>
                        <dt>Integrations</dt>
                        <dd>
                          {launchSummary.integrations === null
                            ? "Checking..."
                            : launchSummary.integrations.length
                              ? `${launchSummary.integrations.length} connected: ${launchSummary.integrations.slice(0, 4).join(", ")}${launchSummary.integrations.length > 4 ? "..." : ""}`
                              : "None yet (add them any time in Settings)"}
                        </dd>
                      </div>
                    </dl>
                  </section>
  
                  <section className="setup-launch-steps" aria-labelledby="setup-launch-steps-title">
                    <h4 id="setup-launch-steps-title">What the first sync does</h4>
                    <ol>
                      {[
                        { icon: ServerLineIcon, title: "Libraries and users", text: `Reads every library and user from ${mediaServerName()}.` },
                        { icon: RefreshLineIcon, title: "Recently added", text: "Fills the home page with your newest media." },
                        { icon: Database2LineIcon, title: "Playback history", text: "Imports past plays from the Playback Reporting plugin, if it is installed." },
                        { icon: DashboardLineIcon, title: "Dashboard stats", text: "Builds the charts and totals from all of the above." },
                      ].map((task) => (
                        <li key={task.title}>
                          <span className="setup-launch-task-icon" aria-hidden="true">
                            <task.icon size={18} />
                          </span>
                          <div>
                            <strong>{task.title}</strong>
                            <small>{task.text}</small>
                          </div>
                        </li>
                      ))}
                    </ol>
                  </section>
                </div>
  
              )}
              <p className="setup-launch-note">
                {syncFinished
                  ? "You can run any stage again later under Server › Jobs."
                  : "Big libraries can take a few minutes. You can use JellyGlance straight away while it runs; progress is under Server › Jobs."}
              </p>
            </section>
          ) : null}
        </div>

        {activePanel !== "integrations" ? actionRow : null}
      </div>
    </SetupShell>
  );
}
