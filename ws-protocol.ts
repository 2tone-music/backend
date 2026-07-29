

export const GATEWAY_PROTOCOL_VERSION = 1;

export const GATEWAY_CLOSE_CODES = {"normal":1000,"policy":1008,"heartbeatTimeout":4000} as const;

export const GATEWAY_CLOSE_REASONS = {"clientDisconnect":"Client disconnect","unauthorized":"Unauthorized","sessionExpired":"Session expired","sessionRevoked":"Session revoked","banned":"User banned","heartbeatTimeout":"Heartbeat timeout"} as const;

export interface GatewayClientMessage {
  op: "ping";
}

export type GatewayServerMessage =
  | {
      op: "hello";
      protocolVersion: number;
      userId: number;
      heartbeatIntervalMs: number;
    }
  | {
      op: "pong";
    }
  | {
      op: "playback.audioMetadata.updated";
      provider: "tidal" | "soundcloud" | "youtube";
      leaseToken: string;
      trackId: string;
      metadata: {
        state: "idle" | "probing" | "ready" | "unavailable";
        codec?: string;
        format?: string;
        quality?: string;
        bitRateKbps?: number;
        sampleRateHz?: number;
        bitsPerSample?: number;
        channels?: number;
        source?: "flac-streaminfo" | "adts" | "mp4-sample-entry" | "yt-dlp" | "soundcloud-transcoding";
        probedAt?: string;
        message?: string;
      };
    };
