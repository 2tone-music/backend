import type { FileSink, Subprocess } from "bun";
import type { YouTubeConfig } from "../../config/youtube";
import { logger } from "../../lib/logger";
import { YouTubeApiError } from "./errors";
import type { YtmHelperRequest, YtmHelperResponse } from "./types";

type Pending = {
  resolve: (data: unknown) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
  op: YtmHelperRequest["op"];
};

const REQUEST_TIMEOUT_MS = 15_000;

export class YtMusicHelper {
  private proc: Subprocess<"pipe", "pipe", "inherit"> | null = null;
  private stdin: FileSink | null = null;
  private readonly pending = new Map<string, Pending>();
  private buffer = "";
  private counter = 0;

  constructor(private readonly config: YouTubeConfig) {}

  close() {
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(new YouTubeApiError(503, "ytmusicapi helper was closed"));
    }
    this.pending.clear();
    this.proc?.kill();
    this.proc = null;
    this.stdin = null;
    this.buffer = "";
  }

  async search(query: string, filter: "songs" | "albums" | "artists" | undefined, limit: number) {
    return this.request({ op: "search", args: { query, filter, limit } });
  }

  async getAlbum(browseId: string) {
    return this.request({ op: "get_album", args: { browseId } });
  }

  async getArtist(channelId: string) {
    return this.request({ op: "get_artist", args: { channelId } });
  }

  async getArtistTracks(channelId: string, options?: { cursor?: string; limit?: number }) {
    return this.request({
      op: "get_artist_tracks",
      args: {
        channelId,
        cursor: options?.cursor,
        limit: options?.limit
      }
    });
  }

  async resolveArtistHandle(handle: string) {
    return this.request({ op: "resolve_artist_handle", args: { handle } });
  }

  private request(payload: Omit<YtmHelperRequest, "id">): Promise<unknown> {
    this.ensureStarted();
    const sink = this.stdin;
    if (!sink) {
      return Promise.reject(new YouTubeApiError(502, "ytmusicapi helper is not available"));
    }

    const id = `${Date.now()}-${this.counter++}`;
    const request: YtmHelperRequest = { id, ...payload };

    return new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        logger.warn("ytmusicapi helper request timed out", { id, op: payload.op });
        reject(new YouTubeApiError(504, `ytmusicapi helper timed out for op ${payload.op}`));
      }, REQUEST_TIMEOUT_MS);
      this.pending.set(id, { resolve, reject, timer, op: payload.op });
      sink.write(`${JSON.stringify(request)}\n`);
      sink.flush();
    });
  }

  private ensureStarted() {
    if (this.proc) {
      return;
    }

    const proc = Bun.spawn({
      cmd: [this.config.pythonPath, this.config.ytmusicHelperPath],
      stdin: "pipe",
      stdout: "pipe",
      stderr: "inherit",
      env: {
        ...process.env,
        YT_MUSIC_LANGUAGE: this.config.ytmusicLanguage,
        YT_MUSIC_LOCATION: this.config.ytmusicLocation
      }
    });

    this.proc = proc;
    this.stdin = proc.stdin;
    void this.readLoop(proc);
    void proc.exited.then((code) => {
      logger.warn("ytmusicapi helper exited", { code });
      this.handleExit();
    });
  }

  private async readLoop(proc: Subprocess<"pipe", "pipe", "inherit">) {
    const decoder = new TextDecoder();
    for await (const chunk of proc.stdout as ReadableStream<Uint8Array>) {
      this.buffer += decoder.decode(chunk, { stream: true });
      let newlineIndex = this.buffer.indexOf("\n");
      while (newlineIndex >= 0) {
        const line = this.buffer.slice(0, newlineIndex).trim();
        this.buffer = this.buffer.slice(newlineIndex + 1);
        if (line) {
          this.dispatch(line);
        }
        newlineIndex = this.buffer.indexOf("\n");
      }
    }
  }

  private dispatch(line: string) {
    let message: YtmHelperResponse;
    try {
      message = JSON.parse(line) as YtmHelperResponse;
    } catch {
      logger.warn("ytmusicapi helper emitted non-JSON line", { line: line.slice(0, 200) });
      return;
    }

    const pending = this.pending.get(message.id);
    if (!pending) {
      return;
    }
    this.pending.delete(message.id);
    clearTimeout(pending.timer);

    if (message.ok) {
      pending.resolve(message.data);
    } else {
      logger.warn("ytmusicapi helper request failed", {
        id: message.id,
        op: pending.op,
        error: message.error
      });
      pending.reject(new YouTubeApiError(502, `ytmusicapi error: ${message.error}`));
    }
  }

  private handleExit() {
    this.proc = null;
    this.stdin = null;
    this.buffer = "";
    for (const [, pending] of this.pending) {
      clearTimeout(pending.timer);
      pending.reject(new YouTubeApiError(502, "ytmusicapi helper process exited"));
    }
    this.pending.clear();
  }
}
