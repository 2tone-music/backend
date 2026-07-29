import { t } from "elysia";

export const GATEWAY_PROTOCOL_VERSION = 1;
export const GATEWAY_HEARTBEAT_INTERVAL_MS = 30_000;

export const GATEWAY_CLOSE_CODES = {
  normal: 1000,
  policy: 1008,
  heartbeatTimeout: 4000
} as const;

export const GATEWAY_CLOSE_REASONS = {
  clientDisconnect: "Client disconnect",
  unauthorized: "Unauthorized",
  sessionExpired: "Session expired",
  sessionRevoked: "Session revoked",
  banned: "User banned",
  heartbeatTimeout: "Heartbeat timeout"
} as const;

export const gatewayClientMessage = t.Union([
  t.Object({
    op: t.Literal("ping")
  })
]);

const playbackAudioMetadata = t.Object({
  state: t.UnionEnum(["idle", "probing", "ready", "unavailable"]),
  codec: t.Optional(t.String()),
  format: t.Optional(t.String()),
  quality: t.Optional(t.String()),
  bitRateKbps: t.Optional(t.Number()),
  sampleRateHz: t.Optional(t.Number()),
  bitsPerSample: t.Optional(t.Number()),
  channels: t.Optional(t.Number()),
  source: t.Optional(t.UnionEnum(["flac-streaminfo", "adts", "mp4-sample-entry", "yt-dlp", "soundcloud-transcoding"])),
  probedAt: t.Optional(t.String()),
  message: t.Optional(t.String())
});

export const gatewayServerMessage = t.Union([
  t.Object({
    op: t.Literal("hello"),
    protocolVersion: t.Number(),
    userId: t.Number(),
    heartbeatIntervalMs: t.Number()
  }),
  t.Object({
    op: t.Literal("pong")
  }),
  t.Object({
    op: t.Literal("playback.audioMetadata.updated"),
    provider: t.UnionEnum(["tidal", "soundcloud", "youtube"]),
    leaseToken: t.String(),
    trackId: t.String(),
    metadata: playbackAudioMetadata
  })
]);

export type GatewayClientMessage = typeof gatewayClientMessage.static;
export type GatewayServerMessage = typeof gatewayServerMessage.static;
