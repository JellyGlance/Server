// Fixture data for the demo server (demo/run.js): a small, made-up media library, its users, a
// Seerr request queue and a few weeks of playback. Every title, person and number here is invented.
// The data is deterministic: the same build always produces the same ids, so screenshots and tests
// can rely on it. Dates are relative to "now" so the demo always looks recent.
const crypto = require("node:crypto");

const SERVER_ID = "d3m0d3m0d3m0d3m0d3m0d3m0d3m0d3m0";
const DAY_MS = 24 * 60 * 60 * 1000;
const TICKS_PER_MINUTE = 60 * 10_000_000;

function idFor(...parts) {
  return crypto.createHash("md5").update(parts.join("|")).digest("hex");
}

// Small seeded random numbers (mulberry32), so "random" spreads are the same every run.
function seededRandom(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const USERS = [
  { name: "Alex", admin: true },
  { name: "Sam" },
  { name: "Jordan" },
  { name: "Riley" },
  { name: "Casey" },
  { name: "Morgan" },
].map((user, index) => ({ ...user, id: idFor("user", user.name), index }));

const LIBRARIES = [
  { name: "Movies", collectionType: "movies" },
  { name: "Shows", collectionType: "tvshows" },
  { name: "Family Movies", collectionType: "movies" },
].map((library) => ({ ...library, id: idFor("library", library.name) }));

const MOVIE_TITLES = [
  ["The Lantern Keeper", 2021, ["Drama", "Mystery"]],
  ["Northbound Static", 2019, ["Thriller"]],
  ["A Quiet Orbit", 2023, ["Science Fiction", "Drama"]],
  ["Salt and Ember", 2018, ["Adventure"]],
  ["The Glass Orchard", 2022, ["Fantasy", "Drama"]],
  ["Midnight Ferry", 2020, ["Thriller", "Crime"]],
  ["Paper Satellites", 2024, ["Comedy", "Romance"]],
  ["Copper Mesa", 2017, ["Western"]],
  ["The Last Cartographer", 2023, ["Adventure", "Drama"]],
  ["Signal Drift", 2021, ["Science Fiction", "Thriller"]],
  ["Velvet Hours", 2019, ["Romance"]],
  ["Under the Tidewall", 2022, ["Action", "Adventure"]],
  ["The Feather Ledger", 2020, ["Drama"]],
  ["Neon Harvest", 2024, ["Action", "Science Fiction"]],
  ["Ashfall County", 2018, ["Crime", "Drama"]],
  ["Small Hours Diner", 2021, ["Comedy"]],
  ["Iron Meridian", 2023, ["Action"]],
  ["The Borrowed Summer", 2019, ["Comedy", "Drama"]],
  ["Echoes of Hollow Pine", 2022, ["Horror", "Mystery"]],
  ["Starling Road", 2020, ["Drama", "Music"]],
  ["Cold Front", 2024, ["Thriller"]],
  ["The Clockwright's Daughter", 2017, ["Fantasy"]],
  ["Driftwood Kings", 2023, ["Comedy", "Adventure"]],
  ["Blue Hour Protocol", 2021, ["Science Fiction"]],
  ["Harbour Lamps", 2018, ["Romance", "Drama"]],
  ["The Ninth Lantern", 2025, ["Mystery", "Thriller"]],
];

const FAMILY_TITLES = [
  ["Pip and the Paper Moon", 2022, ["Animation", "Family"]],
  ["The Great Pancake Race", 2020, ["Animation", "Comedy"]],
  ["Otter Island", 2023, ["Family", "Adventure"]],
  ["Robo-Gardener", 2021, ["Animation", "Science Fiction"]],
  ["The Snowglobe Kingdom", 2019, ["Animation", "Fantasy"]],
  ["Biscuit Saves the Day", 2024, ["Family", "Comedy"]],
];

const SERIES = [
  ["Harbour Street", 2019, ["Drama"], 3, 8],
  ["The Long Signal", 2021, ["Science Fiction", "Mystery"], 2, 10],
  ["Kitchen Table Club", 2022, ["Comedy"], 2, 8],
  ["Wildline", 2020, ["Documentary"], 1, 6],
  ["Night Shift Precinct", 2018, ["Crime", "Drama"], 3, 10],
  ["Moonlit Workshop", 2023, ["Animation", "Family"], 1, 8],
  ["Frontier Static", 2024, ["Western", "Drama"], 1, 6],
  ["The Puzzle House", 2022, ["Mystery"], 2, 6],
];

const PEOPLE = [
  "Maya Okafor", "Theo Lindqvist", "Priya Raman", "Jonah Achebe", "Elena Vasquez", "Kenji Morimoto",
  "Ruth Abernathy", "Leo Castellano", "Nadia Petrova", "Owen Fairweather", "Imani Brooks", "Felix Duarte",
].map((name, index) => ({ id: 800001 + index, name, index }));

const CLIENTS = [
  { client: "Jellyfin Web", device: "Firefox", version: "10.10.7" },
  { client: "Jellyfin Android TV", device: "Living Room TV", version: "0.17.4" },
  { client: "Swiftfin", device: "iPhone", version: "1.2.0" },
  { client: "Jellyfin Media Player", device: "Desktop PC", version: "1.11.1" },
  { client: "Infuse", device: "Apple TV", version: "8.0" },
  { client: "Findroid", device: "Pixel", version: "0.15.2" },
];

const OVERVIEW = "A made-up title from the JellyGlance demo library. Everything about it is invented for screenshots and tests.";

function isoDaysAgo(now, days) {
  return new Date(now - days * DAY_MS).toISOString();
}

function buildMovie(now, [name, year, genres], index, library, random) {
  const id = idFor("movie", library.name, name);
  const runtimeMinutes = 84 + Math.floor(random() * 70);
  const size = Math.round((2 + random() * 22) * 1024 ** 3);
  return {
    Id: id,
    Name: name,
    ServerId: SERVER_ID,
    Type: "Movie",
    IsFolder: false,
    ParentId: library.id,
    ProductionYear: year,
    PremiereDate: `${year}-0${1 + (index % 9)}-1${index % 9}T00:00:00.0000000Z`,
    DateCreated: isoDaysAgo(now, index * 4 + 1),
    CommunityRating: Math.round((5.5 + random() * 3.8) * 10) / 10,
    OfficialRating: ["PG", "PG-13", "12", "15", "R"][index % 5],
    RunTimeTicks: runtimeMinutes * TICKS_PER_MINUTE,
    Genres: genres,
    Overview: OVERVIEW,
    ImageTags: { Primary: idFor("tag", id) },
    BackdropImageTags: [idFor("backdrop", id)],
    ImageBlurHashes: {},
    ProviderIds: { Tmdb: String(900001 + index + (library.name === "Family Movies" ? 500 : 0)) },
    MediaSources: [mediaSource(id, name, size, runtimeMinutes, index)],
  };
}

function mediaSource(id, name, size, runtimeMinutes, index) {
  const fourK = index % 4 === 0;
  return {
    Id: id,
    Path: `/media/demo/${name.replace(/[^A-Za-z0-9]+/g, ".")}.mkv`,
    Name: name,
    Container: "mkv",
    Size: size,
    Bitrate: Math.round((size * 8) / (runtimeMinutes * 60)),
    RunTimeTicks: runtimeMinutes * TICKS_PER_MINUTE,
    MediaStreams: [
      { Type: "Video", Codec: fourK ? "hevc" : "h264", Width: fourK ? 3840 : 1920, Height: fourK ? 2160 : 1080, Index: 0, IsDefault: true },
      { Type: "Audio", Codec: index % 3 === 0 ? "eac3" : "aac", Channels: index % 3 === 0 ? 6 : 2, Language: "eng", Index: 1, IsDefault: true },
      { Type: "Subtitle", Codec: "subrip", Language: "eng", Index: 2, IsDefault: false },
    ],
  };
}

function buildSeries(now, [name, year, genres, seasonCount, episodeCount], index, library, random) {
  const seriesId = idFor("series", name);
  const series = {
    Id: seriesId,
    Name: name,
    ServerId: SERVER_ID,
    Type: "Series",
    IsFolder: true,
    ParentId: library.id,
    ProductionYear: year,
    PremiereDate: `${year}-03-0${1 + (index % 8)}T00:00:00.0000000Z`,
    DateCreated: isoDaysAgo(now, index * 6 + 2),
    CommunityRating: Math.round((6.5 + random() * 3) * 10) / 10,
    Status: index % 3 === 0 ? "Ended" : "Continuing",
    Genres: genres,
    Overview: OVERVIEW,
    ImageTags: { Primary: idFor("tag", seriesId) },
    BackdropImageTags: [idFor("backdrop", seriesId)],
    ImageBlurHashes: {},
    ProviderIds: { Tmdb: String(910001 + index) },
  };
  const seasons = [];
  const episodes = [];
  for (let s = 1; s <= seasonCount; s += 1) {
    const seasonId = idFor("season", name, s);
    seasons.push({
      Id: seasonId,
      Name: `Season ${s}`,
      ServerId: SERVER_ID,
      Type: "Season",
      IsFolder: true,
      ParentId: seriesId,
      SeriesId: seriesId,
      SeriesName: name,
      IndexNumber: s,
      ProductionYear: year + s - 1,
      DateCreated: series.DateCreated,
      ImageTags: { Primary: idFor("tag", seasonId) },
      ImageBlurHashes: {},
    });
    for (let e = 1; e <= episodeCount; e += 1) {
      const episodeId = idFor("episode", name, s, e);
      const minutes = 24 + Math.floor(random() * 36);
      const size = Math.round((0.4 + random() * 3) * 1024 ** 3);
      episodes.push({
        Id: episodeId,
        Name: `Episode ${e}`,
        ServerId: SERVER_ID,
        Type: "Episode",
        IsFolder: false,
        ParentId: seasonId,
        SeriesId: seriesId,
        SeriesName: name,
        SeasonId: seasonId,
        SeasonName: `Season ${s}`,
        IndexNumber: e,
        ParentIndexNumber: s,
        ProductionYear: year + s - 1,
        PremiereDate: `${year + s - 1}-0${1 + (e % 9)}-0${1 + (e % 8)}T00:00:00.0000000Z`,
        DateCreated: isoDaysAgo(now, Math.max(0, index * 6 + 2 - s - e / 10)),
        CommunityRating: Math.round((6 + random() * 3.5) * 10) / 10,
        RunTimeTicks: minutes * TICKS_PER_MINUTE,
        Overview: OVERVIEW,
        ImageTags: { Primary: idFor("tag", episodeId) },
        ParentBackdropItemId: seriesId,
        ParentBackdropImageTags: series.BackdropImageTags,
        ImageBlurHashes: {},
        MediaSources: [mediaSource(episodeId, `${name} S${s}E${e}`, size, minutes, e)],
      });
    }
  }
  return { series, seasons, episodes };
}

// Seerr requests: status 1 pending, 2 approved, 3 declined, 4 failed, 5 completed.
function buildRequests(now, movies, series) {
  const wanted = [
    ["movie", "Lighthouse at Dusk", 1],
    ["movie", "The Ninth Lantern", 2],
    ["tv", "Signal and Noise", 1],
    ["movie", "Rust Belt Requiem", 3],
    ["tv", "Frontier Static", 5],
    ["movie", "Paper Satellites", 5],
    ["movie", "Saturn Motel", 1],
    ["tv", "The Puzzle House", 2],
    ["movie", "Crimson Tideline", 4],
    ["movie", "Otter Island", 5],
    ["tv", "Garden of Small Things", 1],
    ["movie", "The Feather Ledger", 5],
  ];
  const byName = new Map([...movies, ...series].map((item) => [item.Name, item]));
  return wanted.map(([mediaType, title, status], index) => {
    const local = byName.get(title);
    const tmdbId = Number(local?.ProviderIds?.Tmdb || 920001 + index);
    const user = USERS[index % USERS.length];
    return {
      id: 501 + index,
      status,
      type: mediaType,
      createdAt: isoDaysAgo(now, index * 2 + 0.5),
      updatedAt: isoDaysAgo(now, index * 2),
      title,
      year: local?.ProductionYear || 2025,
      media: { id: 7001 + index, tmdbId, mediaType, status: status === 5 ? 5 : status === 2 ? 3 : 2 },
      requestedBy: { id: user.index + 1, displayName: user.name, jellyfinUserId: user.id, avatar: null },
      seasons: mediaType === "tv" ? [{ id: 1, seasonNumber: 1, status }] : [],
    };
  });
}

function buildPlayback(now, movies, episodes, random) {
  const rows = [];
  const items = [...movies.map((movie) => ({ movie })), ...episodes.map((episode) => ({ episode }))];
  for (let day = 0; day < 45; day += 1) {
    const plays = 4 + Math.floor(random() * 9);
    for (let n = 0; n < plays; n += 1) {
      const user = USERS[Math.floor(random() * USERS.length)];
      const pick = items[Math.floor(random() * items.length)];
      const client = CLIENTS[(user.index + n) % CLIENTS.length];
      const hour = [8, 12, 18, 19, 20, 21, 22, 23][Math.floor(random() * 8)];
      const when = new Date(now - day * DAY_MS);
      when.setUTCHours(hour, Math.floor(random() * 60), 0, 0);
      if (when.getTime() > now) when.setTime(now - 60 * 60 * 1000);
      const item = pick.movie || pick.episode;
      const fullSeconds = Math.round(item.RunTimeTicks / 10_000_000);
      const transcode = random() < 0.25;
      rows.push({
        Id: idFor("play", day, n, user.id, item.Id),
        IsPaused: false,
        UserId: user.id,
        UserName: user.name,
        Client: client.client,
        DeviceName: client.device,
        DeviceId: idFor("device", user.name, client.device),
        ApplicationVersion: client.version,
        NowPlayingItemId: pick.episode ? pick.episode.SeriesId : item.Id,
        NowPlayingItemName: item.Name,
        EpisodeId: pick.episode ? item.Id : null,
        SeasonId: pick.episode ? item.SeasonId : null,
        SeriesName: pick.episode ? item.SeriesName : null,
        PlaybackDuration: Math.round(fullSeconds * (0.35 + random() * 0.65)),
        PlayMethod: transcode ? "Transcode" : "DirectPlay",
        ActivityDateInserted: when.toISOString(),
        MediaStreams: item.MediaSources[0].MediaStreams,
        TranscodingInfo: transcode ? { VideoCodec: "h264", AudioCodec: "aac", Container: "ts", IsVideoDirect: false, IsAudioDirect: false, Bitrate: 8_000_000 } : null,
        PlayState: { IsPaused: false, PlayMethod: transcode ? "Transcode" : "DirectPlay" },
        OriginalContainer: "mkv",
        RemoteEndPoint: `192.168.1.${20 + user.index}`,
        ServerId: SERVER_ID,
      });
    }
  }
  return rows;
}

function buildFixtures(now = Date.now()) {
  const random = seededRandom(1450);
  const [moviesLibrary, showsLibrary, familyLibrary] = LIBRARIES;
  const movies = [
    ...MOVIE_TITLES.map((entry, index) => buildMovie(now, entry, index, moviesLibrary, random)),
    ...FAMILY_TITLES.map((entry, index) => buildMovie(now, entry, index + MOVIE_TITLES.length, familyLibrary, random)),
  ];
  const shows = SERIES.map((entry, index) => buildSeries(now, entry, index, showsLibrary, random));
  const series = shows.map((show) => show.series);
  const seasons = shows.flatMap((show) => show.seasons);
  const episodes = shows.flatMap((show) => show.episodes);
  return {
    serverId: SERVER_ID,
    users: USERS,
    libraries: LIBRARIES,
    movies,
    series,
    seasons,
    episodes,
    people: PEOPLE,
    requests: buildRequests(now, movies, series),
    playback: buildPlayback(now, movies, episodes, random),
  };
}

module.exports = { SERVER_ID, buildFixtures, idFor };
