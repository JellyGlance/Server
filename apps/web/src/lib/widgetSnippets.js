export const DEFAULT_WIDGET_HOST = "http://jellyglance:3000";
export const WIDGET_ICON = "https://jellyglance.com/project-logo.png";

const LOGO = WIDGET_ICON;

export const WIDGET_GROUPS = ["Overview", "Playback", "Library", "Queue", "Calendar", "Integrations", "Ops"];

function jsxClose(body) {
  return `${body}\n  </Stack>\n</Stack>`;
}

// Tone per widget title: the gradient behind the header when the widget has no backdrop.
const TONE_RGB = {
  violet: "121, 80, 242", blue: "34, 139, 230", teal: "18, 184, 134", green: "64, 192, 87", orange: "253, 126, 20",
  red: "250, 82, 82", indigo: "76, 110, 245", grape: "190, 75, 219", cyan: "21, 170, 191", pink: "230, 73, 128",
};
const FRAME_TONES = {
  JellyGlance: "violet", Catalog: "violet", Storage: "teal", Sessions: "grape", "Now playing": "green", Viewers: "orange",
  Users: "blue", Activity: "indigo", "Watch time": "green", "Most watched": "violet", Libraries: "teal", Repair: "orange",
  "Recently added": "blue", "Item glance": "grape", Downloads: "blue", Stalled: "red", Queue: "indigo", "Download queue": "cyan",
  Calendar: "blue", Today: "orange", Requests: "grape", Issues: "red", Invites: "orange", autobrr: "orange", Tdarr: "green",
  Maintainerr: "red", Integrations: "indigo", Devices: "blue", "Server health": "green", "Needs attention": "red",
  Jellyfin: "violet", Backup: "teal", Webhooks: "orange", Tasks: "indigo", "Jellyfin tasks": "blue", Newsletter: "teal",
};

function heroHeader(title, subtitle, badge) {
  return `<Box p={8} style={{ borderRadius: "${scaled(8)}", background: "linear-gradient(90deg, rgba(12, 12, 18, 0.9) 0%, rgba(12, 12, 18, 0.6) 60%, rgba(12, 12, 18, 0.15) 100%)" }}>
      <Group justify="space-between" wrap="wrap" gap={6} style={{ rowGap: "${scaled(4)}" }}>
        <Group gap={8} wrap="nowrap" miw={0} style={{ flex: "1 1 0", minWidth: "${scaled(96)}" }}>
          <Avatar src="${LOGO}" size={24} radius="xl" />
          <Stack gap={0} miw={0}>
            <Text fw={800} size="sm" lh={1.2} c="white" truncate>${title}</Text>
            ${subtitle ? `<Text size="xs" lh={1.25} c="rgba(255, 255, 255, 0.72)" truncate>${subtitle}</Text>` : ""}
          </Stack>
        </Group>
        ${badge ? `<Box style={{ flexShrink: 0 }}>${badge}</Box>` : ""}
      </Group>
    </Box>`;
}

// Every widget: a hero header — the payload's banner (a backdrop) under a dark gradient when it
// has one, else a gradient in the widget's tone — then a body that scrolls inside the tile, so
// Small, Wide and Tall tiles all keep the header and the most important lines visible.
function jsxFrame(title, subtitle, badge, body) {
  const rgb = TONE_RGB[FRAME_TONES[title]] || TONE_RGB.violet;
  const header = heroHeader(title, subtitle, badge);
  return jsxClose(`<Stack gap={8} p={8} h="100%">
  {data.banner ? <BackgroundImage src={data.banner} radius="md" style={{ flexShrink: 0, backgroundPosition: "center 30%" }}>
    ${header}
  </BackgroundImage> : <Box style={{ flexShrink: 0, borderRadius: "${scaled(8)}", background: "linear-gradient(135deg, rgba(${rgb}, 0.55), rgba(${rgb}, 0.12))" }}>
    ${header}
  </Box>}
  <Stack gap={8} flex={1} mih={0} style={{ overflowY: "auto" }}>
  ${body}`);
}

function jsxBadge(colorExpr, labelExpr) {
  return `<Badge size="sm" variant="light" color={${colorExpr}}>${labelExpr}</Badge>`;
}

// Homarr scales a board's text and Mantine spacing with --mantine-scale (often well above 1),
// but raw px in style={{}} stay unscaled, so boxes ended up half the width of their text.
// Sizes in inline styles go through this so they grow with the text.
function scaled(px) {
  return `calc(${px / 16}rem * var(--mantine-scale, 1))`;
}

const STAT_BOX = `{ minWidth: 0, padding: "${scaled(4)} ${scaled(8)}", borderRadius: "${scaled(8)}", background: "rgba(128, 128, 128, 0.08)", border: "1px solid rgba(128, 128, 128, 0.16)" }`;

// Headline numbers: large, with a coloured accent strip; the grid stretches its boxes across
// the tile (auto-fit) and re-flows to fewer columns on narrow tiles.
function jsxStats(cells) {
  const cols = cells
    .map(
      (cell) =>
        `<Box style={${ACCENT_BOX(cell.color === "gray" || cell.color === "dimmed" ? "gray" : cell.color)}}><Text size="xs" c="dimmed" lh={1.2} truncate>${cell.label}</Text><Text fw={800} size="lg" lh={1.15} truncate>{data.${cell.field}}</Text></Box>`
    )
    .join("\n    ");
  return `<Box style={{ flexShrink: 0, display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(${scaled(80)}, 1fr))", gap: "${scaled(6)}" }}>\n    ${cols}\n  </Box>`;
}

function remapClear(field = "digestOk", label = "Digest", extra = "digest") {
  return {
    field,
    label,
    format: "text",
    remap: [
      { value: true, to: "Clear" },
      { any: true, to: "Check Glance" },
    ],
    additionalField: extra ? { field: extra, format: "number", color: "adaptive" } : undefined,
  };
}

function mapNum(field, label, extra, color = "theme") {
  return {
    field,
    label,
    format: "number",
    additionalField: extra ? { field: extra, format: "number", color } : undefined,
  };
}

function mapText(field, label, extra, extraFormat = "number", color = "theme") {
  return {
    field,
    label,
    format: "text",
    additionalField: extra ? { field: extra, format: extraFormat, color } : undefined,
  };
}

// ---- Homarr layouts ------------------------------------------------------------------
// Rich building blocks for the Homarr templates. Everything reads `data.*` and `row.*`;
// homarrTemplate() turns `data.x` into the null-safe `data.glance?.x`, so a widget renders
// (empty) while its request is loading, unauthenticated or failing.

const MUTED_BORDER = "1px solid rgba(128, 128, 128, 0.14)";

function dot(okExpr, okColor = "teal", badColor = "red") {
  return `<Box style={{ width: "${scaled(8)}", height: "${scaled(8)}", borderRadius: 999, flexShrink: 0, background: ${okExpr} ? "var(--mantine-color-${okColor}-6)" : "var(--mantine-color-${badColor}-6)" }} />`;
}

function empty(listExpr, text) {
  return `{${listExpr}?.length ? null : <Text size="xs" c="dimmed" ta="center" py={6}>${text}</Text>}`;
}

// Poster that opens the title in JellyGlance (new tab) when the row has a link. An empty href
// is an unsafe URL to Homarr, so unlinked rows render the bare image.
function linkedPoster(image) {
  return `{row.link ? <Anchor href={row.link} target="_blank" rel="noreferrer" underline="never" title="Open in JellyGlance" style={{ flexShrink: 0, display: "block" }}>${image}</Anchor> : ${image}}`;
}

// Poster, two lines of text and an optional right-hand element per row.
function posterRows({ list = "data.items", title, sub, side = "", emptyText = "Nothing right now" }) {
  return `<Stack gap={6}>
    {${list}.map((row) =>
      <Group wrap="nowrap" gap={8} align="center">
        ${linkedPoster(`<Image src={row.poster || "${LOGO}"} fallbackSrc="${LOGO}" w={32} h={48} radius="sm" fit="cover" style={{ flexShrink: 0 }} />`)}
        <Stack gap={1} miw={0} style={{ flex: 1 }}>
          <Text size="sm" fw={600} lh={1.25} truncate>${title}</Text>
          <Text size="xs" c="dimmed" lh={1.25} truncate>${sub}</Text>
        </Stack>
        ${side}
      </Group>
    )}
    ${empty(list, emptyText)}
  </Stack>`;
}

// A horizontal shelf of posters with a caption, like a streaming app row.
function posterStrip({ list = "data.items", caption, sub, emptyText = "Nothing right now" }) {
  return `<Group wrap="nowrap" gap={8} align="flex-start" style={{ overflowX: "auto", paddingBottom: "${scaled(4)}" }}>
    {${list}.map((row) =>
      <Stack gap={2} w={84} style={{ flexShrink: 0 }}>
        ${linkedPoster(`<Image src={row.poster || "${LOGO}"} fallbackSrc="${LOGO}" w={84} h={126} radius="md" fit="cover" />`)}
        <Text size="xs" fw={600} lh={1.2} truncate>${caption}</Text>
        <Text size="xs" c="dimmed" lh={1.2} truncate>${sub}</Text>
      </Stack>
    )}
  </Group>
  ${empty(list, emptyText)}`;
}

// Name, meta and a progress bar per row.
function progressRows({ list = "data.items", title, meta, value = "row.progress", colorExpr = '"blue"', side = "", emptyText = "Nothing right now" }) {
  return `<Stack gap={8}>
    {${list}.map((row) =>
      <Stack gap={3}>
        <Group justify="space-between" wrap="nowrap" gap={8}>
          <Text size="sm" lh={1.25} truncate style={{ flex: 1, minWidth: 0 }}>${title}</Text>
          <Text size="xs" c="dimmed" lh={1.25} style={{ flexShrink: 0 }}>${meta}</Text>
          ${side}
        </Group>
        <Progress value={${value}} color={${colorExpr}} size="sm" radius="xl" />
      </Stack>
    )}
    ${empty(list, emptyText)}
  </Stack>`;
}

// A coloured status dot, a name and a right-hand note per row.
function statusRows({ list = "data.items", okExpr, title, meta, side = "", okColor = "teal", badColor = "red", emptyText = "All clear" }) {
  return `<Stack gap={0}>
    {${list}.map((row) =>
      <Group wrap="nowrap" gap={8} py={5} style={{ borderBottom: "${MUTED_BORDER}" }}>
        ${dot(okExpr, okColor, badColor)}
        <Text size="sm" lh={1.3} truncate style={{ flex: 1, minWidth: 0 }}>${title}</Text>
        <Text size="xs" c="dimmed" lh={1.3} truncate style={{ flexShrink: 0, maxWidth: "45%" }}>${meta}</Text>
        ${side}
      </Group>
    )}
    ${empty(list, emptyText)}
  </Stack>`;
}

// Plain one-line rows (title left, meta right).
function textRows({ list = "data.items", title, meta, emptyText = "Nothing right now" }) {
  return `<Stack gap={0}>
    {${list}.map((row) =>
      <Group justify="space-between" wrap="nowrap" gap={8} py={5} style={{ borderBottom: "${MUTED_BORDER}" }}>
        <Text size="sm" lh={1.3} truncate style={{ flex: 1, minWidth: 0 }}>${title}</Text>
        <Text size="xs" c="dimmed" lh={1.3} truncate style={{ flexShrink: 0, maxWidth: "45%" }}>${meta}</Text>
      </Group>
    )}
    ${empty(list, emptyText)}
  </Stack>`;
}

function actionButton(requestId, params, label, color = "gray") {
  return `<ActionButton requestId="${requestId}" params={{ ${params} }} size="compact-xs" variant="light" color="${color}">${label}</ActionButton>`;
}

// Homarr rejects an empty or null src as an unsafe URL, so the picture and the initials
// fallback are two separate elements.
function avatar(nameExpr, size) {
  return `{row.avatar ? <Avatar src={row.avatar} size={${size}} radius="xl" /> : <Avatar name={${nameExpr}} color="initials" size={${size}} radius="xl" />}`;
}

function viewerAvatar(size = 16) {
  return avatar("row.viewer", size);
}

// Pause/Resume for a download row, whichever applies.
const DL_ACTION = `{row.paused ? ${actionButton("resume", "id: row.id", "Resume", "teal")} : ${actionButton("pause", "id: row.id", "Pause", "gray")}}`;

function stack(...parts) {
  return parts.filter(Boolean).join("\n  ");
}

// Catalog: a cinematic banner (the newest title's backdrop under a dark gradient), accented
// headline counts, a Movies/TV runtime split, the other media types, and a poster shelf.
function ACCENT_BOX(color) {
  return `{ minWidth: 0, padding: "${scaled(5)} ${scaled(8)}", borderRadius: "${scaled(8)}", background: "rgba(128, 128, 128, 0.07)", borderLeft: "${scaled(3)} solid var(--mantine-color-${color}-6)" }`;
}

const CATALOG_JSX = jsxFrame(
  "Catalog",
  "{data.libraries} libraries · ≈ {data.runtimeLabel} of video",
  `<Badge size="sm" variant="filled" color={data.addedMonth ? "green" : "gray"}>{data.addedMonth ? "+" + String(data.addedMonth) + " this month" : "Quiet month"}</Badge>`,
  `<Box style={{ flexShrink: 0, display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(${scaled(84)}, 1fr))", gap: "${scaled(6)}" }}>
    <Box style={${ACCENT_BOX("violet")}}><Text size="xs" c="dimmed" lh={1.2}>Movies</Text><Text fw={800} size="xl" lh={1.15} truncate>{data.moviesLabel}</Text></Box>
    <Box style={${ACCENT_BOX("blue")}}><Text size="xs" c="dimmed" lh={1.2}>Shows</Text><Text fw={800} size="xl" lh={1.15} truncate>{data.showsLabel}</Text></Box>
    <Box style={${ACCENT_BOX("teal")}}><Text size="xs" c="dimmed" lh={1.2}>Episodes</Text><Text fw={800} size="xl" lh={1.15} truncate>{data.episodesLabel}</Text></Box>
  </Box>
  <Stack gap={4} style={{ flexShrink: 0 }}>
    <Progress.Root size="md" radius="xl">
      <Progress.Section value={data.moviePercent} color="violet" />
      <Progress.Section value={data.tvPercent} color="teal" />
    </Progress.Root>
    <Group gap={10} wrap="wrap" style={{ rowGap: "${scaled(2)}" }}>
      <Group gap={4} wrap="nowrap">${dot("true", "violet")}<Text size="xs" c="dimmed">Movies {data.movieHoursLabel} h · {data.moviePercent}%</Text></Group>
      <Group gap={4} wrap="nowrap">${dot("true", "teal")}<Text size="xs" c="dimmed">TV {data.tvHoursLabel} h · {data.tvPercent}%</Text></Group>
    </Group>
  </Stack>
  <Group gap={6} wrap="wrap" style={{ flexShrink: 0 }}>
    <Badge size="sm" variant="light" color={data.episodesWeek || data.moviesWeek ? "green" : "gray"}>This week +{data.episodesWeek} eps · +{data.moviesWeek} films</Badge>
    {data.others.map((row) => <Badge size="sm" variant="light" color="gray">{row.valueLabel} {row.label}</Badge>)}
  </Group>
  <Stack gap={4}>
    <Text size="xs" fw={700} c="dimmed" tt="uppercase">Newest</Text>
    <Group wrap="nowrap" gap={6} style={{ overflowX: "auto", paddingBottom: "${scaled(2)}" }}>
      {data.newest.map((row) =>
        ${linkedPoster(`<Image src={row.poster || "${LOGO}"} fallbackSrc="${LOGO}" w={52} h={78} radius="sm" fit="cover" title={row.title} />`).replace(/^\{|\}$/g, "")}
      )}
    </Group>
  </Stack>`
);

const STATUS_COLOR = '(row.statusLabel === "Available" ? "teal" : row.statusLabel === "Pending" ? "orange" : row.statusLabel === "Declined" || row.statusLabel === "Failed" ? "red" : "blue")';

const LAYOUTS = {
  overview: jsxFrame(
    "JellyGlance",
    "{data.storage} · {data.sessionsToday} plays today · {data.users} users",
    jsxBadge('data.digestOk ? "teal" : "red"', '{data.digestOk ? "All clear" : String(data.digest) + " alerts"}'),
    jsxStats([
      { label: "Playing", field: "sessionsRecent", color: "green" },
      { label: "Downloads", field: "downloads", color: "blue" },
      { label: "Alerts", field: "digest", color: "red" },
      { label: "Stalled", field: "stalled", color: "orange" },
      { label: "Invites", field: "invites", color: "grape" },
      { label: "Upcoming", field: "calendarUpcoming", color: "indigo" },
    ])
  ),
  catalog: CATALOG_JSX,
  storage: jsxFrame(
    "Storage",
    "{data.upcomingEstimate} incoming",
    "",
    jsxStats([
      { label: "Used", field: "totalLabel", color: "teal" },
      { label: "Upcoming", field: "upcomingCount", color: "orange" },
      { label: "Estimate", field: "upcomingEstimate", color: "blue" },
    ]) + "\n  " + progressRows({ list: "data.libraries", title: "{row.name}", meta: "{row.size} · {row.percent}%", value: "row.percent", colorExpr: '"teal"', emptyText: "No libraries yet" })
  ),
  sessions: jsxFrame(
    "Sessions",
    "{data.users} users",
    "",
    jsxStats([
      { label: "Last 15m", field: "recent", color: "green" },
      { label: "Today", field: "today", color: "blue" },
      { label: "24h", field: "last24h", color: "teal" },
      { label: "Viewers", field: "viewersToday", color: "orange" },
    ])
  ),
  nowplaying: jsxFrame(
    "Now playing",
    '{data.transcoding} transcoding{data.bandwidthLabel ? " · " + data.bandwidthLabel : ""}{data.remote ? " · " + String(data.remote) + " remote" : ""}',
    jsxBadge('data.playing ? (data.paused === data.playing ? "yellow" : "green") : "gray"', '{data.playing ? String(data.playing) + " live" : "Idle"}'),
    `<Stack gap={12}>
    {data.items.map((row) =>
      <Group wrap="nowrap" gap={10} align="flex-start">
        ${linkedPoster(`<Image src={row.poster || "${LOGO}"} fallbackSrc="${LOGO}" w={48} h={72} radius="sm" fit="cover" style={{ flexShrink: 0 }} />`)}
        <Stack gap={3} miw={0} style={{ flex: 1 }}>
          <Group gap={6} wrap="nowrap">
            <Text size="sm" fw={700} lh={1.25} truncate style={{ flex: 1, minWidth: 0 }}>{row.name || row.title}</Text>
            {row.quality ? <Badge size="xs" variant="filled" color="dark" style={{ flexShrink: 0 }}>{row.hdr ? row.quality + " " + row.hdr : row.quality}</Badge> : null}
          </Group>
          {row.subtitle ? <Text size="xs" c="dimmed" lh={1.2} truncate>{row.subtitle}</Text> : null}
          <Group gap={6} wrap="nowrap">
            ${viewerAvatar()}
            <Text size="xs" lh={1.2} truncate style={{ flex: 1, minWidth: 0 }}>{row.viewer}{row.device ? " · " + row.device : ""}</Text>
            {row.location ? <Badge size="xs" variant="outline" color={row.location === "Remote" ? "grape" : "gray"} style={{ flexShrink: 0 }}>{row.location}</Badge> : null}
          </Group>
          <Group gap={4} wrap="wrap">
            <Badge size="xs" variant="light" color={row.transcoding ? "orange" : "teal"}>{row.streamLabel || row.method}</Badge>
            {row.audioLabel ? <Badge size="xs" variant="outline" color="gray">{row.audioLabel}</Badge> : null}
            {row.subtitleLabel ? <Badge size="xs" variant="outline" color="gray">{"CC " + row.subtitleLabel}</Badge> : null}
            {row.bitrateLabel ? <Badge size="xs" variant="outline" color="gray">{row.bitrateLabel}</Badge> : null}
          </Group>
          {row.reason ? <Text size="xs" c="orange" lh={1.2} truncate>{row.reason}</Text> : null}
          <Progress value={row.progress} color={row.paused ? "yellow" : row.transcoding ? "orange" : "green"} size="sm" radius="xl" />
          <Group gap={6} wrap="nowrap">
            <Text size="xs" c="dimmed" lh={1.2} truncate style={{ flex: 1, minWidth: 0 }}>{row.paused ? "Paused · " : ""}{row.positionLabel || String(row.progress) + "%"}{row.remaining ? " · " + row.remaining : ""}</Text>
            {row.paused ? ${actionButton("resume", "sessionId: row.sessionId", "Resume", "teal")} : ${actionButton("pause", "sessionId: row.sessionId", "Pause", "yellow")}}
            ${actionButton("stop", "sessionId: row.sessionId", "Stop", "red")}
          </Group>
        </Stack>
      </Group>
    )}
    ${empty("data.items", "Nobody is watching")}
  </Stack>`
  ),
  viewers: jsxFrame(
    "Viewers",
    "{data.today} plays today",
    "",
    `<Group wrap="nowrap" gap={12} align="center">
    <RingProgress size={84} thickness={8} roundCaps sections={[{ value: data.users ? (data.viewersToday / data.users) * 100 : 0, color: "orange" }]} label={<Text ta="center" fw={800} size="lg">{data.viewersToday}</Text>} />
    <Stack gap={2} miw={0}>
      <Text size="sm" fw={600}>watched today</Text>
      <Text size="xs" c="dimmed">of {data.users} users · {data.today} plays</Text>
    </Stack>
  </Group>`
  ),
  users: jsxFrame(
    "Users",
    "{data.activeToday} active today · {data.admins} admins",
    jsxBadge('"violet"', "{data.users}"),
    jsxStats([
      { label: "Users", field: "users", color: "blue" },
      { label: "Active today", field: "activeToday", color: "green" },
      { label: "Admins", field: "admins", color: "violet" },
    ]) + `
  <Stack gap={0}>
    {data.items.map((row) =>
      <Group wrap="nowrap" gap={8} py={4} style={{ borderBottom: "${MUTED_BORDER}" }}>
        ${avatar("row.name", 24)}
        <Text size="sm" lh={1.3} truncate style={{ flex: 1, minWidth: 0 }}>{row.name}</Text>
        {row.admin ? <Badge size="xs" variant="light" color="violet">Admin</Badge> : null}
        <Text size="xs" c="dimmed" lh={1.3} style={{ flexShrink: 0 }}>{row.lastAtLabel || "Never"}</Text>
      </Group>
    )}
    ${empty("data.items", "No users synced yet")}
  </Stack>`
  ),
  activity: jsxFrame(
    "Activity",
    "{data.count} recent plays",
    "",
    posterRows({
      title: "{row.series ? row.series + \" · \" + row.title : row.title}",
      sub: "{row.viewer} · {row.device || row.client}",
      side: `<Stack gap={2} align="flex-end" style={{ flexShrink: 0 }}>${viewerAvatar(20)}<Text size="xs" c="dimmed">{row.playedAtLabel}</Text></Stack>`,
      emptyText: "No playback yet",
    })
  ),
  watch: jsxFrame(
    "Watch time",
    "hours played",
    "",
    jsxStats([
      { label: "Today", field: "hoursToday", color: "green" },
      { label: "This week", field: "hoursWeek", color: "teal" },
      { label: "All time", field: "hoursAll", color: "violet" },
    ])
  ),
  statistics: jsxFrame(
    "Most watched",
    "this week · top user {data.topUser}",
    "",
    posterStrip({ caption: "{row.title}", sub: '{row.viewers} {row.viewers === 1 ? "viewer" : "viewers"}', emptyText: "Nothing watched this week" }) +
      `
  <Text size="xs" fw={700} c="dimmed" tt="uppercase">Top viewers</Text>
  <Stack gap={0}>
    {data.people.map((row) =>
      <Group wrap="nowrap" gap={8} py={4} style={{ borderBottom: "${MUTED_BORDER}" }}>
        <Avatar name={row.name} color="initials" size={20} radius="xl" />
        <Text size="sm" lh={1.3} truncate style={{ flex: 1, minWidth: 0 }}>{row.name}</Text>
        <Badge size="xs" variant="light" color="violet">{row.plays} plays</Badge>
      </Group>
    )}
  </Stack>`
  ),
  libraries: jsxFrame(
    "Libraries",
    "{data.totalLabel} total",
    "",
    `<Stack gap={8}>
    {data.libraries.map((row) =>
      <Stack gap={3}>
        <Group justify="space-between" wrap="nowrap" gap={8}>
          <Text size="sm" fw={600} lh={1.25} truncate style={{ flex: 1, minWidth: 0 }}>{row.name}</Text>
          <Text size="xs" c="dimmed" style={{ flexShrink: 0 }}>{row.items} items · {row.size}</Text>
        </Group>
        <Progress value={data.totalBytes ? (row.bytes / data.totalBytes) * 100 : 0} color="violet" size="sm" radius="xl" />
      </Stack>
    )}
    ${empty("data.libraries", "No libraries yet")}
  </Stack>`
  ),
  repair: jsxFrame(
    "Repair",
    "{data.issues} metadata gaps",
    jsxBadge('data.ok ? "teal" : "orange"', '{data.ok ? "All clear" : String(data.issues) + " gaps"}'),
    jsxStats([
      { label: "No poster", field: "posters", color: "orange" },
      { label: "No runtime", field: "runtime", color: "red" },
      { label: "Unmatched", field: "unmatched", color: "violet" },
      { label: "No logo", field: "logos", color: "blue" },
    ]) + "\n  " + statusRows({ okExpr: "false", badColor: "orange", title: "{row.title}", meta: "{row.issue}", side: actionButton("refresh", "itemId: row.itemId", "Refresh", "blue"), emptyText: "Nothing to repair" })
  ),
  recent: jsxFrame(
    "Recently added",
    "{data.count} newest titles",
    "",
    posterStrip({ caption: "{row.title}", sub: "{row.episode || row.year || row.type} · {row.addedLabel}", emptyText: "Nothing added yet" })
  ),
  item: jsxFrame(
    "Item glance",
    "{data.item.library}",
    jsxBadge('"violet"', "{data.item.type}"),
    `<Box style={${STAT_BOX}}>
    <Text fw={700} size="sm" truncate>{data.item.name}</Text>
    <Text size="xs" c="dimmed">{data.item.year}</Text>
  </Box>`
  ),
  downloads: jsxFrame(
    "Downloads",
    "{data.active} active of {data.total}",
    jsxBadge('data.stalled ? "red" : "teal"', '{data.stalled ? String(data.stalled) + " stalled" : "Healthy"}'),
    stack(
      jsxStats([
        { label: "Active", field: "active", color: "blue" },
        { label: "Stalled", field: "stalled", color: "red" },
        { label: "Total", field: "total", color: "gray" },
      ]),
      progressRows({ title: "{row.name}", meta: "{row.progress}%", colorExpr: 'row.paused ? "gray" : row.stalled ? "red" : "blue"', side: DL_ACTION, emptyText: "Queue is empty" })
    )
  ),
  stalled: jsxFrame(
    "Stalled",
    "downloads that need a look",
    jsxBadge('data.stalled ? "red" : "teal"', '{data.stalled ? String(data.stalled) + " stuck" : "All moving"}'),
    statusRows({ okExpr: "false", title: "{row.name}", meta: "{row.state}", emptyText: "Nothing is stuck" })
  ),
  queue: jsxFrame(
    "Queue",
    "{data.active} downloading",
    "",
    progressRows({ title: "{row.name}", meta: "{row.progress}%", colorExpr: 'row.paused ? "gray" : row.stalled ? "red" : "blue"', side: DL_ACTION, emptyText: "Queue is empty" })
  ),
  stitched: jsxFrame(
    "Download queue",
    "{data.total} across clients",
    "",
    progressRows({ title: "{row.name}", meta: "{row.client} · {row.progress}%", colorExpr: 'row.paused ? "gray" : row.stalled ? "red" : "cyan"', side: DL_ACTION, emptyText: "Queue is empty" })
  ),
  calendar: jsxFrame(
    "Calendar",
    "{data.upcoming} upcoming · {data.estimate}",
    jsxBadge('"orange"', "{data.today} today"),
    posterRows({
      title: "{row.title}",
      sub: "{row.subtitle || row.service}",
      side: `<Stack gap={2} align="flex-end" style={{ flexShrink: 0 }}><Text size="xs" fw={600}>{row.dateLabel}</Text><Text size="xs" c="dimmed">{row.service}</Text></Stack>`,
      emptyText: "Nothing scheduled",
    })
  ),
  today: jsxFrame(
    "Today",
    "{data.today} releases due",
    "",
    posterRows({
      title: "{row.title}",
      sub: "{row.subtitle || row.network}",
      side: `<Text size="xs" fw={600} style={{ flexShrink: 0 }}>{row.dateLabel}</Text>`,
      emptyText: "Nothing due today",
    })
  ),
  requests: jsxFrame(
    "Requests",
    "{data.total} total · {data.pending} pending",
    jsxBadge('data.pending ? "orange" : "teal"', '{data.pending ? String(data.pending) + " to review" : "Up to date"}'),
    jsxStats([
      { label: "Pending", field: "pending", color: "orange" },
      { label: "Approved", field: "approved", color: "blue" },
      { label: "Available", field: "available", color: "teal" },
    ]) + "\n  " + posterRows({
      title: "{row.title}{row.year ? \" (\" + row.year + \")\" : \"\"}",
      sub: "{row.requestedBy || row.source}",
      side: `<Stack gap={4} align="flex-end" style={{ flexShrink: 0 }}>
          <Badge size="xs" variant="light" color={${STATUS_COLOR}}>{row.statusLabel}</Badge>
          {row.statusLabel === "Pending" ? <Group gap={4} wrap="nowrap">${actionButton("approve", "requestId: row.id, sourceId: row.sourceId", "Approve", "teal")}${actionButton("decline", "requestId: row.id, sourceId: row.sourceId", "Decline", "red")}</Group> : null}
          {row.statusLabel === "Failed" ? ${actionButton("retry", "requestId: row.id, sourceId: row.sourceId", "Retry", "orange")} : null}
        </Stack>`,
      emptyText: "No requests",
    })
  ),
  issues: jsxFrame(
    "Issues",
    "{data.resolved} resolved",
    jsxBadge('data.ok ? "teal" : "red"', '{data.ok ? "All clear" : String(data.open) + " open"}'),
    statusRows({ okExpr: 'row.status === "Resolved"', title: "{row.title}", meta: "{row.type} · {row.status}", emptyText: "No issues reported" })
  ),
  invites: jsxFrame(
    "Invites",
    "{data.invites} links",
    jsxBadge('"grape"', "{data.active} active"),
    statusRows({ okExpr: 'row.status !== "expired"', title: "{row.code}", meta: "{row.status}", emptyText: "No invite links" })
  ),
  autobrr: jsxFrame(
    "autobrr",
    "{data.autobrr} recent hits",
    "",
    textRows({ title: "{row.name}", meta: "{row.indexer}", emptyText: "No recent hits" })
  ),
  transcodes: jsxFrame(
    "Tdarr",
    "{data.status}",
    jsxBadge('data.ok ? "teal" : "red"', '{data.ok ? "Online" : "Offline"}'),
    stack(
      jsxStats([
        { label: "Active", field: "active", color: "green" },
        { label: "Queued", field: "queued", color: "blue" },
        { label: "Errors", field: "errored", color: "red" },
      ]),
      textRows({ title: "{row.name}", meta: "{row.node}", emptyText: "No active transcodes" })
    )
  ),
  maintainerr: jsxFrame(
    "Maintainerr",
    "{data.reclaimable} reclaimable",
    jsxBadge('data.ok ? "teal" : "red"', '{data.ok ? "Online" : "Offline"}'),
    stack(
      jsxStats([
        { label: "Scheduled", field: "scheduled", color: "red" },
        { label: "Collections", field: "collections", color: "violet" },
      ]),
      textRows({ title: "{row.title}", meta: "{row.status}", emptyText: "Nothing scheduled" })
    )
  ),
  automation: jsxFrame(
    "Integrations",
    "{data.connected} of {data.checked} connected",
    jsxBadge('data.ok ? "teal" : "red"', '{data.ok ? "All up" : String(data.failing) + " down"}'),
    statusRows({ okExpr: "row.ok", title: "{row.name}", meta: "{row.message}", emptyText: "No integrations yet" })
  ),
  devices: jsxFrame(
    "Devices",
    "known Jellyfin clients",
    "",
    jsxStats([{ label: "Known devices", field: "devices", color: "blue" }])
  ),
  health: jsxFrame(
    "Server health",
    "{data.jellyfinName} {data.jellyfinVersion}",
    jsxBadge('data.jellyglance ? "teal" : "red"', '{data.jellyglance ? "Online" : "Down"}'),
    `<Stack gap={0}>
    <Group wrap="nowrap" gap={8} py={5} style={{ borderBottom: "${MUTED_BORDER}" }}>
      ${dot("data.jellyglance")}
      <Text size="sm" style={{ flex: 1 }}>JellyGlance</Text>
      <Text size="xs" c="dimmed">{data.jellyglance ? "Running" : "Down"}</Text>
    </Group>
    <Group wrap="nowrap" gap={8} py={5} style={{ borderBottom: "${MUTED_BORDER}" }}>
      ${dot("data.jellyfinOk")}
      <Text size="sm" style={{ flex: 1 }}>Jellyfin</Text>
      <Text size="xs" c="dimmed">{data.jellyfinVersion}</Text>
    </Group>
    <Group wrap="nowrap" gap={8} py={5}>
      ${dot("data.digestOk", "teal", "orange")}
      <Text size="sm" style={{ flex: 1 }}>Ops digest</Text>
      <Text size="xs" c="dimmed">{data.digestOk ? "Clear" : String(data.digest) + " items"}</Text>
    </Group>
  </Stack>`
  ),
  digest: jsxFrame(
    "Needs attention",
    "ops digest",
    jsxBadge('data.digestOk ? "teal" : "red"', '{data.digestOk ? "All clear" : String(data.digest) + " items"}'),
    statusRows({ okExpr: "false", badColor: "orange", title: "{row.label}", meta: "{row.type}", emptyText: "Nothing needs attention" })
  ),
  jellyfin: jsxFrame(
    "Jellyfin",
    "{data.version}",
    jsxBadge('data.ok ? "teal" : "red"', '{data.ok ? "Online" : "Down"}'),
    `<Box style={${STAT_BOX}}>
    <Text fw={700} size="sm" truncate>{data.name}</Text>
    <Text size="xs" c="dimmed" truncate>checked {data.checkedAtLabel}</Text>
  </Box>`
  ),
  backup: jsxFrame(
    "Backup",
    "{data.kind} · {data.locations} locations",
    jsxBadge('data.configured ? "teal" : "orange"', '{data.configured ? "Scheduled" : "Local only"}'),
    `<Box style={${STAT_BOX}}>
    <Text size="xs" c="dimmed">Last backup</Text>
    <Text size="sm" fw={700} truncate>{data.backupAtLabel || "Never"}</Text>
  </Box>`
  ),
  webhooks: jsxFrame(
    "Webhooks",
    "{data.total} recent deliveries",
    jsxBadge('data.ok ? "teal" : "red"', '{data.ok ? "All delivered" : String(data.failed) + " failed"}'),
    statusRows({ okExpr: "row.ok", title: "{row.name}", meta: "{row.atLabel}", emptyText: "No deliveries yet" })
  ),
  jobs: jsxFrame(
    "Tasks",
    "{data.jobs} JellyGlance tasks",
    jsxBadge('data.ok ? "teal" : "red"', '{data.ok ? "All passing" : String(data.failed) + " failed"}'),
    statusRows({ okExpr: 'row.result !== "Failed"', title: "{row.name}", meta: "{row.result} · {row.ranAtLabel}", emptyText: "No task runs yet" })
  ),
  "jellyfin-jobs": jsxFrame(
    "Jellyfin tasks",
    "{data.jobs} scheduled tasks",
    jsxBadge('data.ok ? (data.running ? "blue" : "teal") : "red"', '{data.ok ? (data.running ? String(data.running) + " running" : "Idle") : String(data.failed) + " failed"}'),
    statusRows({ okExpr: 'row.result !== "Failed"', okColor: "blue", title: "{row.name}", meta: "{row.state}", emptyText: "No tasks" })
  ),
  newsletter: jsxFrame(
    "Newsletter",
    "{data.campaigns} campaigns · {data.frequency}",
    jsxBadge('data.lastOk ? "teal" : "red"', '{data.lastOk ? "Last send OK" : "Last send failed"}'),
    jsxStats([
      { label: "Last sent", field: "lastAtLabel", color: "teal" },
      { label: "Next", field: "nextAtLabel", color: "blue" },
    ])
  ),
};

const DOWNLOAD_ACTIONS = {
  pause: { path: "/api/widgets/downloads/pause", body: { id: { $param: "id" }, paused: true } },
  resume: { path: "/api/widgets/downloads/pause", body: { id: { $param: "id" }, paused: false } },
};

export const WIDGET_PACK = [
  {
    id: "overview",
    group: "Overview",
    tone: "purple",
    title: "Overview",
    detail: "Sessions, downloads, alerts, storage, invites, and upcoming releases.",
    filename: "jellyglance-homarr.json",
    path: "/api/widgets/homepage",
    summary: "Dashboard snapshot: sessions, catalog, downloads, digest, storage, invites, calendar",
    name: "JellyGlance overview",
    description: "Sessions, downloads, alerts, storage, invites, and upcoming releases from JellyGlance.",
    jsx: LAYOUTS["overview"],
    homepage: {
      service: "JellyGlance",
      description: "Sessions, downloads, alerts, storage",
      mappings: [
        mapText("storage", "Storage", "sessionsRecent"),
        mapNum("downloads", "Downloads", "stalled", "adaptive"),
        remapClear(),
        mapNum("invites", "Invites", "calendarUpcoming"),
        mapNum("users", "Users", "viewersToday"),
        mapNum("movies", "Movies", "addedWeek"),
      ],
    },
  },
  {
    id: "catalog",
    group: "Overview",
    tone: "violet",
    title: "Catalog",
    detail: "Movies, shows, episodes, libraries, and titles added this week.",
    filename: "jellyglance-homarr-catalog.json",
    path: "/api/widgets/catalog",
    summary: "Movies, shows, episodes, and items added this week",
    name: "JellyGlance catalog",
    description: "Library catalog totals from JellyGlance.",
    jsx: LAYOUTS["catalog"],
    homepage: {
      service: "JellyGlance Catalog",
      description: "Movies, shows, and new titles",
      mappings: [mapNum("movies", "Movies", "shows"), mapNum("episodes", "Episodes", "addedWeek"), mapNum("libraries", "Libraries")],
    },
  },
  {
    id: "storage",
    group: "Overview",
    tone: "teal",
    title: "Storage",
    detail: "Synced library size plus an upcoming Arr estimate.",
    filename: "jellyglance-homarr-storage.json",
    path: "/api/widgets/storage",
    summary: "Library storage total and upcoming Arr estimate",
    name: "JellyGlance storage",
    description: "Library storage and upcoming disk estimate.",
    jsx: LAYOUTS["storage"],
    homepage: {
      service: "JellyGlance Storage",
      description: "Library size and incoming estimate",
      mappings: [mapText("totalLabel", "Used", "upcomingCount"), mapText("upcomingEstimate", "Incoming")],
    },
  },
  {
    id: "sessions",
    group: "Playback",
    tone: "purple",
    title: "Sessions",
    detail: "Recent, today, last 24 hours, and distinct viewers.",
    filename: "jellyglance-homarr-sessions.json",
    path: "/api/widgets/sessions",
    summary: "Recent, today, and 24h playback counts",
    name: "JellyGlance sessions",
    description: "Recent and daily playback counts.",
    jsx: LAYOUTS["sessions"],
    homepage: {
      service: "JellyGlance Sessions",
      description: "Recent and daily playback",
      mappings: [mapNum("recent", "Recent", "today"), mapNum("last24h", "24h", "viewersToday")],
    },
  },
  {
    id: "nowplaying",
    group: "Playback",
    tone: "green",
    title: "Now playing",
    detail: "Live Jellyfin sessions watching right now.",
    filename: "jellyglance-homarr-nowplaying.json",
    path: "/api/widgets/nowplaying",
    summary: "Live Jellyfin sessions playing right now",
    name: "JellyGlance now playing",
    description: "Who is watching on Jellyfin right now.",
    jsx: LAYOUTS["nowplaying"],
    homarrActions: {
      stop: { path: "/api/widgets/sessions/stop", body: { sessionId: { $param: "sessionId" } }, confirmation: "Stop this playback session?" },
      pause: { path: "/api/widgets/sessions/pause", body: { sessionId: { $param: "sessionId" }, paused: true } },
      resume: { path: "/api/widgets/sessions/pause", body: { sessionId: { $param: "sessionId" }, paused: false } },
    },
    homepage: {
      service: "JellyGlance Now Playing",
      description: "Live Jellyfin sessions",
      mappings: [mapNum("playing", "Live", "transcoding", "adaptive")],
    },
  },
  {
    id: "viewers",
    group: "Playback",
    tone: "orange",
    title: "Viewers",
    detail: "Distinct people who played something today.",
    filename: "jellyglance-homarr-viewers.json",
    path: "/api/widgets/viewers",
    summary: "Distinct viewers today and synced user count",
    name: "JellyGlance viewers",
    description: "Who watched today versus the full user roster.",
    jsx: LAYOUTS["viewers"],
    homepage: {
      service: "JellyGlance Viewers",
      description: "Viewers today and synced users",
      mappings: [mapNum("viewersToday", "Viewers", "users"), mapNum("today", "Plays")],
    },
  },
  {
    id: "users",
    group: "Playback",
    tone: "blue",
    title: "Users",
    detail: "Roster size, admins, and last activity.",
    filename: "jellyglance-homarr-users.json",
    path: "/api/widgets/users",
    summary: "User roster with last activity",
    name: "JellyGlance users",
    description: "Synced Jellyfin users and last activity.",
    jsx: LAYOUTS["users"],
    homepage: {
      service: "JellyGlance Users",
      description: "Roster and admins",
      mappings: [mapNum("users", "Users", "admins"), mapNum("activeToday", "Active today")],
    },
  },
  {
    id: "activity",
    group: "Playback",
    tone: "indigo",
    title: "Activity",
    detail: "The latest playback rows: who watched what.",
    filename: "jellyglance-homarr-activity.json",
    path: "/api/widgets/activity",
    summary: "Latest playback rows",
    name: "JellyGlance activity",
    description: "Latest playback titles and viewers.",
    jsx: LAYOUTS["activity"],
    homepage: {
      service: "JellyGlance Activity",
      description: "Latest playback count",
      mappings: [mapNum("count", "Recent plays")],
    },
  },
  {
    id: "watch",
    group: "Playback",
    tone: "green",
    title: "Watch time",
    detail: "Hours watched today, this week, and all time.",
    filename: "jellyglance-homarr-watch.json",
    path: "/api/widgets/watch",
    summary: "Watch-time totals for today, week, and all time",
    name: "JellyGlance watch time",
    description: "Playback hours from JellyGlance history.",
    jsx: LAYOUTS["watch"],
    homepage: {
      service: "JellyGlance Watch",
      description: "Hours watched",
      mappings: [mapNum("hoursToday", "Today", "hoursWeek"), mapNum("hoursAll", "All time")],
    },
  },
  {
    id: "statistics",
    group: "Playback",
    tone: "violet",
    title: "Statistics",
    detail: "Top titles and users from the last seven days.",
    filename: "jellyglance-homarr-statistics.json",
    path: "/api/widgets/statistics",
    summary: "Top titles and users this week",
    name: "JellyGlance statistics",
    description: "Most watched titles and users this week.",
    jsx: LAYOUTS["statistics"],
    homepage: {
      service: "JellyGlance Stats",
      description: "Top title and user this week",
      mappings: [mapText("topTitle", "Title"), mapText("topUser", "User")],
    },
  },
  {
    id: "libraries",
    group: "Library",
    tone: "teal",
    title: "Libraries",
    detail: "Per-library sizes and item counts.",
    filename: "jellyglance-homarr-libraries.json",
    path: "/api/widgets/libraries",
    summary: "Per-library sizes and catalog totals",
    name: "JellyGlance libraries",
    description: "Per-library sizes from JellyGlance.",
    jsx: LAYOUTS["libraries"],
    homepage: {
      service: "JellyGlance Libraries",
      description: "Library sizes",
      mappings: [mapText("totalLabel", "Used", "upcomingCount"), mapText("upcomingEstimate", "Incoming")],
    },
  },
  {
    id: "repair",
    group: "Library",
    tone: "orange",
    title: "Repair",
    detail: "Missing posters, runtime, unmatched imports, and orphans.",
    filename: "jellyglance-homarr-repair.json",
    path: "/api/widgets/repair",
    summary: "Missing posters, runtime, and unmatched imports",
    name: "JellyGlance repair",
    description: "Library metadata gaps from the Repair hub.",
    jsx: LAYOUTS["repair"],
    homarrActions: {
      refresh: { path: "/api/widgets/repair/refresh", body: { itemId: { $param: "itemId" } } },
    },
    homepage: {
      service: "JellyGlance Repair",
      description: "Metadata gaps",
      mappings: [mapNum("issues", "Gaps", "posters", "adaptive"), mapNum("runtime", "Runtime", "unmatched")],
    },
  },
  {
    id: "recent",
    group: "Library",
    tone: "blue",
    title: "Recently added",
    detail: "Newest titles synced from Jellyfin.",
    filename: "jellyglance-homarr-recent.json",
    path: "/api/widgets/recent",
    summary: "Recently added library titles",
    name: "JellyGlance recently added",
    description: "Newest library titles from JellyGlance.",
    jsx: LAYOUTS["recent"],
    homepage: {
      service: "JellyGlance Recent",
      description: "Newest titles",
      mappings: [mapNum("count", "New titles")],
    },
  },
  {
    id: "item",
    group: "Library",
    tone: "purple",
    title: "Item glance",
    detail: "One Jellyfin title. Set the item ID in the widget's options after import.",
    filename: "jellyglance-homarr-item.json",
    path: "/api/item-glance/ITEM_ID",
    homarrPath: "/api/item-glance/{option:itemId}",
    homarrOptions: {
      itemId: {
        label: "Jellyfin item ID",
        description: "The id from the item's Jellyfin URL.",
        control: "text",
        default: "",
      },
    },
    summary: "One title across Jellyfin, Seerr, Arr, and downloads",
    name: "JellyGlance item",
    description: "One title across Jellyfin, Seerr, Arr, and downloads. Set the Jellyfin item ID in the widget options.",
    jsx: LAYOUTS["item"],
    homepage: {
      service: "JellyGlance Item",
      description: "Replace ITEM_ID with a Jellyfin id",
      mappings: [mapText("jellyglance", "Ready")],
    },
  },
  {
    id: "downloads",
    group: "Queue",
    tone: "blue",
    title: "Downloads",
    detail: "Active and stalled queue counts.",
    filename: "jellyglance-homarr-downloads.json",
    path: "/api/widgets/downloads",
    summary: "Queue counts plus a compact item list",
    name: "JellyGlance downloads",
    description: "Active and stalled queue counts.",
    jsx: LAYOUTS["downloads"],
    homarrActions: DOWNLOAD_ACTIONS,
    homepage: {
      service: "JellyGlance Downloads",
      description: "Active and stalled queue",
      mappings: [mapNum("active", "Active", "stalled", "adaptive"), mapNum("total", "Total")],
    },
  },
  {
    id: "stalled",
    group: "Queue",
    tone: "red",
    title: "Stalled",
    detail: "Failed, errored, or stalled download items.",
    filename: "jellyglance-homarr-stalled.json",
    path: "/api/widgets/stalled",
    summary: "Stalled or failed download items",
    name: "JellyGlance stalled",
    description: "Downloads that need attention.",
    jsx: LAYOUTS["stalled"],
    homepage: {
      service: "JellyGlance Stalled",
      description: "Stuck downloads",
      mappings: [mapNum("stalled", "Stalled")],
    },
  },
  {
    id: "queue",
    group: "Queue",
    tone: "indigo",
    title: "Queue list",
    detail: "Compact names and progress from the cached queue.",
    filename: "jellyglance-homarr-queue.json",
    path: "/api/widgets/downloads",
    summary: "Queue counts plus a compact item list",
    name: "JellyGlance queue",
    description: "Download names and progress.",
    jsx: LAYOUTS["queue"],
    homarrActions: DOWNLOAD_ACTIONS,
    homepage: {
      service: "JellyGlance Queue",
      description: "Queue progress list",
      mappings: [mapNum("active", "Active", "total")],
    },
  },
  {
    id: "stitched",
    group: "Queue",
    tone: "teal",
    title: "Stitched queue",
    detail: "Cached downloads with client names. No live Seerr call.",
    filename: "jellyglance-homarr-stitched.json",
    path: "/api/widgets/stitched",
    summary: "Cached download queue without a live Seerr call",
    name: "JellyGlance stitched queue",
    description: "Cached download queue with client names.",
    jsx: LAYOUTS["stitched"],
    homarrActions: DOWNLOAD_ACTIONS,
    homepage: {
      service: "JellyGlance Stitched",
      description: "Cached queue with clients",
      mappings: [mapNum("active", "Active", "stalled", "adaptive"), mapNum("total", "Total")],
    },
  },
  {
    id: "calendar",
    group: "Calendar",
    tone: "blue",
    title: "Calendar",
    detail: "Upcoming Arr releases without a file.",
    filename: "jellyglance-homarr-calendar.json",
    path: "/api/widgets/calendar",
    summary: "Arr releases today and upcoming",
    name: "JellyGlance calendar",
    description: "Upcoming Sonarr, Radarr, and Lidarr dates.",
    jsx: LAYOUTS["calendar"],
    homepage: {
      service: "JellyGlance Calendar",
      description: "Upcoming Arr releases",
      mappings: [mapNum("upcoming", "Upcoming", "today"), mapText("estimate", "Estimate")],
    },
  },
  {
    id: "today",
    group: "Calendar",
    tone: "orange",
    title: "Releases today",
    detail: "Arr titles due today that still need a file.",
    filename: "jellyglance-homarr-today.json",
    path: "/api/widgets/today",
    summary: "Arr releases due today",
    name: "JellyGlance today",
    description: "Arr releases due today.",
    jsx: LAYOUTS["today"],
    homepage: {
      service: "JellyGlance Today",
      description: "Releases due today",
      mappings: [mapNum("today", "Today")],
    },
  },
  {
    id: "requests",
    group: "Calendar",
    tone: "purple",
    title: "Requests",
    detail: "Live Seerr pending, approved, and available counts.",
    filename: "jellyglance-homarr-requests.json",
    path: "/api/widgets/requests",
    summary: "Seerr request counts by status",
    name: "JellyGlance requests",
    description: "Jellyseerr and Seerr/Overseerr request counts.",
    jsx: LAYOUTS["requests"],
    homarrActions: {
      approve: { path: "/api/widgets/requests/actions", body: { requestId: { $param: "requestId" }, sourceId: { $param: "sourceId" }, action: "approve" }, confirmation: "Approve this request?" },
      decline: { path: "/api/widgets/requests/actions", body: { requestId: { $param: "requestId" }, sourceId: { $param: "sourceId" }, action: "decline" }, confirmation: "Decline this request?" },
      retry: { path: "/api/widgets/requests/actions", body: { requestId: { $param: "requestId" }, sourceId: { $param: "sourceId" }, action: "retry" } },
    },
    homepage: {
      service: "JellyGlance Requests",
      description: "Seerr request counts",
      mappings: [mapNum("pending", "Pending", "approved"), mapNum("available", "Available", "total")],
    },
  },
  {
    id: "issues",
    group: "Calendar",
    tone: "red",
    title: "Issues",
    detail: "Open Jellyseerr and Seerr/Overseerr media issues.",
    filename: "jellyglance-homarr-issues.json",
    path: "/api/widgets/issues",
    summary: "Seerr issue counts by status",
    name: "JellyGlance issues",
    description: "Open Seerr issues from JellyGlance.",
    jsx: LAYOUTS["issues"],
    homepage: {
      service: "JellyGlance Issues",
      description: "Seerr issues",
      mappings: [mapNum("open", "Open", "resolved", "adaptive"), mapNum("total", "Total")],
    },
  },
  {
    id: "invites",
    group: "Calendar",
    tone: "orange",
    title: "Invites",
    detail: "Cached Wizarr invite links and status.",
    filename: "jellyglance-homarr-invites.json",
    path: "/api/widgets/invites",
    summary: "Cached Wizarr invite links",
    name: "JellyGlance invites",
    description: "Wizarr invite counts from the last sync.",
    jsx: LAYOUTS["invites"],
    homepage: {
      service: "JellyGlance Invites",
      description: "Wizarr invite links",
      mappings: [mapNum("invites", "Links", "active")],
    },
  },
  {
    id: "autobrr",
    group: "Integrations",
    tone: "orange",
    title: "autobrr",
    detail: "Cached autobrr release hits from the last sync.",
    filename: "jellyglance-homarr-autobrr.json",
    path: "/api/widgets/autobrr",
    summary: "Cached autobrr release hits",
    name: "JellyGlance autobrr",
    description: "Recent autobrr hits from JellyGlance.",
    jsx: LAYOUTS["autobrr"],
    homepage: {
      service: "JellyGlance autobrr",
      description: "autobrr release hits",
      mappings: [mapNum("autobrr", "Hits")],
    },
  },
  {
    id: "transcodes",
    group: "Integrations",
    tone: "green",
    title: "Transcodes",
    detail: "Live Tdarr active workers, queue, and errors.",
    filename: "jellyglance-homarr-transcodes.json",
    path: "/api/widgets/transcodes",
    summary: "Tdarr active, queued, and error counts",
    name: "JellyGlance transcodes",
    description: "Tdarr queue and active workers from Glance.",
    jsx: LAYOUTS["transcodes"],
    homepage: {
      service: "JellyGlance Tdarr",
      description: "Tdarr queue",
      mappings: [mapNum("active", "Active", "queued"), mapNum("errored", "Errors")],
    },
  },
  {
    id: "maintainerr",
    group: "Integrations",
    tone: "red",
    title: "Maintainerr",
    detail: "Titles marked for cleanup and reclaimable space.",
    filename: "jellyglance-homarr-maintainerr.json",
    path: "/api/widgets/maintainerr",
    summary: "Maintainerr cleanup counts and reclaimable size",
    name: "JellyGlance Maintainerr",
    description: "Maintainerr scheduled cleanups from Glance.",
    jsx: LAYOUTS["maintainerr"],
    homepage: {
      service: "JellyGlance Maintainerr",
      description: "Cleanup queue",
      mappings: [mapNum("scheduled", "Scheduled", "collections"), mapText("reclaimable", "Reclaimable")],
    },
  },
  {
    id: "automation",
    group: "Integrations",
    tone: "indigo",
    title: "Automation health",
    detail: "Latest Arr, download, and third-party health results.",
    filename: "jellyglance-homarr-automation.json",
    path: "/api/widgets/automation",
    summary: "Latest integration health results",
    name: "JellyGlance automation",
    description: "Connected integrations and last health results.",
    jsx: LAYOUTS["automation"],
    homepage: {
      service: "JellyGlance Automation",
      description: "Integration health",
      mappings: [mapNum("connected", "Connected", "failing", "adaptive"), remapClear("ok", "Health", "checked")],
    },
  },
  {
    id: "devices",
    group: "Integrations",
    tone: "blue",
    title: "Devices",
    detail: "Jellyfin clients Glance has seen before.",
    filename: "jellyglance-homarr-devices.json",
    path: "/api/widgets/devices",
    summary: "Known Jellyfin client devices",
    name: "JellyGlance devices",
    description: "Known Jellyfin client devices.",
    jsx: LAYOUTS["devices"],
    homepage: {
      service: "JellyGlance Devices",
      description: "Known Jellyfin clients",
      mappings: [mapNum("devices", "Devices")],
    },
  },
  {
    id: "health",
    group: "Ops",
    tone: "green",
    title: "Health",
    detail: "Live Jellyfin ping plus the ops digest.",
    filename: "jellyglance-homarr-health.json",
    path: "/api/widgets/health",
    summary: "Digest, live Jellyfin ping, and backup hint",
    name: "JellyGlance health",
    description: "Glance heartbeat and ops digest status.",
    jsx: LAYOUTS["health"],
    homepage: {
      service: "JellyGlance Health",
      description: "Jellyfin and digest",
      mappings: [remapClear("jellyfinOk", "Jellyfin", null), remapClear()],
    },
  },
  {
    id: "digest",
    group: "Ops",
    tone: "red",
    title: "Ops digest",
    detail: "Stalled downloads, failed webhooks, and recent failures.",
    filename: "jellyglance-homarr-digest.json",
    path: "/api/widgets/digest",
    summary: "Ops digest items that need attention",
    name: "JellyGlance digest",
    description: "Ops items that need attention.",
    jsx: LAYOUTS["digest"],
    homepage: {
      service: "JellyGlance Digest",
      description: "Ops items that need attention",
      mappings: [remapClear()],
    },
  },
  {
    id: "jellyfin",
    group: "Ops",
    tone: "green",
    title: "Jellyfin",
    detail: "Live reachability, server name, and version.",
    filename: "jellyglance-homarr-jellyfin.json",
    path: "/api/jellyfin/status",
    summary: "Live Jellyfin reachability and version",
    name: "JellyGlance Jellyfin",
    description: "Live Jellyfin ping from Glance.",
    jsx: LAYOUTS["jellyfin"],
    homepage: {
      service: "JellyGlance Jellyfin",
      description: "Live Jellyfin ping",
      mappings: [remapClear("ok", "Jellyfin", null), mapText("name", "Name"), mapText("version", "Version")],
    },
  },
  {
    id: "backup",
    group: "Ops",
    tone: "teal",
    title: "Backup",
    detail: "Last backup hint and destination kind.",
    filename: "jellyglance-homarr-backup.json",
    path: "/api/widgets/backup",
    summary: "Last backup hint and destination kind",
    name: "JellyGlance backup",
    description: "Last backup hint from Glance settings.",
    jsx: LAYOUTS["backup"],
    homepage: {
      service: "JellyGlance Backup",
      description: "Last backup hint",
      mappings: [mapText("kind", "Kind"), mapText("backupAt", "Last run")],
    },
  },
  {
    id: "webhooks",
    group: "Ops",
    tone: "orange",
    title: "Webhooks",
    detail: "Recent webhook deliveries and failures.",
    filename: "jellyglance-homarr-webhooks.json",
    path: "/api/widgets/webhooks",
    summary: "Recent webhook deliveries",
    name: "JellyGlance webhooks",
    description: "Recent webhook delivery history.",
    jsx: LAYOUTS["webhooks"],
    homepage: {
      service: "JellyGlance Webhooks",
      description: "Webhook deliveries",
      mappings: [mapNum("total", "Recent", "failed", "adaptive"), remapClear("ok", "Deliveries", null)],
    },
  },
  {
    id: "jobs",
    group: "Ops",
    tone: "indigo",
    title: "Jobs",
    detail: "Latest Glance task runs from jf_logging.",
    filename: "jellyglance-homarr-jobs.json",
    path: "/api/widgets/jobs",
    summary: "Latest Glance task runs",
    name: "JellyGlance jobs",
    description: "Latest scheduled Glance task results.",
    jsx: LAYOUTS["jobs"],
    homepage: {
      service: "JellyGlance Jobs",
      description: "Task history",
      mappings: [mapNum("jobs", "Tasks", "failed", "adaptive"), remapClear("ok", "Jobs", null)],
    },
  },
  {
    id: "jellyfin-jobs",
    group: "Ops",
    tone: "blue",
    title: "Jellyfin jobs",
    detail: "Live Jellyfin scheduled tasks, not Glance logs.",
    filename: "jellyglance-homarr-jellyfin-jobs.json",
    path: "/api/widgets/jellyfin-jobs",
    summary: "Live Jellyfin scheduled tasks",
    name: "JellyGlance Jellyfin jobs",
    description: "Jellyfin scheduled task state.",
    jsx: LAYOUTS["jellyfin-jobs"],
    homepage: {
      service: "JellyGlance Jellyfin Jobs",
      description: "Jellyfin scheduled tasks",
      mappings: [mapNum("running", "Running", "failed", "adaptive"), mapNum("jobs", "Tasks")],
    },
  },
  {
    id: "newsletter",
    group: "Ops",
    tone: "teal",
    title: "Newsletter",
    detail: "Last digest send and the next scheduled campaign.",
    filename: "jellyglance-homarr-newsletter.json",
    path: "/api/widgets/newsletter",
    summary: "Last newsletter send and next digest",
    name: "JellyGlance newsletter",
    description: "Newsletter last send and next digest.",
    jsx: LAYOUTS["newsletter"],
    homepage: {
      service: "JellyGlance Newsletter",
      description: "Digest schedule",
      mappings: [mapText("lastAt", "Last send"), mapText("nextAt", "Next"), mapText("frequency", "Frequency")],
    },
  },
];

const EXTRA_ENDPOINTS = [
  { path: "/api/widgets", summary: "Catalog of token-auth widget endpoints" },
  { path: "/api/ops-digest", summary: "Ops items that need attention" },
  { path: "/api/library-storage", summary: "Per-library sizes and upcoming estimate" },
  { path: "/api/downloads/stitched", summary: "Download queue matched to Seerr requests" },
];

export const TOKEN_API_ENDPOINTS = [
  ...EXTRA_ENDPOINTS,
  ...WIDGET_PACK.filter((widget, index, list) => list.findIndex((row) => row.path === widget.path) === index).map((widget) => ({
    path: widget.path.replace("ITEM_ID", ":id"),
    summary: widget.summary,
  })),
];

export function normalizeWidgetHost(host) {
  const raw = String(host || DEFAULT_WIDGET_HOST).trim() || DEFAULT_WIDGET_HOST;
  return raw.replace(/\/+$/, "");
}

export function widgetEndpoint(host, path = "/api/widgets/homepage") {
  const suffix = path.startsWith("/") ? path : `/${path}`;
  return `${normalizeWidgetHost(host)}${suffix}`;
}

// Homarr 2.x custom widget format (homarr-custom-widget-v2). Its importer is strict:
// the base URL and auth live on sources.default, each call is a named request, and the
// template reads that request's response as data.<requestId>. Homarr never stores the key
// in the file; it asks for it under the widget's "Configure sources" after import.
export const HOMARR_REQUEST_ID = "glance";

// Every response read becomes optional (data.glance?.items?.map(...)): Homarr renders the
// template before the request has answered, without credentials, and on errors, and
// stops with RUNTIME_RENDER_ERROR on the first undefined property or .map call.
export function homarrTemplate(template) {
  return String(template).replace(/\bdata((?:\.[A-Za-z_$][\w$]*)+)/g, (_, chain) => `data.${HOMARR_REQUEST_ID}${chain.replace(/\./g, "?.")}`);
}

// Write actions for a widget, as Homarr action requests. Each posts to a JellyGlance widget
// write route with values the template's <ActionButton params={{ ... }}> passes in, then
// refreshes the widget. They need a widgets-write (or full) key; a widgets-only key gets a 403.
function homarrActionRequests(actions = {}) {
  return Object.fromEntries(
    Object.entries(actions).map(([id, action]) => [
      id,
      {
        source: "default",
        kind: "action",
        method: "POST",
        path: action.path,
        body: action.body,
        auth: "inherit",
        permission: "modify",
        ...(action.confirmation ? { confirmation: action.confirmation } : {}),
        invalidates: [HOMARR_REQUEST_ID],
      },
    ])
  );
}

export function homarrWidget(host, path, name, description, template, options = {}, actions = {}) {
  return {
    $schema: "homarr-custom-widget-v2",
    name,
    description,
    iconUrl: WIDGET_ICON,
    sources: {
      default: {
        name: "JellyGlance",
        baseUrl: normalizeWidgetHost(host),
        auth: { type: "apiKeyHeader", name: "x-api-token" },
      },
    },
    requests: {
      [HOMARR_REQUEST_ID]: {
        source: "default",
        kind: "query",
        method: "GET",
        path,
        trigger: "load",
        auth: "inherit",
        permission: "view",
        cacheSeconds: 30,
      },
      ...homarrActionRequests(actions),
    },
    options,
    template: homarrTemplate(template),
  };
}

export function homarrFromPack(host, widget) {
  return homarrWidget(host, widget.homarrPath || widget.path, widget.name, widget.description, widget.jsx, widget.homarrOptions, widget.homarrActions);
}

export function homarrSnapshotWidget(host) {
  return homarrFromPack(host, WIDGET_PACK.find((widget) => widget.id === "overview"));
}

export function homarrStatusWidget(host) {
  return homarrFromPack(host, WIDGET_PACK.find((widget) => widget.id === "health"));
}

export function homarrLibrariesWidget(host) {
  return homarrFromPack(host, WIDGET_PACK.find((widget) => widget.id === "libraries"));
}

export function homarrSessionsWidget(host) {
  return homarrFromPack(host, WIDGET_PACK.find((widget) => widget.id === "sessions"));
}

export function homarrDownloadsWidget(host) {
  return homarrFromPack(host, WIDGET_PACK.find((widget) => widget.id === "downloads"));
}

function mappingYaml(mapping) {
  const extra = mapping.additionalField
    ? `
          additionalField:
            field: ${mapping.additionalField.field}
            format: ${mapping.additionalField.format}
            color: ${mapping.additionalField.color}`
    : "";
  const remap = Array.isArray(mapping.remap)
    ? `
          remap:
${mapping.remap
  .map((row) =>
    row.any
      ? `            - any: true
              to: ${row.to}`
      : `            - value: ${row.value}
              to: ${row.to}`
  )
  .join("\n")}`
    : "";
  return `        - field: ${mapping.field}
          label: ${mapping.label}
          format: ${mapping.format}${remap}${extra}`;
}

export function homepageYaml(host, key = "YOUR_JELLYGLANCE_API_KEY") {
  const base = normalizeWidgetHost(host);
  return `${WIDGET_PACK.filter((widget) => widget.id !== "item").map((widget) => {
    const mappings = (widget.homepage?.mappings || []).map(mappingYaml).join("\n");
    return `- ${widget.homepage.service}:
    icon: ${WIDGET_ICON}
    href: ${base}
    description: ${widget.homepage.description}
    widget:
      type: customapi
      url: ${widgetEndpoint(host, widget.path)}
      refreshInterval: 60000
      display: list
      headers:
        x-api-token: ${key}
      mappings:
${mappings}`;
  }).join("\n\n")}
`;
}

export function widgetCurl(host, key = "YOUR_JELLYGLANCE_API_KEY") {
  return `curl -sS -H "x-api-token: ${key}" ${widgetEndpoint(host, "/api/widgets/homepage")}`;
}

export function prettyJson(value) {
  return `${JSON.stringify(value, null, 2)}\n`;
}

export function downloadTextFile(filename, content, mime = "application/json") {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

export function widgetExportFiles(host, key) {
  const widgets = WIDGET_PACK.map((widget) => ({
    id: widget.id,
    group: widget.group,
    kicker: widget.group,
    tone: widget.tone,
    kind: "JSON",
    title: widget.title,
    detail: widget.detail,
    filename: widget.filename,
    mime: "application/json",
    wide: false,
    body: prettyJson(homarrFromPack(host, widget)),
  }));
  return [
    ...widgets,
    {
      id: "homepage",
      group: "Kit",
      kicker: "Homepage",
      tone: "blue",
      kind: "YAML",
      title: "Homepage YAML",
      detail: `${WIDGET_PACK.filter((widget) => widget.id !== "item").length} customapi services, with the selected key in each x-api-token header.`,
      filename: "jellyglance-homepage.yaml",
      mime: "text/yaml",
      wide: true,
      body: homepageYaml(host, key),
    },
    {
      id: "curl",
      group: "Kit",
      kicker: "CLI",
      tone: "orange",
      kind: "SH",
      title: "curl",
      detail: "Same overview snapshot Homarr and Homepage can poll.",
      filename: "jellyglance-widget.sh",
      mime: "text/plain",
      wide: true,
      body: `${widgetCurl(host, key)}\n`,
    },
  ];
}
