const test = require("node:test");
const assert = require("node:assert/strict");

const letterboxd = require("../classes/letterboxd");

// Shaped like letterboxd.com/<member>/rss/: a review, a plain diary entry and a list (skipped).
const FEED = `<?xml version='1.0' encoding='utf-8'?>
<rss version="2.0" xmlns:letterboxd="https://letterboxd.com" xmlns:tmdb="https://themoviedb.org"><channel>
<item> <title>The Holy Boy, 2025 - ★★★½</title> <link>https://letterboxd.com/member/film/the-holy-boy/</link>
 <guid isPermaLink="false">letterboxd-review-1602430246</guid> <pubDate>Thu, 26 Nov 2026 06:29:46 +1300</pubDate>
 <letterboxd:watchedDate>2026-11-25</letterboxd:watchedDate> <letterboxd:rewatch>No</letterboxd:rewatch>
 <letterboxd:filmTitle>The Holy Boy</letterboxd:filmTitle> <letterboxd:filmYear>2025</letterboxd:filmYear>
 <letterboxd:memberRating>3.5</letterboxd:memberRating> <letterboxd:memberLike>Yes</letterboxd:memberLike> <tmdb:movieId>1092936</tmdb:movieId>
 <description><![CDATA[ <p><img src="https://a.ltrbxd.com/poster.jpg"/></p> <p>Uncanny &amp; disturbing.</p><p>Second paragraph.</p> ]]></description></item>
<item> <title>Heat, 1995</title> <guid isPermaLink="false">letterboxd-watch-99</guid> <pubDate>Mon, 23 Nov 2026 10:00:00 +0000</pubDate>
 <letterboxd:watchedDate>2026-11-22</letterboxd:watchedDate> <letterboxd:rewatch>Yes</letterboxd:rewatch>
 <letterboxd:filmTitle>Heat</letterboxd:filmTitle> <letterboxd:filmYear>1995</letterboxd:filmYear> <tmdb:movieId>949</tmdb:movieId>
 <description><![CDATA[ <p><img src="x.jpg"/></p> <p>Watched on Sunday November 22, 2026.</p> ]]></description></item>
<item> <title>Best of 2026</title> <guid isPermaLink="false">letterboxd-list-5</guid> <description>A list</description></item>
</channel></rss>`;

test("diary entries come out of the RSS feed with ratings, likes, rewatches and reviews", () => {
  const entries = letterboxd.parseFeed(FEED, "member");
  assert.equal(entries.length, 2, "the list is skipped");
  const [review, watch] = entries;
  assert.deepEqual(
    { title: review.title, year: review.year, tmdbId: review.tmdbId, rating: review.rating, liked: review.liked, rewatch: review.rewatch, watchedDate: review.watchedDate },
    { title: "The Holy Boy", year: 2025, tmdbId: 1092936, rating: 3.5, liked: true, rewatch: false, watchedDate: "2026-11-25" }
  );
  assert.equal(review.review, "Uncanny & disturbing.\n\nSecond paragraph.");
  assert.equal(watch.review, null, "a plain diary entry is not a review");
  assert.equal(watch.rating, null);
  assert.equal(watch.rewatch, true);
  assert.equal(watch.publishedAt, "2026-11-23T10:00:00.000Z");
});

test("the following page gives usernames once each", () => {
  const html = '<a href="/one_person/" class="name">One</a><a href="/two/" class="avatar"></a><a href="/Two/" class="name">Two</a><a href="/one_person/" class="name">again</a>';
  assert.deepEqual(letterboxd.parseFollowing(html), ["one_person", "two"]);
});

test("usernames are accepted as names, @names or profile links", () => {
  assert.equal(letterboxd.normaliseUsername("DaveH"), "daveh");
  assert.equal(letterboxd.normaliseUsername("@dave_h"), "dave_h");
  assert.equal(letterboxd.normaliseUsername("https://letterboxd.com/dave_h/films/"), "dave_h");
  assert.throws(() => letterboxd.normaliseUsername("not a name!"), { code: "BAD_USERNAME" });
});

test("films match the library by title and year, a year either side allowed", () => {
  const films = new Map([[`${letterboxd.titleKey("Amélie")}|2001`, { id: "a" }], [`${letterboxd.titleKey("Fast & Furious")}|2009`, { id: "f" }]]);
  assert.equal(letterboxd.findInLibrary(films, "Amelie", 2001)?.id, "a");
  assert.equal(letterboxd.findInLibrary(films, "Fast and Furious", 2010)?.id, "f");
  assert.equal(letterboxd.findInLibrary(films, "Amelie", 2005), null);
});

test("each person has one account key, and only identity is kept for background jobs", () => {
  assert.equal(letterboxd.personKey({ authMode: "quick-connect", id: "abc" }), "abc");
  assert.equal(letterboxd.personKey({ authMode: "oidc", jellyfinUser: { id: "jf1" } }), "jf1");
  assert.equal(letterboxd.personKey({ authMode: "local", id: 3 }), "local:3");
  const identity = letterboxd.identityOf({ authMode: "quick-connect", id: "abc", role: "Admin", permissions: { all: true }, jellyfinUser: { id: "abc", name: "Roffo", isAdministrator: true, extra: 1 } });
  assert.deepEqual(identity, { authMode: "quick-connect", id: "abc", username: undefined, jellyfinUser: { id: "abc", name: "Roffo", isAdministrator: true } });
});

test("friends' diary rows become one card per library film, most friends first, without films you logged", () => {
  const films = new Map([
    [`${letterboxd.titleKey("Heat")}|1995`, { id: "heat", name: "Heat", year: 1995 }],
    [`${letterboxd.titleKey("Arrival")}|2016`, { id: "arrival", name: "Arrival", year: 2016 }],
    [`${letterboxd.titleKey("Alien")}|1979`, { id: "alien", name: "Alien", year: 1979 }],
  ]);
  const row = (username, title, year, watched, rating = null, liked = false) => ({ username, title, year, watched_date: watched, rating_halves: rating == null ? null : rating * 2, liked });
  // Newest first, as the query returns them.
  const rows = [
    row("anna", "Arrival", 2016, "2026-12-10", 4.5, true),
    row("ben", "Heat", 1995, "2026-12-09", 4),
    row("anna", "Heat", 1995, "2026-12-08", 3.5),
    row("anna", "Heat", 1995, "2026-11-01", 2), // older watch by the same friend: ignored
    row("cara", "Not In Library", 2020, "2026-12-07", 5),
    row("cara", "Alien", 1979, "2026-12-06", 5),
  ];
  const result = letterboxd.groupFriendsWatching(rows, films, { seen: new Set(["alien"]) });
  assert.deepEqual(result.map((film) => film.itemId), ["heat", "arrival"], "most friends first; not-in-library and already-logged films left out");
  const [heat, arrival] = result;
  assert.deepEqual(heat.friends.map((friend) => [friend.username, friend.rating]), [["ben", 4], ["anna", 3.5]]);
  assert.equal(heat.averageRating, 4, "3.75 rounds to the nearest half star");
  assert.equal(heat.latest, "2026-12-09");
  assert.equal(arrival.friends[0].liked, true);
  assert.equal(letterboxd.groupFriendsWatching(rows, films, { limit: 1 }).length, 1);
});

test("review text has no tags left, even from nested markup, and keeps a <3", () => {
  const feed = FEED.replace(
    "<p>Uncanny &amp; disturbing.</p><p>Second paragraph.</p>",
    "<p><<b>script>alert(1)<</b>/script>Loved it &lt;3</p>"
  );
  const [review] = letterboxd.parseFeed(feed, "member");
  assert.doesNotMatch(review.review, /<[a-z!/?]/i, "nothing that could open a tag survives");
  assert.match(review.review, /Loved it <3/);
});
