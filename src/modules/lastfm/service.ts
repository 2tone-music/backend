import { lastfmConfig } from "../../config";
import { logger } from "../../lib/logger";
import type { LastfmRepository } from "./repository";

type LastfmSessionResponse = {
  session?: { name: string; key: string; subscriber?: number };
  error?: number;
  message?: string;
};

type LastfmUserInfoResponse = {
  user?: { image?: Array<{ "#text": string; size: string }> };
};

function md5(value: string) {
  return new Bun.CryptoHasher("md5").update(value).digest("hex");
}

function randomToken(bytes = 16) {
  return crypto.getRandomValues(new Uint8Array(bytes)).toHex();
}

type LinkState = {
  userId: number;
  redirectPath?: string;
  createdAt: number;
};

const STATE_TTL_MS = 10 * 60 * 1000;

export class LastfmService {
  private linkState = new Map<string, LinkState>();
  private lastScrobble = new Map<number, string>();

  constructor(private readonly repository: LastfmRepository) {}

  get configured() {
    return Boolean(lastfmConfig.apiKey && lastfmConfig.sharedSecret);
  }

  beginLink(userId: number, redirectPath?: string) {
    if (!this.configured) {
      throw new Error("Last.fm integration is not configured");
    }

    const state = randomToken();
    this.linkState.set(state, { userId, redirectPath, createdAt: Date.now() });
    this.pruneState();

    const cb = `${lastfmConfig.callbackUrl}?state=${encodeURIComponent(state)}`;
    const url = new URL(lastfmConfig.authUrl);
    url.searchParams.set("api_key", lastfmConfig.apiKey);
    url.searchParams.set("cb", cb);

    return { url: url.toString() };
  }

  async completeLink(input: { token: string; state: string }) {
    const stateData = this.linkState.get(input.state);
    this.linkState.delete(input.state);
    if (!stateData || Date.now() - stateData.createdAt > STATE_TTL_MS) {
      throw new Error("Invalid or expired Last.fm link state");
    }

    const session = await this.fetchSession(input.token);
    const avatarUrl = await this.fetchAvatar(session.name);

    await this.repository.upsertLastfmIdentity(stateData.userId, {
      lastfmUserId: session.name,
      username: session.name,
      avatarUrl,
      sessionKey: session.key
    });

    return { redirectPath: stateData.redirectPath };
  }

  async unlink(userId: number) {
    await this.repository.deleteLastfmIdentity(userId);
    return { success: true };
  }

  async getStatus(userId: number) {
    const identity = await this.repository.getLastfmIdentity(userId);
    if (!identity) {
      return { linked: false as const };
    }

    return {
      linked: true as const,
      username: identity.username,
      avatarUrl: identity.avatarUrl,
      linkedAt: identity.linkedAt
    };
  }

  async setScrobbleEachRepeat(userId: number, enabled: boolean) {
    return { scrobbleEachRepeat: await this.repository.setScrobbleEachRepeat(userId, enabled) };
  }

  async updateNowPlaying(userId: number, input: {
    artist: string;
    track: string;
    album?: string;
    durationSec?: number;
  }) {
    return this.send(userId, "track.updateNowPlaying", input);
  }

  async scrobble(userId: number, input: {
    artist: string;
    track: string;
    album?: string;
    durationSec?: number;
    timestamp: number;
  }) {
    const signature = `${input.artist}\n${input.track}\n${input.timestamp}`;
    if (this.lastScrobble.get(userId) === signature) {
      return { ok: true as const, reason: "duplicate" as const };
    }

    const result = await this.send(userId, "track.scrobble", {
      ...input,
      timestamp: String(input.timestamp)
    });

    if (result.ok) {
      this.lastScrobble.set(userId, signature);
    }

    return result;
  }

  private async send(userId: number, method: string, input: {
    artist: string;
    track: string;
    album?: string;
    durationSec?: number;
    timestamp?: string;
  }) {
    const identity = await this.repository.getLastfmIdentity(userId);
    if (!identity?.sessionKey) {
      return { ok: false as const, reason: "not_linked" as const };
    }

    const params: Record<string, string> = {
      method,
      api_key: lastfmConfig.apiKey,
      sk: identity.sessionKey,
      artist: input.artist,
      track: input.track
    };
    if (input.album) params.album = input.album;
    if (input.durationSec && input.durationSec > 0) params.duration = String(Math.round(input.durationSec));
    if (input.timestamp) params.timestamp = input.timestamp;

    try {
      await this.post(params);
      return { ok: true as const };
    } catch (error) {
      logger.warn("Last.fm scrobble request failed", { method, error: String(error) });
      return { ok: false as const, reason: "upstream_error" as const };
    }
  }

  private async post(params: Record<string, string>) {
    const body = new URLSearchParams({
      ...params,
      api_sig: this.sign(params),
      format: "json"
    });

    const response = await fetch(lastfmConfig.apiBaseUrl, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body
    });
    const json = await response.json().catch(() => null) as { error?: number; message?: string } | null;
    if (!response.ok || json?.error) {
      throw new Error(json?.message ? `Last.fm: ${json.message}` : `Last.fm request failed: ${response.status}`);
    }
  }

  private sign(params: Record<string, string>) {
    const base = Object.keys(params)
      .sort()
      .map((key) => `${key}${params[key]}`)
      .join("");
    return md5(`${base}${lastfmConfig.sharedSecret}`);
  }

  private async fetchSession(token: string) {
    const params: Record<string, string> = {
      method: "auth.getSession",
      api_key: lastfmConfig.apiKey,
      token
    };
    const query = new URLSearchParams({
      ...params,
      api_sig: this.sign(params),
      format: "json"
    });

    const response = await fetch(`${lastfmConfig.apiBaseUrl}?${query.toString()}`);
    const body = await response.json().catch(() => null) as LastfmSessionResponse | null;
    if (!response.ok || !body?.session?.key) {
      throw new Error(body?.message ? `Last.fm: ${body.message}` : "Failed to obtain Last.fm session");
    }

    return body.session;
  }

  private async fetchAvatar(username: string): Promise<string | null> {
    try {
      const query = new URLSearchParams({
        method: "user.getInfo",
        user: username,
        api_key: lastfmConfig.apiKey,
        format: "json"
      });
      const response = await fetch(`${lastfmConfig.apiBaseUrl}?${query.toString()}`);
      if (!response.ok) return null;
      const body = await response.json() as LastfmUserInfoResponse;
      const images = body.user?.image ?? [];
      const largest = images[images.length - 1]?.["#text"]?.trim();
      return largest || null;
    } catch (error) {
      logger.warn("Failed to fetch Last.fm avatar", { username, error: String(error) });
      return null;
    }
  }

  private pruneState() {
    const now = Date.now();
    for (const [key, value] of this.linkState) {
      if (now - value.createdAt > STATE_TTL_MS) {
        this.linkState.delete(key);
      }
    }
  }
}
