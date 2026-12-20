// Readable stream details for a live Jellyfin/Emby session, used by the Now playing widget.
// Everything here is a short label: the widget shows it as is.

const TICKS_PER_SECOND = 1e7;

function upper(value) {
  return String(value || "").toUpperCase();
}

function clock(ticks) {
  const total = Math.max(0, Math.floor(Number(ticks || 0) / TICKS_PER_SECOND));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = String(total % 60).padStart(2, "0");
  return hours ? `${hours}:${String(minutes).padStart(2, "0")}:${seconds}` : `${minutes}:${seconds}`;
}

function bitrateLabel(bitsPerSecond) {
  const value = Number(bitsPerSecond || 0);
  if (!value) return "";
  if (value >= 1e6) return `${(value / 1e6).toFixed(value >= 1e7 ? 0 : 1)} Mbps`;
  return `${Math.round(value / 1e3)} kbps`;
}

function qualityLabel(height, width) {
  const h = Number(height || 0);
  const w = Number(width || 0);
  if (!h && !w) return "";
  if (w >= 3200 || h >= 2000) return "4K";
  if (w >= 1800 || h >= 1000) return "1080p";
  if (w >= 1200 || h >= 700) return "720p";
  return "SD";
}

function channelLabel(channels, layout) {
  const count = Number(channels || 0);
  if (layout && /\d\.\d/.test(layout)) return layout.match(/\d\.\d/)[0];
  if (count === 1) return "Mono";
  if (count === 2) return "Stereo";
  if (count === 6) return "5.1";
  if (count === 8) return "7.1";
  return count ? `${count}ch` : "";
}

// Media streams carry their own Index, which is not always their position in the array.
function streamAt(streams, index) {
  if (index === undefined || index === null || Number(index) < 0) return null;
  return streams.find((stream) => Number(stream.Index) === Number(index)) || null;
}

// "VideoCodecNotSupported" -> "Video codec not supported"
function reasonLabel(reason) {
  const words = String(reason || "")
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .trim()
    .toLowerCase();
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : "";
}

function transcodeReasons(info = {}) {
  const raw = info.TranscodeReasons;
  const list = Array.isArray(raw) ? raw : typeof raw === "string" ? raw.split(",") : [];
  return list.map((reason) => reasonLabel(reason.trim())).filter(Boolean);
}

function isPrivateAddress(address) {
  const host = String(address || "")
    .replace(/^\[|\]$/g, "")
    .replace(/^::ffff:/i, "");
  return (
    /^(10\.|127\.|192\.168\.|169\.254\.)/.test(host) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(host) ||
    /^(::1$|fc|fd|fe80)/i.test(host)
  );
}

function playMethod(session = {}) {
  const method = String(session.PlayState?.PlayMethod || session.PlayMethod || "");
  if (/transcode/i.test(method)) return "Transcode";
  if (/directstream/i.test(method)) return "Direct stream";
  if (/direct/i.test(method)) return "Direct play";
  if (session.TranscodingInfo) return session.TranscodingInfo.IsVideoDirect === false ? "Transcode" : "Direct stream";
  return "Direct play";
}

function sessionDetails(session = {}) {
  const item = session.NowPlayingItem || {};
  const state = session.PlayState || {};
  const info = session.TranscodingInfo || null;
  const streams = Array.isArray(item.MediaStreams) ? item.MediaStreams : [];
  const video = streams.find((stream) => stream.Type === "Video") || null;
  const audio = streamAt(streams, state.AudioStreamIndex) || streams.find((stream) => stream.Type === "Audio" && stream.IsDefault) || streams.find((stream) => stream.Type === "Audio") || null;
  const subtitle = streamAt(streams, state.SubtitleStreamIndex);
  const method = playMethod(session);
  const transcoding = method === "Transcode";

  const isEpisode = item.Type === "Episode" && item.SeriesName;
  const season = Number(item.ParentIndexNumber);
  const episode = Number(item.IndexNumber);
  const episodeCode =
    isEpisode && Number.isFinite(season) && Number.isFinite(episode) ? `S${season} · E${episode}` : "";
  const name = isEpisode ? item.SeriesName : item.Name || session.NowPlayingItemName || "Playback";
  const subtitleLine = isEpisode
    ? [episodeCode, item.Name].filter(Boolean).join(" · ")
    : [item.ProductionYear, item.OfficialRating, item.Type === "Audio" ? item.AlbumArtist || item.Album : ""].filter(Boolean).join(" · ");

  const quality = qualityLabel(video?.Height, video?.Width);
  const hdr = video?.VideoRangeType && !/^sdr$/i.test(video.VideoRangeType) ? video.VideoRangeType.replace(/^DOVI/i, "DV") : "";
  const sourceVideo = [upper(video?.Codec), quality, hdr].filter(Boolean).join(" ");
  const audioLabel = audio
    ? [upper(audio.Codec), channelLabel(audio.Channels, audio.ChannelLayout), audio.Language ? upper(audio.Language) : ""].filter(Boolean).join(" ")
    : "";
  const subtitleLabel = subtitle
    ? [subtitle.Language ? upper(subtitle.Language) : subtitle.Title || "", upper(subtitle.Codec).replace("SUBRIP", "SRT")].filter(Boolean).join(" ") || "On"
    : "";

  let streamLabel = method;
  if (transcoding && info) {
    const target = [upper(info.VideoCodec), qualityLabel(info.Height, info.Width)].filter(Boolean).join(" ");
    const from = upper(video?.Codec);
    streamLabel = [from && target ? `${from} → ${target}` : target || "Transcode", info.HardwareAccelerationType ? "HW" : ""].filter(Boolean).join(" · ");
  }

  const bitrate = Number(info?.Bitrate || 0) || Number(item.Bitrate || 0) || Number(video?.BitRate || 0) + Number(audio?.BitRate || 0);
  const runtime = Number(item.RunTimeTicks || 0);
  const position = Number(state.PositionTicks || 0);

  return {
    name,
    subtitle: subtitleLine,
    episodeCode,
    year: item.ProductionYear || "",
    quality,
    hdr,
    videoLabel: sourceVideo,
    audioLabel,
    subtitleLabel,
    method,
    transcoding,
    hardware: Boolean(info?.HardwareAccelerationType),
    streamLabel,
    reason: transcoding ? transcodeReasons(info || {})[0] || "" : "",
    bitrate,
    bitrateLabel: bitrateLabel(bitrate),
    positionLabel: runtime ? `${clock(Math.min(position, runtime))} / ${clock(runtime)}` : position ? clock(position) : "",
    location: session.RemoteEndPoint ? (isPrivateAddress(session.RemoteEndPoint) ? "LAN" : "Remote") : "",
    app: [session.Client, session.ApplicationVersion].filter(Boolean).join(" "),
  };
}

module.exports = { sessionDetails, bitrateLabel, qualityLabel, reasonLabel, isPrivateAddress, clock };
