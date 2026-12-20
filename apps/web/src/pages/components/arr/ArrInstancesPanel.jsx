import { useEffect, useState } from "react";
import CheckboxCircleLineIcon from "remixicon-react/CheckboxCircleLineIcon";
import ErrorWarningLineIcon from "remixicon-react/ErrorWarningLineIcon";
import axios from "../../../lib/axios_instance";
import { instanceSummary, overlapKinds, formatBytes } from "../../../lib/arr-instances-view";

// Every Sonarr, Radarr, Lidarr, Readarr, Prowlarr and Bazarr side by side, plus a comparison of
// two or more Radarrs (or Sonarrs): titles in both, titles in only one, monitored in one only.

function InstanceCard({ instance }) {
  const summary = instanceSummary(instance);
  return (
    <article className={`automation-service-card arr-instance-card ${summary.ok ? "is-ok" : "is-warning"}`}>
      <div className="automation-service-head">
        <span>{summary.ok ? <CheckboxCircleLineIcon /> : <ErrorWarningLineIcon />}</span>
        <div>
          <h2>{instance.label}</h2>
          <p>
            {instance.kind}
            {instance.version ? ` · ${instance.version}` : ""}
            {instance.tags?.length ? ` · ${instance.tags.map((tag) => `#${tag}`).join(" ")}` : ""}
          </p>
        </div>
      </div>
      {instance.error ? <p className="arr-instance-error">{instance.error}</p> : null}
      {instance.pairedWith?.length ? <p className="arr-instance-note">Paired with {instance.pairedWith.map((paired) => paired.label).join(", ")}</p> : null}
      {instance.rootFolders?.length ? (
        <div className="automation-list">
          <strong>Root folders</strong>
          {instance.rootFolders.map((folder) => (
            <p key={folder.path}>
              <span>{folder.path}</span>
              <small className={folder.accessible ? "" : "is-warn"}>
                {!folder.accessible ? "Not reachable" : folder.freeSpace == null ? "—" : `${formatBytes(folder.freeSpace)} free${folder.totalSpace ? ` of ${formatBytes(folder.totalSpace)}` : ""}`}
              </small>
            </p>
          ))}
        </div>
      ) : null}
      {instance.health?.length ? (
        <div className="automation-issues">
          <strong>Health</strong>
          {instance.health.slice(0, 6).map((row, index) => (
            <p key={`${row.source || row.type}-${index}`}>
              <b>{row.type}</b>
              <span>{row.message}</span>
            </p>
          ))}
        </div>
      ) : instance.ok ? (
        <p className="arr-instance-note">No health warnings.</p>
      ) : null}
    </article>
  );
}

function TitleList({ title, items, total, render }) {
  if (!total) return null;
  return (
    <details className="arr-overlap-list">
      <summary>
        {title} <b>{total}</b>
        {total > items.length ? <small> (first {items.length})</small> : null}
      </summary>
      <ul>
        {items.map((item) => (
          <li key={item.id}>
            <span>
              {item.title}
              {item.year ? ` (${item.year})` : ""}
            </span>
            {render ? <small>{render(item)}</small> : null}
          </li>
        ))}
      </ul>
    </details>
  );
}

function OverlapReport({ kind, label }) {
  const [report, setReport] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  async function run() {
    try {
      setLoading(true);
      setError("");
      const response = await axios.get(`/arr-instances/overlap/${kind}`);
      setReport(response.data);
    } catch (requestError) {
      setError(requestError.response?.data?.error || "Unable to compare instances.");
    } finally {
      setLoading(false);
    }
  }

  return (
    <article className="automation-service-card arr-overlap-card">
      <div className="arr-overlap-head">
        <div>
          <h2>{label}</h2>
          <p>Titles in more than one instance, titles in only one, and titles monitored in one but not another.</p>
        </div>
        <button type="button" onClick={run} disabled={loading}>
          {loading ? "Comparing" : report ? "Compare again" : "Compare"}
        </button>
      </div>
      {error ? <p className="arr-instance-error">{error}</p> : null}
      {report ? (
        <>
          <div className="automation-service-metrics">
            <span>
              <strong>{report.sharedCount}</strong>In more than one
            </span>
            <span>
              <strong>{report.mismatchCount}</strong>Monitored differently
            </span>
            <span>
              <strong>{report.instances.reduce((sum, instance) => sum + instance.onlyCount, 0)}</strong>In one only
            </span>
          </div>
          <TitleList
            title="Monitored in one, not the other"
            items={report.mismatched}
            total={report.mismatchCount}
            render={(item) => item.in.map((where) => `${where.label}: ${where.monitored ? "monitored" : "unmonitored"}`).join(" · ")}
          />
          <TitleList
            title="In more than one instance"
            items={report.shared}
            total={report.sharedCount}
            render={(item) => item.in.map((where) => `${where.label}${where.hasFile ? "" : " (no file)"}`).join(" · ")}
          />
          {report.instances.map((instance) => (
            <div key={instance.instanceId}>
              {instance.error ? <p className="arr-instance-error">{instance.label}: {instance.error}</p> : null}
              <TitleList title={`Only in ${instance.label} (of ${instance.total})`} items={instance.only} total={instance.onlyCount} />
            </div>
          ))}
        </>
      ) : null}
    </article>
  );
}

export default function ArrInstancesPanel() {
  const [data, setData] = useState(null);
  const [error, setError] = useState("");

  async function load() {
    try {
      setError("");
      const response = await axios.get("/arr-instances");
      setData(response.data);
    } catch (requestError) {
      setError(requestError.response?.data?.error || "Unable to check Arr instances.");
    }
  }

  useEffect(() => {
    load();
  }, []);

  const instances = data?.instances || [];
  if (!error && data && !instances.length) return null;
  const compare = overlapKinds(instances);

  return (
    <section className="arr-instances-panel">
      <div className="arr-instances-title">
        <h2>Arr instances</h2>
        <span>Version, health warnings and free space for every connected instance.</span>
        <button type="button" onClick={load}>
          Check again
        </button>
      </div>
      {error ? <div className="automation-health-error">{error}</div> : null}
      {!data && !error ? <p className="arr-instance-note">Checking instances…</p> : null}
      <div className="automation-service-grid">
        {instances.map((instance) => (
          <InstanceCard key={instance.instanceId} instance={instance} />
        ))}
      </div>
      {compare.length ? (
        <div className="automation-service-grid">
          {compare.map(({ kind, label }) => (
            <OverlapReport key={kind} kind={kind} label={label} />
          ))}
        </div>
      ) : null}
    </section>
  );
}
