const test = require("node:test");
const assert = require("node:assert/strict");
const { sessionDetails, bitrateLabel, qualityLabel, reasonLabel, isPrivateAddress, clock } = require("../classes/session-details");

const episodeSession = {
  Client: "Jellyfin Web",
  ApplicationVersion: "10.10.0",
  RemoteEndPoint: "192.168.0.20",
  PlayState: { PositionTicks: 15 * 60 * 1e7, AudioStreamIndex: 2, SubtitleStreamIndex: 4, PlayMethod: "Transcode" },
  TranscodingInfo: {
    VideoCodec: "h264",
    Width: 1280,
    Height: 720,
    Bitrate: 8_200_000,
    HardwareAccelerationType: "vaapi",
    TranscodeReasons: ["VideoCodecNotSupported", "AudioChannelsNotSupported"],
  },
  NowPlayingItem: {
    Type: "Episode",
    SeriesName: "Criminal Record",
    Name: "Carla",
    ParentIndexNumber: 1,
    IndexNumber: 3,
    RunTimeTicks: 58 * 60 * 1e7,
    MediaStreams: [
      { Type: "Video", Index: 0, Codec: "hevc", Width: 3840, Height: 2160, VideoRangeType: "HDR10" },
      { Type: "Audio", Index: 1, Codec: "aac", Channels: 2, Language: "fre" },
      { Type: "Audio", Index: 2, Codec: "eac3", Channels: 6, ChannelLayout: "5.1", Language: "eng" },
      { Type: "Subtitle", Index: 4, Codec: "subrip", Language: "eng" },
    ],
  },
};

test("episode sessions get a show title, episode code and stream labels", () => {
  const details = sessionDetails(episodeSession);
  assert.equal(details.name, "Criminal Record");
  assert.equal(details.subtitle, "S1 · E3 · Carla");
  assert.equal(details.quality, "4K");
  assert.equal(details.hdr, "HDR10");
  assert.equal(details.videoLabel, "HEVC 4K HDR10");
  assert.equal(details.audioLabel, "EAC3 5.1 ENG");
  assert.equal(details.subtitleLabel, "ENG SRT");
  assert.equal(details.method, "Transcode");
  assert.equal(details.transcoding, true);
  assert.equal(details.streamLabel, "HEVC → H264 720p · HW");
  assert.equal(details.reason, "Video codec not supported");
  assert.equal(details.bitrateLabel, "8.2 Mbps");
  assert.equal(details.positionLabel, "15:00 / 58:00");
  assert.equal(details.location, "LAN");
});

test("direct movie sessions skip transcode details", () => {
  const details = sessionDetails({
    RemoteEndPoint: "81.2.69.160",
    PlayState: { PlayMethod: "DirectPlay", PositionTicks: 0, SubtitleStreamIndex: -1 },
    NowPlayingItem: {
      Type: "Movie",
      Name: "Heat",
      ProductionYear: 1995,
      OfficialRating: "R",
      RunTimeTicks: 2 * 3600 * 1e7,
      MediaStreams: [{ Type: "Video", Index: 0, Codec: "h264", Width: 1920, Height: 800, BitRate: 9_000_000 }],
    },
  });
  assert.equal(details.name, "Heat");
  assert.equal(details.subtitle, "1995 · R");
  assert.equal(details.quality, "1080p");
  assert.equal(details.streamLabel, "Direct play");
  assert.equal(details.reason, "");
  assert.equal(details.subtitleLabel, "");
  assert.equal(details.location, "Remote");
  assert.equal(details.positionLabel, "0:00 / 2:00:00");
});

test("label helpers", () => {
  assert.equal(bitrateLabel(0), "");
  assert.equal(bitrateLabel(640_000), "640 kbps");
  assert.equal(bitrateLabel(24_000_000), "24 Mbps");
  assert.equal(qualityLabel(576, 720), "SD");
  assert.equal(reasonLabel("ContainerBitrateExceedsLimit"), "Container bitrate exceeds limit");
  assert.equal(isPrivateAddress("::ffff:10.0.0.4"), true);
  assert.equal(isPrivateAddress("172.32.0.1"), false);
  assert.equal(clock(3725 * 1e7), "1:02:05");
  assert.deepEqual(sessionDetails({}).name, "Playback");
});
