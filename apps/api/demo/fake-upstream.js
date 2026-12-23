// A stand-in Jellyfin and Seerr for the demo server, answering from demo/fixtures.js. JellyGlance is
// pointed at it like a real server (JF_HOST, and a Seerr integration at /seerr), so its own sync
// fills the database the normal way. Only reads are meaningful: writes are accepted and ignored.
// Paths are matched case-insensitively, as Jellyfin does.
const http = require("node:http");
const { placeholderPng } = require("./placeholder-image");

const SEERR_PREFIX = "/seerr/api/v1";

function createFakeUpstream({ fixtures, apiKey }) {
  const { users, libraries, movies, series, seasons, episodes, people, requests, serverId } = fixtures;
  const allItems = [...movies, ...series, ...seasons, ...episodes];
  const itemsById = new Map(allItems.map((item) => [item.Id, item]));
  const usersById = new Map(users.map((user) => [user.id, user]));

  // ---- Jellyfin ------------------------------------------------------------------------------
  const jfUser = (user) => ({
    Id: user.id,
    Name: user.name,
    ServerId: serverId,
    PrimaryImageTag: `avatar-${user.id.slice(0, 8)}`,
    HasPassword: true,
    LastLoginDate: new Date(Date.now() - user.index * 3600_000).toISOString(),
    LastActivityDate: new Date(Date.now() - user.index * 1800_000).toISOString(),
    Policy: { IsAdministrator: Boolean(user.admin), IsDisabled: false, EnableAllFolders: true },
  });
  const jfLibrary = (library) => ({
    Id: library.id,
    Name: library.name,
    ServerId: serverId,
    Type: "CollectionFolder",
    IsFolder: true,
    CollectionType: library.collectionType,
    ImageTags: {},
  });
  const descendantsOf = (parentId) => {
    const result = [];
    const walk = (id) => {
      for (const item of allItems) {
        if (item.ParentId === id) {
          result.push(item);
          if (item.IsFolder) walk(item.Id);
        }
      }
    };
    walk(parentId);
    return result;
  };
  const page = (items, query) => {
    const start = Number(query.get("startIndex") || query.get("StartIndex") || 0);
    const limit = Number(query.get("limit") || query.get("Limit") || items.length || 1);
    return { Items: items.slice(start, start + limit), TotalRecordCount: items.length, StartIndex: start };
  };
  const byNewest = (list) => [...list].sort((a, b) => String(b.DateCreated).localeCompare(String(a.DateCreated)));
  const scheduledTasks = [
    ["Scan Media Library", "Library", "Idle"],
    ["Refresh People", "Library", "Idle"],
    ["Extract Chapter Images", "Library", "Idle"],
    ["Clean Cache Directory", "Maintenance", "Idle"],
    ["Clean Log Directory", "Maintenance", "Idle"],
    ["Optimize database", "Maintenance", "Idle"],
  ].map(([name, category, state], index) => ({
    Id: `task-${index + 1}`,
    Key: name.replace(/\s+/g, ""),
    Name: name,
    Category: category,
    State: state,
    Description: `${name} (demo)`,
    LastExecutionResult: { Status: "Completed", StartTimeUtc: new Date(Date.now() - (index + 1) * 3600_000).toISOString(), EndTimeUtc: new Date(Date.now() - (index + 1) * 3500_000).toISOString() },
    Triggers: [{ Type: "IntervalTrigger", IntervalTicks: 12 * 36_000_000_000 }],
  }));

  function jellyfin(method, path, query) {
    const lower = path.toLowerCase();
    if (method !== "GET") return { status: 204 };
    if (lower === "/system/info/public" || lower === "/system/info") {
      return { body: { ProductName: "Jellyfin Server", ServerName: "JellyGlance Demo", Version: "10.10.7", Id: serverId, OperatingSystem: "Linux", StartupWizardCompleted: true } };
    }
    if (lower === "/system/configuration") return { body: { ServerName: "JellyGlance Demo" } };
    if (lower === "/users") return { body: users.map(jfUser) };
    let match = /^\/users\/([0-9a-f]{32})$/.exec(lower);
    if (match) return usersById.has(match[1]) ? { body: jfUser(usersById.get(match[1])) } : { status: 404 };
    if (lower === "/library/mediafolders") return { body: { Items: libraries.map(jfLibrary), TotalRecordCount: libraries.length } };
    if (lower === "/library/virtualfolders") return { body: libraries.map((library) => ({ Name: library.name, ItemId: library.id, CollectionType: library.collectionType, Locations: [`/media/${library.name}`] })) };
    if (lower === "/items" || /^\/users\/[0-9a-f]{32}\/items$/.test(lower)) {
      const ids = String(query.get("ids") || query.get("Ids") || "").split(",").filter(Boolean);
      const parentId = query.get("ParentId") || query.get("parentId");
      let items = ids.length ? ids.map((id) => itemsById.get(id)).filter(Boolean) : parentId ? descendantsOf(parentId) : [...movies, ...series];
      const types = String(query.get("IncludeItemTypes") || query.get("includeItemTypes") || "").split(",").filter(Boolean);
      if (types.length) items = items.filter((item) => types.includes(item.Type));
      if (String(query.get("sortBy") || "").includes("DateCreated")) items = byNewest(items);
      return { body: page(items, query) };
    }
    match = /^\/users\/[0-9a-f]{32}\/items\/latest$/.exec(lower);
    if (match) {
      const parentId = query.get("ParentId") || query.get("parentId");
      const pool = parentId ? descendantsOf(parentId).filter((item) => ["Movie", "Episode"].includes(item.Type)) : [...movies, ...episodes];
      return { body: byNewest(pool).slice(0, Number(query.get("Limit") || query.get("limit") || 20)) };
    }
    match = /^\/(?:users\/[0-9a-f]{32}\/)?items\/([0-9a-f]{32})$/.exec(lower);
    if (match) return itemsById.has(match[1]) ? { body: itemsById.get(match[1]) } : { status: 404 };
    match = /^\/items\/([0-9a-f]{32})\/playbackinfo$/.exec(lower);
    if (match) return itemsById.has(match[1]) ? { body: { MediaSources: itemsById.get(match[1]).MediaSources || [] } } : { status: 404 };
    match = /^\/items\/([0-9a-f]{32})\/images\/(\w+)/.exec(lower);
    if (match) return { image: placeholderPng(match[1], match[2] === "backdrop" ? "backdrop" : "poster") };
    match = /^\/users\/([0-9a-f]{32})\/images\/primary/.exec(lower);
    if (match) return { image: placeholderPng(match[1], "square") };
    match = /^\/shows\/([0-9a-f]{32})\/seasons$/.exec(lower);
    if (match) return { body: { Items: seasons.filter((season) => season.SeriesId === match[1]) } };
    match = /^\/shows\/([0-9a-f]{32})\/episodes$/.exec(lower);
    if (match) {
      const seasonId = query.get("seasonId") || query.get("SeasonId");
      return { body: { Items: episodes.filter((episode) => episode.SeriesId === match[1] && (!seasonId || episode.SeasonId === seasonId)) } };
    }
    if (lower === "/shows/nextup") return { body: { Items: series.map((show) => episodes.find((episode) => episode.SeriesId === show.Id)).filter(Boolean).slice(0, 6), TotalRecordCount: 6 } };
    if (lower === "/sessions") return { body: [] };
    if (lower === "/scheduledtasks") return { body: scheduledTasks };
    match = /^\/scheduledtasks\/([\w-]+)$/.exec(lower);
    if (match) return { body: scheduledTasks.find((task) => task.Id === match[1]) || scheduledTasks[0] };
    if (lower === "/devices") {
      const devices = users.map((user, index) => ({
        Id: `device-${user.id.slice(0, 8)}`,
        Name: ["Firefox", "Living Room TV", "iPhone", "Desktop PC", "Apple TV", "Pixel"][index % 6],
        AppName: ["Jellyfin Web", "Jellyfin Android TV", "Swiftfin", "Jellyfin Media Player", "Infuse", "Findroid"][index % 6],
        AppVersion: "10.10.7",
        LastUserName: user.name,
        LastUserId: user.id,
        DateLastActivity: new Date(Date.now() - index * 5400_000).toISOString(),
      }));
      return { body: { Items: devices, TotalRecordCount: devices.length } };
    }
    if (lower === "/plugins") {
      return { body: [{ Id: "demo-plugin-1", Name: "Open Subtitles", Version: "20.0.0.0", Status: "Active", Description: "Demo plugin", HasImage: false }] };
    }
    if (lower === "/packages") return { body: [] };
    return { body: [] };
  }

  // ---- Seerr ---------------------------------------------------------------------------------
  // Every title Seerr knows: the library's movies and shows (by their TMDB id) plus titles that
  // were only requested.
  const catalog = new Map();
  for (const item of [...movies, ...series]) {
    const tmdbId = Number(item.ProviderIds?.Tmdb);
    catalog.set(`${item.Type === "Series" ? "tv" : "movie"}:${tmdbId}`, { tmdbId, mediaType: item.Type === "Series" ? "tv" : "movie", title: item.Name, year: item.ProductionYear, genres: item.Genres || [], rating: item.CommunityRating, item });
  }
  for (const request of requests) {
    const key = `${request.type}:${request.media.tmdbId}`;
    if (!catalog.has(key)) catalog.set(key, { tmdbId: request.media.tmdbId, mediaType: request.type, title: request.title, year: request.year, genres: ["Drama"], rating: 7.1 });
  }
  const catalogList = [...catalog.values()];
  const requestFor = (entry) => requests.find((request) => request.media.tmdbId === entry.tmdbId && request.type === entry.mediaType);
  const mediaInfo = (entry) => {
    const request = requestFor(entry);
    const status = entry.item ? 5 : request ? request.media.status : 1;
    return { id: 7000 + entry.tmdbId % 1000, tmdbId: entry.tmdbId, mediaType: entry.mediaType, status, jellyfinMediaId: entry.item?.Id || null, requests: request ? [request] : [] };
  };
  const summary = (entry) => ({
    id: entry.tmdbId,
    mediaType: entry.mediaType,
    [entry.mediaType === "tv" ? "name" : "title"]: entry.title,
    [entry.mediaType === "tv" ? "firstAirDate" : "releaseDate"]: `${entry.year}-05-01`,
    overview: "A made-up title from the JellyGlance demo catalogue.",
    posterPath: `/demo-${entry.mediaType}-${entry.tmdbId}.png`,
    backdropPath: `/demo-backdrop-${entry.mediaType}-${entry.tmdbId}.png`,
    voteAverage: entry.rating,
    popularity: (entry.tmdbId % 97) + 10,
    genreIds: [18],
    mediaInfo: mediaInfo(entry),
  });
  const credits = (entry) => {
    const offset = entry.tmdbId % people.length;
    const cast = [0, 1, 2, 3].map((n) => people[(offset + n) % people.length]).map((person, order) => ({ id: person.id, name: person.name, character: `Character ${order + 1}`, order, profilePath: `/demo-person-${person.id}.png` }));
    const crew = [
      { ...people[(offset + 5) % people.length], job: "Director", department: "Directing" },
      { ...people[(offset + 6) % people.length], job: "Screenplay", department: "Writing" },
    ].map((person) => ({ id: person.id, name: person.name, job: person.job, department: person.department, profilePath: null }));
    return { cast, crew };
  };
  const detail = (entry) => {
    const base = summary(entry);
    const local = entry.item;
    return {
      ...base,
      tagline: "Invented for the demo.",
      status: entry.mediaType === "tv" ? "Returning Series" : "Released",
      genres: entry.genres.map((name, index) => ({ id: 100 + index, name })),
      runtime: local?.RunTimeTicks ? Math.round(local.RunTimeTicks / 600_000_000) : 102,
      credits: credits(entry),
      productionCompanies: [{ id: 1, name: "Demo Pictures" }],
      networks: entry.mediaType === "tv" ? [{ id: 1, name: "Demo Network" }] : [],
      createdBy: entry.mediaType === "tv" ? [{ id: people[0].id, name: people[0].name }] : [],
      keywords: [{ id: 1, name: "demo" }],
      numberOfSeasons: entry.mediaType === "tv" ? seasons.filter((season) => season.SeriesId === local?.Id).length || 1 : undefined,
      seasons: entry.mediaType === "tv" ? [{ id: 1, seasonNumber: 1, name: "Season 1", episodeCount: 8 }] : undefined,
      releases: { results: [{ iso_3166_1: "US", release_dates: [{ certification: "PG-13" }] }] },
      contentRatings: { results: [{ iso_3166_1: "US", rating: "TV-14" }] },
      externalIds: {},
    };
  };
  const pageOf = (results, query, size = 20) => {
    const pageNumber = Math.max(1, Number(query.get("page") || 1));
    return { page: pageNumber, totalPages: Math.max(1, Math.ceil(results.length / size)), totalResults: results.length, results: results.slice((pageNumber - 1) * size, pageNumber * size) };
  };
  const seerrRequest = (request) => {
    const entry = catalog.get(`${request.type}:${request.media.tmdbId}`);
    return { ...request, media: { ...request.media, ...(entry ? { jellyfinMediaId: entry.item?.Id || null } : {}) }, modifiedBy: null, is4k: false, serverId: 0, profileId: 1, rootFolder: "/media" };
  };
  const seerrUsers = users.map((user) => ({ id: user.index + 1, displayName: user.name, jellyfinUsername: user.name, jellyfinUserId: user.id, email: `${user.name.toLowerCase()}@demo.invalid`, permissions: user.admin ? 2 : 32, requestCount: requests.filter((request) => request.requestedBy.id === user.index + 1).length, avatar: null }));
  const issues = [
    { id: 31, issueType: 1, status: 1, problemSeason: 0, problemEpisode: 0, createdAt: new Date(Date.now() - 86400_000).toISOString(), media: mediaInfo(catalogList[0]), createdBy: seerrUsers[1], comments: [{ id: 1, message: "Audio drifts out of sync after the first hour.", user: seerrUsers[1] }] },
    { id: 32, issueType: 2, status: 1, problemSeason: 1, problemEpisode: 3, createdAt: new Date(Date.now() - 3 * 86400_000).toISOString(), media: mediaInfo(catalogList.find((entry) => entry.mediaType === "tv")), createdBy: seerrUsers[2], comments: [{ id: 2, message: "Subtitles are missing on this episode.", user: seerrUsers[2] }] },
    { id: 33, issueType: 3, status: 2, problemSeason: 0, problemEpisode: 0, createdAt: new Date(Date.now() - 9 * 86400_000).toISOString(), media: mediaInfo(catalogList[3]), createdBy: seerrUsers[3], comments: [] },
  ];

  function seerr(method, path, query) {
    const lower = path.toLowerCase();
    if (method !== "GET") return { status: 403, body: { message: "The demo Seerr is read-only" } };
    if (lower === "/status" || lower === "/settings/about" || lower === "/system/status") return { body: { version: "2.7.0", commitTag: "demo", updateAvailable: false } };
    if (lower === "/settings/public" || lower === "/settings/main") return { body: { applicationTitle: "Demo Seerr", movie4kEnabled: false, series4kEnabled: false } };
    if (lower === "/settings/discover") {
      return { body: [1, 2, 4, 5, 9, 7, 11].map((id, order) => ({ id, type: id, order, enabled: true, isBuiltIn: true, title: null, data: null })) };
    }
    if (lower === "/request") {
      const take = Number(query.get("take") || 20);
      const skip = Number(query.get("skip") || 0);
      const list = [...requests].sort((a, b) => b.createdAt.localeCompare(a.createdAt)).map(seerrRequest);
      return { body: { pageInfo: { pages: Math.ceil(list.length / take), pageSize: take, results: list.length, page: Math.floor(skip / take) + 1 }, results: list.slice(skip, skip + take) } };
    }
    if (lower === "/request/count") {
      const count = (status) => requests.filter((request) => request.status === status).length;
      return { body: { total: requests.length, movie: requests.filter((r) => r.type === "movie").length, tv: requests.filter((r) => r.type === "tv").length, pending: count(1), approved: count(2), declined: count(3), processing: count(2), available: count(5) } };
    }
    let match = /^\/request\/(\d+)$/.exec(lower);
    if (match) {
      const request = requests.find((entry) => entry.id === Number(match[1]));
      return request ? { body: seerrRequest(request) } : { status: 404, body: { message: "Request not found" } };
    }
    match = /^\/(movie|tv)\/(\d+)$/.exec(lower);
    if (match) {
      const entry = catalog.get(`${match[1]}:${match[2]}`);
      return entry ? { body: detail(entry) } : { status: 404, body: { message: "Not found" } };
    }
    match = /^\/(movie|tv)\/(\d+)\/(recommendations|similar)$/.exec(lower);
    if (match) {
      const others = catalogList.filter((entry) => entry.mediaType === match[1] && entry.tmdbId !== Number(match[2]));
      return { body: pageOf(others.slice(0, 12).map(summary), query) };
    }
    match = /^\/(movie|tv)\/(\d+)\/ratings(combined)?$/.exec(lower);
    if (match) {
      const entry = catalog.get(`${match[1]}:${match[2]}`);
      const score = Math.round((entry?.rating || 7) * 10);
      return { body: { rt: { criticsScore: score, audienceScore: score - 4, url: null }, imdb: { criticsScore: (entry?.rating || 7).toFixed(1), url: null } } };
    }
    if (lower === "/search") {
      const term = String(query.get("query") || "").toLowerCase();
      const found = catalogList.filter((entry) => entry.title.toLowerCase().includes(term));
      return { body: pageOf(found.map(summary), query) };
    }
    if (lower.startsWith("/discover/")) {
      let list = catalogList;
      if (lower.includes("/movies")) list = list.filter((entry) => entry.mediaType === "movie");
      if (lower.includes("/tv")) list = list.filter((entry) => entry.mediaType === "tv");
      if (lower.includes("upcoming")) list = list.filter((entry) => entry.year >= 2024);
      return { body: pageOf(list.map(summary), query) };
    }
    match = /^\/person\/(\d+)$/.exec(lower);
    if (match) {
      const person = people.find((entry) => entry.id === Number(match[1]));
      if (!person) return { status: 404, body: { message: "Not found" } };
      return { body: { id: person.id, name: person.name, biography: `${person.name} is an invented person from the JellyGlance demo.`, birthday: `${1960 + person.index * 2}-04-12`, deathday: null, placeOfBirth: "Demo City", knownForDepartment: "Acting", profilePath: `/demo-person-${person.id}.png` } };
    }
    match = /^\/person\/(\d+)\/combined_credits$/.exec(lower);
    if (match) {
      const id = Number(match[1]);
      const roles = catalogList.filter((entry) => credits(entry).cast.some((member) => member.id === id));
      const jobs = catalogList.filter((entry) => credits(entry).crew.some((member) => member.id === id));
      return { body: { id, cast: roles.map((entry) => ({ ...summary(entry), character: "Lead" })), crew: jobs.map((entry) => ({ ...summary(entry), job: "Director" })) } };
    }
    if (lower === "/issue") return { body: { pageInfo: { pages: 1, pageSize: 20, results: issues.length, page: 1 }, results: issues } };
    match = /^\/issue\/(\d+)$/.exec(lower);
    if (match) {
      const issue = issues.find((entry) => entry.id === Number(match[1]));
      return issue ? { body: issue } : { status: 404, body: { message: "Not found" } };
    }
    if (lower === "/user") return { body: { pageInfo: { pages: 1, pageSize: 50, results: seerrUsers.length, page: 1 }, results: seerrUsers } };
    if (lower === "/user/me" || lower === "/auth/me") return { body: seerrUsers[0] };
    match = /^\/user\/(\d+)\/quota$/.exec(lower);
    if (match) return { body: { movie: { days: 7, limit: 10, used: 2, remaining: 8, restricted: false }, tv: { days: 7, limit: 5, used: 1, remaining: 4, restricted: false } } };
    match = /^\/user\/(\d+)$/.exec(lower);
    if (match) return { body: seerrUsers.find((user) => user.id === Number(match[1])) || seerrUsers[0] };
    if (lower.startsWith("/service/")) return { body: [] };
    return { body: {} };
  }

  // ---- Wizarr and Tdarr (just enough for their summary screens) -----------------------------
  function wizarr(path) {
    const lower = path.toLowerCase();
    if (lower === "/api/status") return { body: { users: users.length, invites: 3, pending: 1, expired: 1 } };
    if (lower === "/api/invitations") {
      const invitations = ["WELCOME1", "FAMILY22", "FRIEND33"].map((code, index) => ({
        id: index + 1,
        code,
        url: `http://wizarr.demo.invalid/j/${code}`,
        status: ["pending", "used", "expired"][index],
        created: new Date(Date.now() - (index + 1) * 2 * 86400_000).toISOString(),
        expires: new Date(Date.now() + (5 - index * 4) * 86400_000).toISOString(),
        used_by: index === 1 ? { username: users[2].name } : null,
        unlimited: false,
      }));
      return { body: { invitations } };
    }
    if (lower === "/api/servers") return { body: { servers: [{ id: 1, name: "JellyGlance Demo", server_type: "jellyfin", url: "http://jellyfin.demo.invalid" }] } };
    if (lower === "/api/libraries") return { body: { libraries: libraries.map((library, index) => ({ id: index + 1, name: library.name, enabled: true })) } };
    return { body: {} };
  }

  function tdarr(method, path) {
    const lower = path.toLowerCase();
    if (lower === "/api/v2/status") return { body: { status: "good", isProduction: true, os: "linux", version: "2.30.01", uptime: 86400 } };
    if (lower === "/api/v2/get-nodes") {
      return { body: { "demo-node": { _id: "demo-node", nodeName: "Demo Node", nodePaused: false, workers: {}, workerLimits: { transcodecpu: 1, transcodegpu: 1, healthcheckcpu: 1, healthcheckgpu: 0 } } } };
    }
    if (method !== "GET") return { body: [] };
    return { body: {} };
  }

  // ---- HTTP ----------------------------------------------------------------------------------
  function authorised(req) {
    const header = String(req.headers.authorization || req.headers["x-emby-authorization"] || "");
    const token = /Token="([^"]*)"/i.exec(header)?.[1];
    return token === apiKey || req.headers["x-emby-token"] === apiKey || req.headers["x-api-key"] === apiKey;
  }

  return http.createServer((req, res) => {
    const url = new URL(req.url || "/", "http://demo.invalid");
    const path = url.pathname.replace(/\/{2,}/g, "/");
    // TMDB-style images for Seerr posters and people (JG_TMDB_IMAGE_BASE can point here too).
    const tmdbImage = /^\/tmdb\/[^/]+\/(.+)$/.exec(path);
    if (tmdbImage) {
      res.writeHead(200, { "content-type": "image/png", "cache-control": "public, max-age=86400" });
      return res.end(placeholderPng(tmdbImage[1], tmdbImage[1].includes("backdrop") ? "backdrop" : "poster"));
    }
    const service = /^\/(wizarr|tdarr)(\/.*)$/i.exec(path);
    if (service) {
      const result = service[1].toLowerCase() === "wizarr" ? wizarr(service[2]) : tdarr(req.method, service[2]);
      res.writeHead(200, { "content-type": "application/json" });
      return res.end(JSON.stringify(result.body));
    }
    const publicPath = path.toLowerCase() === "/system/info/public";
    const isImage = /\/images\//i.test(path);
    if (!publicPath && !isImage && !authorised(req)) {
      res.writeHead(401, { "content-type": "application/json" });
      return res.end(JSON.stringify({ message: "Unauthorized" }));
    }
    let result;
    try {
      result = path.toLowerCase().startsWith(SEERR_PREFIX) ? seerr(req.method, path.slice(SEERR_PREFIX.length) || "/", url.searchParams) : jellyfin(req.method, path, url.searchParams);
    } catch (error) {
      res.writeHead(500, { "content-type": "application/json" });
      return res.end(JSON.stringify({ message: error.message }));
    }
    if (result.image) {
      res.writeHead(200, { "content-type": "image/png", "cache-control": "public, max-age=86400" });
      return res.end(result.image);
    }
    if (result.status && result.body === undefined) {
      res.writeHead(result.status);
      return res.end();
    }
    res.writeHead(result.status || 200, { "content-type": "application/json" });
    res.end(JSON.stringify(result.body));
  });
}

module.exports = { SEERR_PREFIX, createFakeUpstream };
