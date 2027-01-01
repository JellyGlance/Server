// Letterboxd for each person in the household, from public pages only (Letterboxd's API is
// invite-only and nothing is ever written to anyone's Letterboxd account):
//   - their diary from the public RSS feed (watched date, rating, like, rewatch, review),
//   - reviews and ratings from the people they follow (their friends' feeds),
//   - optionally their watchlist, filed as requests through the normal request rules,
//   - an export of their Jellyfin film history in Letterboxd's import format.
// Accounts live in settings (LetterboxdAccounts); fetched entries live in tables created on first
// use (not migrations), so an older version still starts on the same database.
const axios = require("axios");
const db = require("../db");

const SETTINGS_KEY = "LetterboxdAccounts";
const USER_AGENT = "Mozilla/5.0 (compatible; JellyGlance Letterboxd sync)";
const FEED_EVERY_MS = 60 * 60 * 1000;
const FRIENDS_EVERY_MS = 6 * 60 * 60 * 1000;
const FOLLOWING_EVERY_MS = 24 * 60 * 60 * 1000;
const WATCHLIST_EVERY_MS = 6 * 60 * 60 * 1000;
const MAX_FRIENDS = 50;
const MAX_WATCHLIST_REQUESTS_PER_RUN = 5;
const USERNAME = /^[a-z0-9_]{2,30}$/;

class LetterboxdError extends Error {
  constructor(message, statusCode = 400, code = null) {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
  }
}

// ---- Tables -----------------------------------------------------------------------------------

let tablesReady = null;
function ensureTables() {
  tablesReady ||= (async () => {
    await db.query(`CREATE TABLE IF NOT EXISTS jg_letterboxd_entries (
      guid text PRIMARY KEY,
      username text NOT NULL,
      tmdb_id integer,
      title text NOT NULL,
      year integer,
      rating numeric(2,1),
      liked boolean NOT NULL DEFAULT false,
      rewatch boolean NOT NULL DEFAULT false,
      watched_date date,
      review text,
      link text,
      published_at timestamptz,
      fetched_at timestamptz NOT NULL DEFAULT now()
    )`);
    await db.query("CREATE INDEX IF NOT EXISTS jg_letterboxd_entries_film ON jg_letterboxd_entries (lower(title), year)");
    await db.query("CREATE INDEX IF NOT EXISTS jg_letterboxd_entries_tmdb ON jg_letterboxd_entries (tmdb_id)");
    await db.query("CREATE INDEX IF NOT EXISTS jg_letterboxd_entries_user ON jg_letterboxd_entries (username, watched_date DESC)");
    await db.query(`CREATE TABLE IF NOT EXISTS jg_letterboxd_follows (
      username text NOT NULL,
      friend text NOT NULL,
      fetched_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (username, friend)
    )`);
    await db.query(`CREATE TABLE IF NOT EXISTS jg_letterboxd_watchlist (
      username text NOT NULL,
      title text NOT NULL,
      year integer NOT NULL DEFAULT 0,
      tmdb_id integer,
      status text NOT NULL,
      detail text,
      updated_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (username, title, year)
    )`);
  })().catch((error) => {
    tablesReady = null;
    throw error;
  });
  return tablesReady;
}

// ---- Parsing ----------------------------------------------------------------------------------

function decode(value) {
  return String(value || "")
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;|&apos;|&#8217;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&#(\d+);/g, (_, code) => String.fromCharCode(Number(code)))
    .replace(/&amp;/g, "&");
}

function tag(xml, name) {
  // Elements may carry attributes (<guid isPermaLink="false">).
  const match = new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`).exec(xml);
  return match ? decode(match[1]).trim() : "";
}

// Plain text from HTML: tags are removed until none are left (one pass can leave "<script"
// behind from nested input like "<<b>script>"), then any "<" that could still open a tag goes
// too. A "<" before anything else stays, so "<3" survives.
function stripTags(html) {
  let text = String(html || "");
  for (let previous = null; previous !== text; ) {
    previous = text;
    text = text.replace(/<[^<>]*>/g, "");
  }
  return text.replace(/<(?=[a-z!/?])/gi, "");
}

// The review is the description without the poster paragraph; a plain diary entry's text is
// only "Watched on <date>." and is not a review.
function reviewText(description, guid) {
  if (!/^letterboxd-review-/.test(guid)) return null;
  const html = decode(description)
    .replace(/<p>\s*<img[^>]*>\s*<\/p>/gi, "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/p>\s*<p>/gi, "\n\n");
  const text = stripTags(html)
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return text && !/^Watched on /i.test(text) ? text.slice(0, 4000) : null;
}

// Diary entries from a member's RSS feed (films only; lists in the feed are skipped).
function parseFeed(xml, username) {
  const entries = [];
  for (const match of String(xml || "").matchAll(/<item>([\s\S]*?)<\/item>/g)) {
    const item = match[1];
    const title = tag(item, "letterboxd:filmTitle");
    const guid = tag(item, "guid");
    if (!title || !guid) continue;
    const rating = Number(tag(item, "letterboxd:memberRating"));
    const published = Date.parse(tag(item, "pubDate"));
    entries.push({
      guid,
      username,
      tmdbId: Number(tag(item, "tmdb:movieId")) || null,
      title,
      year: Number(tag(item, "letterboxd:filmYear")) || null,
      rating: Number.isFinite(rating) && rating > 0 ? rating : null,
      liked: /^yes$/i.test(tag(item, "letterboxd:memberLike")),
      rewatch: /^yes$/i.test(tag(item, "letterboxd:rewatch")),
      watchedDate: tag(item, "letterboxd:watchedDate") || null,
      review: reviewText(tag(item, "description"), guid),
      link: tag(item, "link") || null,
      publishedAt: Number.isNaN(published) ? null : new Date(published).toISOString(),
    });
  }
  return entries;
}

function parseFollowing(html) {
  const names = new Set();
  for (const match of String(html || "").matchAll(/<a href="\/([a-z0-9_]+)\/" class="name"/gi)) names.add(match[1].toLowerCase());
  return [...names];
}

function normaliseUsername(value) {
  const name = String(value || "")
    .trim()
    .replace(/^https?:\/\/(www\.)?letterboxd\.com\//i, "")
    .replace(/^@/, "")
    .split("/")[0]
    .toLowerCase();
  if (!USERNAME.test(name)) throw new LetterboxdError("Enter a Letterboxd username (letters, numbers and _), or the link to your profile.", 400, "BAD_USERNAME");
  return name;
}

// ---- Fetching ---------------------------------------------------------------------------------

async function get(path) {
  try {
    const response = await axios.get(`https://letterboxd.com${path}`, { timeout: 20000, headers: { "User-Agent": USER_AGENT }, responseType: "text" });
    return String(response.data || "");
  } catch (error) {
    if (error.response?.status === 404) throw new LetterboxdError("That Letterboxd member was not found, or their profile is private.", 404, "NOT_FOUND");
    throw new LetterboxdError(`Letterboxd could not be reached (${error.response?.status || error.message}).`, 502, "UNREACHABLE");
  }
}

const fetchFeed = async (username) => parseFeed(await get(`/${username}/rss/`), username);

async function fetchFollowing(username) {
  const all = [];
  for (let page = 1; page <= 4 && all.length < MAX_FRIENDS; page += 1) {
    const html = await get(`/${username}/following/${page > 1 ? `page/${page}/` : ""}`);
    const names = parseFollowing(html);
    all.push(...names.filter((name) => name !== username && !all.includes(name)));
    if (!names.length || !/class="next"/.test(html)) break;
  }
  return all.slice(0, MAX_FRIENDS);
}

async function storeEntries(entries) {
  await ensureTables();
  for (const entry of entries) {
    await db.query(
      `INSERT INTO jg_letterboxd_entries (guid, username, tmdb_id, title, year, rating, liked, rewatch, watched_date, review, link, published_at, fetched_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12, now())
       ON CONFLICT (guid) DO UPDATE SET rating = EXCLUDED.rating, liked = EXCLUDED.liked, rewatch = EXCLUDED.rewatch,
         watched_date = EXCLUDED.watched_date, review = EXCLUDED.review, fetched_at = now()`,
      [entry.guid, entry.username, entry.tmdbId, entry.title, entry.year, entry.rating, entry.liked, entry.rewatch, entry.watchedDate, entry.review, entry.link, entry.publishedAt]
    );
  }
}

// ---- Accounts ---------------------------------------------------------------------------------

// One account per JellyGlance person, keyed by their Jellyfin user id (or local:<id>).
function personKey(user) {
  const jellyfinId = user?.jellyfinUser?.id || (user?.authMode === "quick-connect" ? user?.id : null);
  if (jellyfinId) return String(jellyfinId);
  if (user?.id != null) return `local:${user.id}`;
  throw new LetterboxdError("Sign in to link Letterboxd.", 401);
}

// The parts of the signed-in identity a background job needs to act for this person later.
function identityOf(user) {
  const { role, permissions, ...identity } = user || {};
  return {
    authMode: identity.authMode,
    id: identity.id,
    username: identity.username,
    ...(identity.jellyfinUser ? { jellyfinUser: { id: identity.jellyfinUser.id, name: identity.jellyfinUser.name, isAdministrator: Boolean(identity.jellyfinUser.isAdministrator) } } : {}),
  };
}

function accountsIn(settings) {
  return settings?.[SETTINGS_KEY] && typeof settings[SETTINGS_KEY] === "object" ? settings[SETTINGS_KEY] : {};
}

async function readAccounts() {
  return accountsIn(await require("./admin-history").getSettings());
}

// Runs change(accounts) on the accounts as stored now, under the row lock, and stores them.
async function updateAccounts(change) {
  return require("./admin-history").updateSettings((settings) => {
    const accounts = { ...accountsIn(settings) };
    const result = change(accounts);
    settings[SETTINGS_KEY] = accounts;
    return result;
  });
}

function publicAccount(account) {
  if (!account) return null;
  const { identity, ...rest } = account;
  return rest;
}

async function getAccount(user) {
  return publicAccount((await readAccounts())[personKey(user)]);
}

async function linkAccount(user, { username, friends = true, autoRequest = false } = {}) {
  const name = normaliseUsername(username);
  const entries = await fetchFeed(name); // proves the member exists and the profile is public
  await storeEntries(entries);
  const key = personKey(user);
  const account = await updateAccounts((accounts) => {
    const previous = accounts[key] || {};
    accounts[key] = {
      username: name,
      friends: friends !== false,
      autoRequest: Boolean(autoRequest),
      linkedAt: previous.username === name ? previous.linkedAt : new Date().toISOString(),
      identity: identityOf(user),
      displayName: user?.jellyfinUser?.name || user?.username || name,
      synced: { ...(previous.username === name ? previous.synced : {}), feed: new Date().toISOString() },
      error: null,
    };
    return accounts[key];
  });
  return publicAccount(account);
}

async function unlinkAccount(user) {
  await updateAccounts((accounts) => {
    delete accounts[personKey(user)];
  });
}

// ---- Sync -------------------------------------------------------------------------------------

const due = (at, every, now) => !at || now - Date.parse(at) >= every;

// Brings one account up to date: its own diary, who it follows and their diaries, and its
// watchlist when requests are switched on. `force` ignores the intervals ("Sync now").
async function syncAccount(key, { force = false, now = Date.now() } = {}) {
  const accounts = await readAccounts();
  const account = accounts[key];
  if (!account) return null;
  const synced = { ...(account.synced || {}) };
  const report = { feed: 0, friends: 0, friendEntries: 0, requested: [] };
  try {
    if (force || due(synced.feed, FEED_EVERY_MS, now)) {
      const entries = await fetchFeed(account.username);
      await storeEntries(entries);
      report.feed = entries.length;
      synced.feed = new Date(now).toISOString();
    }
    if (account.friends !== false) {
      await ensureTables();
      if (force || due(synced.following, FOLLOWING_EVERY_MS, now)) {
        const friends = await fetchFollowing(account.username);
        await db.query("DELETE FROM jg_letterboxd_follows WHERE username = $1", [account.username]);
        for (const friend of friends) await db.query("INSERT INTO jg_letterboxd_follows (username, friend) VALUES ($1, $2) ON CONFLICT DO NOTHING", [account.username, friend]);
        synced.following = new Date(now).toISOString();
      }
      if (force || due(synced.friends, FRIENDS_EVERY_MS, now)) {
        const { rows } = await db.query("SELECT friend FROM jg_letterboxd_follows WHERE username = $1 ORDER BY friend LIMIT $2", [account.username, MAX_FRIENDS]);
        for (const { friend } of rows) {
          // One friend whose profile went private does not stop the rest.
          const entries = await fetchFeed(friend).catch(() => []);
          await storeEntries(entries);
          report.friendEntries += entries.length;
          await new Promise((resolve) => setTimeout(resolve, 400)); // gentle on Letterboxd
        }
        report.friends = rows.length;
        synced.friends = new Date(now).toISOString();
      }
    }
    if (account.autoRequest && (force || due(synced.watchlist, WATCHLIST_EVERY_MS, now))) {
      report.requested = await requestWatchlist(account);
      synced.watchlist = new Date(now).toISOString();
    }
    account.error = null;
  } catch (error) {
    account.error = error.message;
  }
  account.synced = synced;
  await updateAccounts((fresh) => {
    if (fresh[key]?.username === account.username) fresh[key] = { ...fresh[key], synced, error: account.error };
  });
  return { ...report, error: account.error };
}

// Background: each linked account when its parts are due. Off where automation is switched off.
async function maybeSync() {
  if (process.env.JG_DISABLE_SERVER_AUTOMATION === "1") return;
  const accounts = await readAccounts();
  for (const key of Object.keys(accounts)) {
    await syncAccount(key).catch((error) => console.error(`[LETTERBOXD] Sync for ${accounts[key]?.username} failed:`, error.message));
  }
}

// ---- Library matching -------------------------------------------------------------------------

const titleKey = (title) =>
  String(title || "")
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/&/g, "and")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

// Films in the library, keyed "title|year" (a year either side is accepted when looking up).
async function libraryFilms() {
  const { rows } = await db.query(`SELECT "Id" AS id, "Name" AS name, "ProductionYear" AS year FROM jf_library_items WHERE "Type" = 'Movie' AND archived IS NOT TRUE`);
  const map = new Map();
  for (const row of rows) map.set(`${titleKey(row.name)}|${row.year || ""}`, row);
  return map;
}

function findInLibrary(films, title, year) {
  const key = titleKey(title);
  for (const candidate of [year, year ? year - 1 : null, year ? year + 1 : null, ""]) {
    if (candidate === null) continue;
    const hit = films.get(`${key}|${candidate ?? ""}`);
    if (hit) return hit;
  }
  return null;
}

// ---- Reading ----------------------------------------------------------------------------------

function entryView(row) {
  return {
    username: row.username,
    title: row.title,
    year: row.year,
    // As half stars: db.query turns numeric strings into whole numbers, which would drop the ½.
    rating: row.rating_halves == null ? null : Number(row.rating_halves) / 2,
    liked: row.liked,
    rewatch: row.rewatch,
    watchedDate: row.watched_date ? new Date(row.watched_date).toISOString().slice(0, 10) : null,
    review: row.review,
    link: row.link,
  };
}

// Everything known about one film for this viewer: their own diary entries, the household's
// (other linked accounts) and their friends' (people they follow on Letterboxd).
async function filmActivity(user, { title, year, tmdbId } = {}) {
  await ensureTables();
  const accounts = await readAccounts();
  const mine = accounts[personKey(user)]?.username || null;
  const household = new Map(Object.values(accounts).map((account) => [account.username, account.displayName || account.username]));
  const tmdb = Number(tmdbId) || null;
  const { rows } = await db.query(
    `SELECT *, (rating * 2)::int AS rating_halves FROM jg_letterboxd_entries
      WHERE ($1::int IS NOT NULL AND tmdb_id = $1)
         OR (lower(title) = lower($2) AND ($3::int IS NULL OR year BETWEEN $3 - 1 AND $3 + 1))
      ORDER BY watched_date DESC NULLS LAST, published_at DESC NULLS LAST
      LIMIT 200`,
    [tmdb, String(title || ""), Number(year) || null]
  );
  const friends = mine ? new Set((await db.query("SELECT friend FROM jg_letterboxd_follows WHERE username = $1", [mine])).rows.map((row) => row.friend)) : new Set();
  const result = { linked: Boolean(mine), mine: [], household: [], friends: [] };
  for (const row of rows) {
    const entry = entryView(row);
    if (row.username === mine) result.mine.push(entry);
    else if (household.has(row.username)) result.household.push({ ...entry, name: household.get(row.username) });
    else if (friends.has(row.username)) result.friends.push(entry);
  }
  const rated = [...result.mine, ...result.household].filter((entry) => entry.rating != null);
  result.householdAverage = rated.length ? Math.round((rated.reduce((sum, entry) => sum + entry.rating, 0) / rated.length) * 10) / 10 : null;
  return result;
}

// What the household logged lately, newest first, with the library item when the film is there.
async function householdActivity({ days = 7, limit = 30 } = {}) {
  await ensureTables();
  const accounts = await readAccounts();
  const names = new Map(Object.values(accounts).map((account) => [account.username, account.displayName || account.username]));
  if (!names.size) return { linked: 0, entries: [] };
  const { rows } = await db.query(
    `SELECT *, (rating * 2)::int AS rating_halves FROM jg_letterboxd_entries
      WHERE username = ANY($1::text[]) AND COALESCE(watched_date, published_at::date) >= CURRENT_DATE - $2::int
      ORDER BY COALESCE(watched_date, published_at::date) DESC, published_at DESC NULLS LAST
      LIMIT $3`,
    [[...names.keys()], Math.min(Math.max(Number(days) || 7, 1), 90), Math.min(Number(limit) || 30, 100)]
  );
  const films = await libraryFilms();
  return {
    linked: names.size,
    entries: rows.map((row) => ({ ...entryView(row), name: names.get(row.username), itemId: findInLibrary(films, row.title, row.year)?.id || null })),
  };
}

// Recent reviews and ratings from the people this viewer follows.
async function friendsActivity(user, { limit = 12 } = {}) {
  await ensureTables();
  const mine = (await readAccounts())[personKey(user)]?.username;
  if (!mine) return { linked: false, entries: [] };
  const { rows } = await db.query(
    `SELECT e.*, (e.rating * 2)::int AS rating_halves FROM jg_letterboxd_entries e JOIN jg_letterboxd_follows f ON f.friend = e.username AND f.username = $1
      ORDER BY COALESCE(e.watched_date, e.published_at::date) DESC, e.published_at DESC NULLS LAST LIMIT $2`,
    [mine, Math.min(Number(limit) || 12, 50)]
  );
  const films = await libraryFilms();
  return { linked: true, entries: rows.map((row) => ({ ...entryView(row), itemId: findInLibrary(films, row.title, row.year)?.id || null })) };
}

// Friends' diary rows folded into one card per library film: who logged it, their ratings and
// likes, newest first by how many friends logged it. Films not in the library, and films the
// viewer has logged themselves, are left out. Rows come newest first, so each friend's first row
// for a film is their latest.
function groupFriendsWatching(rows, films, { seen = new Set(), limit = 24 } = {}) {
  const byItem = new Map();
  for (const row of rows) {
    const item = findInLibrary(films, row.title, row.year);
    if (!item || seen.has(item.id)) continue;
    const entry = entryView(row);
    const date = entry.watchedDate || (row.published_at ? new Date(row.published_at).toISOString().slice(0, 10) : null);
    let film = byItem.get(item.id);
    if (!film) {
      film = { itemId: item.id, title: item.name, year: item.year || entry.year || null, latest: date, friends: [] };
      byItem.set(item.id, film);
    }
    if (film.friends.some((friend) => friend.username === entry.username)) continue;
    film.friends.push({ username: entry.username, rating: entry.rating, liked: entry.liked, watchedDate: date, link: entry.link });
    if (date && (!film.latest || date > film.latest)) film.latest = date;
  }
  return [...byItem.values()]
    .map((film) => {
      const rated = film.friends.filter((friend) => friend.rating != null);
      return { ...film, averageRating: rated.length ? Math.round((rated.reduce((sum, friend) => sum + friend.rating, 0) / rated.length) * 2) / 2 : null };
    })
    .sort((a, b) => b.friends.length - a.friends.length || String(b.latest || "").localeCompare(String(a.latest || "")))
    .slice(0, limit);
}

// "Friends are watching" on My Glance: films the people this viewer follows logged lately that
// are already in the library and that the viewer has not logged.
async function friendsWatching(user, { days = 30, limit = 24 } = {}) {
  await ensureTables();
  const mine = (await readAccounts())[personKey(user)]?.username;
  if (!mine) return { linked: false, films: [] };
  const { rows } = await db.query(
    `SELECT e.*, (e.rating * 2)::int AS rating_halves FROM jg_letterboxd_entries e JOIN jg_letterboxd_follows f ON f.friend = e.username AND f.username = $1
      WHERE COALESCE(e.watched_date, e.published_at::date) >= CURRENT_DATE - $2::int
      ORDER BY COALESCE(e.watched_date, e.published_at::date) DESC, e.published_at DESC NULLS LAST LIMIT 1000`,
    [mine, Math.min(Math.max(Number(days) || 30, 1), 180)]
  );
  const films = await libraryFilms();
  const own = await db.query("SELECT title, year FROM jg_letterboxd_entries WHERE username = $1", [mine]);
  const seen = new Set(own.rows.map((row) => findInLibrary(films, row.title, row.year)?.id).filter(Boolean));
  return { linked: true, films: groupFriendsWatching(rows, films, { seen, limit: Math.min(Number(limit) || 24, 60) }) };
}

async function myDiary(user, { limit = 12 } = {}) {
  await ensureTables();
  const mine = (await readAccounts())[personKey(user)]?.username;
  if (!mine) return { linked: false, entries: [] };
  const { rows } = await db.query("SELECT *, (rating * 2)::int AS rating_halves FROM jg_letterboxd_entries WHERE username = $1 ORDER BY watched_date DESC NULLS LAST, published_at DESC NULLS LAST LIMIT $2", [mine, Math.min(Number(limit) || 12, 50)]);
  const films = await libraryFilms();
  return { linked: true, entries: rows.map((row) => ({ ...entryView(row), itemId: findInLibrary(films, row.title, row.year)?.id || null })) };
}

// ---- Export -----------------------------------------------------------------------------------

function csvCell(value) {
  const text = value == null ? "" : String(value);
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

// This person's Jellyfin film history as a Letterboxd import CSV (letterboxd.com/import):
// one row per day a film was watched for at least half its length (or 20 minutes when the length
// is unknown); later watches of the same film are marked as rewatches.
async function exportCsv(user) {
  const jellyfinId = user?.jellyfinUser?.id || (user?.authMode === "quick-connect" ? user?.id : null);
  if (!jellyfinId) throw new LetterboxdError("Export needs a Jellyfin account; local JellyGlance accounts have no watch history of their own.", 400, "NO_JELLYFIN_USER");
  const { rows } = await db.query(
    `SELECT i."Name" AS title, i."ProductionYear" AS year, (a."ActivityDateInserted")::date AS watched
       FROM jf_playback_activity a
       JOIN jf_library_items i ON i."Id" = a."NowPlayingItemId" AND i."Type" = 'Movie'
      WHERE a."UserId" = $1
        AND a."PlaybackDuration" >= CASE WHEN COALESCE(i."RunTimeTicks", 0) > 0 THEN (i."RunTimeTicks" / 10000000) / 2 ELSE 1200 END
      GROUP BY i."Id", i."Name", i."ProductionYear", (a."ActivityDateInserted")::date
      ORDER BY (a."ActivityDateInserted")::date, i."Name"`,
    [String(jellyfinId)]
  );
  const seen = new Set();
  const lines = ["Title,Year,WatchedDate,Rewatch"];
  for (const row of rows) {
    const key = `${row.title}|${row.year || ""}`;
    lines.push([csvCell(row.title), row.year || "", new Date(row.watched).toISOString().slice(0, 10), seen.has(key) ? "true" : "false"].join(","));
    seen.add(key);
  }
  return { csv: `${lines.join("\n")}\n`, films: seen.size, watches: rows.length };
}

// ---- Watchlist requests -----------------------------------------------------------------------

// Films on the member's public watchlist that are not in the library are requested for them,
// through the same rules as the Requests page (quota, routing, hold or auto-approve). Each film is
// tried once; a handful per run so a long watchlist does not flood Seerr.
async function requestWatchlist(account) {
  await ensureTables();
  const hooks = require("./app-hooks");
  const access = await hooks.get("resolveAccess")(account.identity);
  if (!access?.permissions?.requests) return [{ title: null, status: "skipped", detail: "This account may not make requests." }];
  const { fetchLetterboxdList } = require("./list-sources");
  const watchlist = await fetchLetterboxdList(`https://letterboxd.com/${account.username}/watchlist/`);
  const films = await libraryFilms();
  const { rows } = await db.query("SELECT title, year FROM jg_letterboxd_watchlist WHERE username = $1", [account.username]);
  const tried = new Set(rows.map((row) => `${row.title}|${row.year}`));
  const searchSeerr = hooks.get("searchSeerrMedia");
  const done = [];
  for (const film of watchlist) {
    if (done.length >= MAX_WATCHLIST_REQUESTS_PER_RUN) break;
    const year = Number(film.year) || 0;
    if (tried.has(`${film.title}|${year}`) || findInLibrary(films, film.title, year || null)) continue;
    let status = "not-found";
    let detail = null;
    let tmdbId = null;
    try {
      const search = await searchSeerr({ query: film.title });
      const match = (search.results || []).find((result) => result.mediaType === "movie" && (!year || Math.abs(Number(result.year) - year) <= 1) && titleKey(result.title) === titleKey(film.title))
        || (search.results || []).find((result) => result.mediaType === "movie" && (!year || Number(result.year) === year));
      if (match) {
        tmdbId = Number(match.mediaId);
        const filed = await hooks.get("fileMediaRequest")(access.user, { mediaType: "movie", mediaId: tmdbId, sourceId: match.sourceId });
        status = filed.status === 200 ? "requested" : filed.status === 429 ? "over-quota" : "failed";
        detail = filed.status === 200 ? filed.body?.routing?.decision || null : filed.body?.error || null;
        // Over quota: try again on a later run rather than giving up on the film.
        if (filed.status === 429) {
          done.push({ title: film.title, year, status, detail });
          break;
        }
      }
    } catch (error) {
      status = "failed";
      detail = error.message;
    }
    await db.query(
      `INSERT INTO jg_letterboxd_watchlist (username, title, year, tmdb_id, status, detail, updated_at) VALUES ($1,$2,$3,$4,$5,$6, now())
       ON CONFLICT (username, title, year) DO UPDATE SET tmdb_id = EXCLUDED.tmdb_id, status = EXCLUDED.status, detail = EXCLUDED.detail, updated_at = now()`,
      [account.username, film.title, year, tmdbId, status, detail]
    );
    done.push({ title: film.title, year, status, detail });
  }
  if (done.some((item) => item.status === "requested")) console.log(`[LETTERBOXD] Requested ${done.filter((item) => item.status === "requested").length} film(s) from ${account.username}'s watchlist`);
  return done;
}

async function watchlistLog(user, { limit = 20 } = {}) {
  await ensureTables();
  const mine = (await readAccounts())[personKey(user)]?.username;
  if (!mine) return [];
  const { rows } = await db.query("SELECT title, year, status, detail, updated_at FROM jg_letterboxd_watchlist WHERE username = $1 ORDER BY updated_at DESC LIMIT $2", [mine, Math.min(Number(limit) || 20, 100)]);
  return rows.map((row) => ({ title: row.title, year: row.year || null, status: row.status, detail: row.detail, at: row.updated_at }));
}

module.exports = {
  SETTINGS_KEY,
  LetterboxdError,
  parseFeed,
  parseFollowing,
  normaliseUsername,
  titleKey,
  findInLibrary,
  personKey,
  identityOf,
  getAccount,
  linkAccount,
  unlinkAccount,
  syncAccount,
  maybeSync,
  filmActivity,
  householdActivity,
  friendsActivity,
  groupFriendsWatching,
  friendsWatching,
  myDiary,
  exportCsv,
  watchlistLog,
};
