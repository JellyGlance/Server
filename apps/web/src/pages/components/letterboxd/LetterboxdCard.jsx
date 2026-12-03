import { useEffect, useId, useState } from "react";
import { useTranslation } from "react-i18next";
import axios from "../../../lib/axios_instance";
import LetterboxdEntry from "./LetterboxdEntry";
import "../../css/letterboxd.css";

const headers = () => ({ Authorization: `Bearer ${localStorage.getItem("token")}` });
const errorOf = (error, fallback) => error?.response?.data?.error || fallback;

// My Glance: link a Letterboxd profile, then see your diary, your friends' reviews and what was
// requested from your watchlist; export your Jellyfin film history in Letterboxd's import format.
// compact: fewer entries and two-line reviews, for the bottom of My Glance.
export default function LetterboxdCard({ compact = false }) {
  const { t } = useTranslation();
  const uid = useId();
  const [state, setState] = useState({ loaded: false, account: null, watchlist: [] });
  const [form, setForm] = useState({ username: "", friends: true, autoRequest: false });
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [diary, setDiary] = useState([]);
  const [friends, setFriends] = useState([]);
  // Set when watchlist requests were asked for but this account may not make requests.
  const [requestsBlocked, setRequestsBlocked] = useState(false);

  async function load() {
    try {
      const response = await axios.get("/api/letterboxd/me", { headers: headers() });
      const account = response.data?.account || null;
      setState({ loaded: true, account, watchlist: response.data?.watchlist || [], canExport: response.data?.canExport !== false });
      if (account) {
        setForm({ username: account.username, friends: account.friends !== false, autoRequest: Boolean(account.autoRequest) });
        const [mine, theirs] = await Promise.all([
          axios.get("/api/letterboxd/me/diary", { headers: headers(), params: { limit: compact ? 4 : 6 } }).catch(() => ({ data: { entries: [] } })),
          account.friends !== false ? axios.get("/api/letterboxd/me/friends", { headers: headers(), params: { limit: compact ? 6 : 8 } }).catch(() => ({ data: { entries: [] } })) : { data: { entries: [] } },
        ]);
        setDiary(mine.data?.entries || []);
        setFriends(theirs.data?.entries || []);
      }
    } catch (loadError) {
      // No permission (or an older server): the card simply stays hidden.
      setState({ loaded: true, account: null, watchlist: [], hidden: loadError?.response?.status === 403 || loadError?.response?.status === 404 });
    }
  }

  useEffect(() => {
    load();
  }, []);

  async function save(event) {
    event.preventDefault();
    setBusy("link");
    setError("");
    try {
      const response = await axios.put("/api/letterboxd/me", form, { headers: headers() });
      setRequestsBlocked(Boolean(form.autoRequest && response.data?.requestsAllowed === false));
      setEditing(false);
      await load();
    } catch (saveError) {
      setError(errorOf(saveError, t("LETTERBOXD.SYNC_ERROR", { error: "" })));
    } finally {
      setBusy("");
    }
  }

  async function unlink() {
    setBusy("unlink");
    try {
      await axios.delete("/api/letterboxd/me", { headers: headers() });
      setDiary([]);
      setFriends([]);
      setForm({ username: "", friends: true, autoRequest: false });
      await load();
    } finally {
      setBusy("");
    }
  }

  async function syncNow() {
    setBusy("sync");
    setError("");
    try {
      await axios.post("/api/letterboxd/me/sync", {}, { headers: headers(), timeout: 0 });
      await load();
    } catch (syncError) {
      setError(errorOf(syncError, ""));
    } finally {
      setBusy("");
    }
  }

  async function exportCsv() {
    setBusy("export");
    setError("");
    try {
      const response = await axios.get("/api/letterboxd/me/export.csv", { headers: headers(), responseType: "blob" });
      const url = URL.createObjectURL(response.data);
      const link = document.createElement("a");
      link.href = url;
      link.download = `jellyglance-letterboxd-${new Date().toISOString().slice(0, 10)}.csv`;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (exportError) {
      const text = exportError?.response?.data instanceof Blob ? await exportError.response.data.text().catch(() => "") : "";
      let message;
      try {
        message = JSON.parse(text).error;
      } catch {
        message = "";
      }
      setError(message || errorOf(exportError, ""));
    } finally {
      setBusy("");
    }
  }

  if (!state.loaded || state.hidden) return null;
  const account = state.account;
  const showForm = !account || editing;

  return (
    <section className={`lbx-card${compact ? " is-compact" : ""}`} aria-labelledby={`${uid}-title`}>
      <header className="lbx-card-head">
        <h2 id={`${uid}-title`}>
          <span className="lbx-dots" aria-hidden="true">
            <i />
            <i />
            <i />
          </span>
          {t("LETTERBOXD.TITLE")}
        </h2>
        {account && !editing ? (
          <div className="lbx-actions">
            <a href={`https://letterboxd.com/${account.username}/`} target="_blank" rel="noopener noreferrer">
              {t("LETTERBOXD.LINKED_AS", { username: account.username })}
            </a>
            <button type="button" onClick={syncNow} disabled={Boolean(busy)}>
              {busy === "sync" ? t("LETTERBOXD.SYNCING") : t("LETTERBOXD.SYNC_NOW")}
            </button>
            <button type="button" onClick={() => setEditing(true)} disabled={Boolean(busy)}>
              {t("LETTERBOXD.EDIT")}
            </button>
          </div>
        ) : null}
      </header>

      {showForm ? (
        <form className="lbx-form" onSubmit={save}>
          <p>{t("LETTERBOXD.LINK_HELP")}</p>
          <label htmlFor={`${uid}-user`}>{t("LETTERBOXD.USERNAME")}</label>
          <input id={`${uid}-user`} value={form.username} onChange={(event) => setForm({ ...form, username: event.target.value })} autoComplete="off" spellCheck={false} placeholder="letterboxd.com/you" />
          <label className="lbx-check">
            <input type="checkbox" checked={form.friends} onChange={(event) => setForm({ ...form, friends: event.target.checked })} />
            <span>{t("LETTERBOXD.SHOW_FRIENDS")}</span>
          </label>
          <label className="lbx-check">
            <input type="checkbox" checked={form.autoRequest} onChange={(event) => setForm({ ...form, autoRequest: event.target.checked })} />
            <span>
              {t("LETTERBOXD.AUTO_REQUEST")}
              <small>{t("LETTERBOXD.AUTO_REQUEST_HELP")}</small>
            </span>
          </label>
          <div className="lbx-actions">
            <button type="submit" className="is-primary" disabled={Boolean(busy) || !form.username.trim()}>
              {busy === "link" ? t("LETTERBOXD.LINKING") : account ? t("LETTERBOXD.SAVE") : t("LETTERBOXD.LINK")}
            </button>
            {account ? (
              <>
                <button type="button" onClick={() => setEditing(false)} disabled={Boolean(busy)}>
                  {t("LETTERBOXD.CANCEL")}
                </button>
                <button type="button" className="is-danger" onClick={unlink} disabled={Boolean(busy)}>
                  {t("LETTERBOXD.UNLINK")}
                </button>
              </>
            ) : null}
          </div>
        </form>
      ) : null}

      {error ? <p className="lbx-error" role="alert">{error}</p> : null}
      {account?.error ? <p className="lbx-error">{t("LETTERBOXD.SYNC_ERROR", { error: account.error })}</p> : null}
      {requestsBlocked && !editing ? <p className="lbx-muted">{t("LETTERBOXD.AUTO_REQUEST_NOT_ALLOWED")}</p> : null}

      {account && !editing ? (
        <div className="lbx-columns">
          <div>
            <h3>{t("LETTERBOXD.MY_DIARY")}</h3>
            {diary.length ? (
              <ul className="lbx-list">
                {diary.map((entry) => (
                  <LetterboxdEntry key={`${entry.username}-${entry.title}-${entry.watchedDate}`} entry={entry} showWho={false} />
                ))}
              </ul>
            ) : (
              <p className="lbx-muted">{t("LETTERBOXD.NO_DIARY")}</p>
            )}
          </div>
          {account.friends !== false ? (
            <div>
              <h3>{t("LETTERBOXD.FRIENDS")}</h3>
              {friends.length ? (
                <ul className="lbx-list">
                  {friends.map((entry) => (
                    <LetterboxdEntry key={`${entry.username}-${entry.title}-${entry.watchedDate}`} entry={entry} />
                  ))}
                </ul>
              ) : (
                <p className="lbx-muted">{t("LETTERBOXD.NO_FRIENDS")}</p>
              )}
            </div>
          ) : null}
        </div>
      ) : null}

      {account && !editing && state.watchlist.length ? (
        <div className="lbx-watchlist">
          <h3>{t("LETTERBOXD.WATCHLIST_LOG")}</h3>
          <ul>
            {state.watchlist.slice(0, 8).map((item) => (
              <li key={`${item.title}-${item.year}`}>
                <span>
                  {item.title}
                  {item.year ? ` (${item.year})` : ""}
                </span>
                <small className={`is-${item.status}`}>{t(`LETTERBOXD.WATCHLIST_STATUS_${item.status}`, { defaultValue: item.status })}</small>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {state.canExport ? (
        <footer className="lbx-card-foot">
          <button type="button" onClick={exportCsv} disabled={Boolean(busy)}>
            {t("LETTERBOXD.EXPORT")}
          </button>
          <small>{t("LETTERBOXD.EXPORT_HELP")}</small>
        </footer>
      ) : null}
    </section>
  );
}
