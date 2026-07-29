import { EmbedBuilder } from "discord.js";

export type TemplateId =
  | "download.progress"
  | "download.result"
  | "download.status";

export type RuntimeStateMap = {
  "download.progress": {
    mention?: string;
    jobId: string;
    stage: "queued" | "processing" | "still_processing";
    done?: number;
    total?: number;
    failed?: number;
  };
  "download.result": {
    mention?: string;
    jobId: string;
    status: "ready" | "failed";
    resultUrl?: string;
    collectionUrl?: string;
    zipUrl?: string;
    uploadedToDiscord?: boolean;
    resultExpiresAt?: string;
    qualityText?: string;
    error?: string;
    failedItemsText?: string;
  };
  "download.status": {
    jobId: string;
    status: string;
    done: number;
    total: number;
    failed: number;
    resultUrl?: string;
    collectionUrl?: string;
    zipUrl?: string;
    resultExpiresAt?: string;
    qualityText?: string;
    error?: string;
    failedItemsText?: string;
  };
};

export type RuntimeRender<T extends TemplateId = TemplateId> = {
  content?: string;
  embeds?: any[];
  components?: any[];
  files?: Array<{ attachment: Buffer; name: string }>;
};

export type RuntimeSession<T extends TemplateId = TemplateId> = {
  key: string;
  templateId: T;
  state: RuntimeStateMap[T];
  ownerId?: string;
  visibility?: "ephemeral" | "public";
  lastRenderHash?: string;
  expiresAt: number;
};

const CONTENT_MAX = 1900;
const FIELD_VALUE_MAX = 1024;
const DEFAULT_TTL_MS = 2 * 60 * 60 * 1000;

function clampText(input: string, max = CONTENT_MAX) {
  if (input.length <= max) return input;
  return `${input.slice(0, max)}\n...truncated`;
}

function clampFieldValue(input: string) {
  if (input.length <= FIELD_VALUE_MAX) return input;
  return `${input.slice(0, FIELD_VALUE_MAX - 14)}...truncated`;
}

export function formatDiscordTimestamp(input: string) {
  const trimmed = input.trim();
  if (/^<t:\d+:[tTdDfFR]>$/.test(trimmed)) return trimmed;

  const parsedMs = /^\d+$/.test(trimmed)
    ? (trimmed.length <= 10 ? Number.parseInt(trimmed, 10) * 1000 : Number.parseInt(trimmed, 10))
    : Date.parse(trimmed);
  if (!Number.isFinite(parsedMs)) return input;

  return `<t:${Math.floor(parsedMs / 1000)}:f>`;
}

export function formatFailedItemsText(items: Array<{ trackId?: string; title?: string; error?: string }>, maxItems = 5) {
  const failed = items.filter((item) => item.error && item.error.trim().length > 0);
  if (failed.length === 0) return "";

  const lines = failed.slice(0, maxItems).map((item, index) => {
    const label = item.title?.trim() || item.trackId || "unknown-track";
    const reason = (item.error ?? "unknown error").replace(/\s+/g, " ").trim();
    const shortReason = reason.length > 180 ? `${reason.slice(0, 180)}...` : reason;
    return `${index + 1}. ${label}: ${shortReason}`;
  });
  const remainder = failed.length > maxItems ? `\n...and ${failed.length - maxItems} more failed track(s)` : "";
  return `Failed tracks:\n${lines.join("\n")}${remainder}`;
}

export function renderMessage<T extends TemplateId>(
  templateId: T,
  state: RuntimeStateMap[T]
): RuntimeRender<T> {
  switch (templateId) {
    case "download.progress": {
      const payload = state as RuntimeStateMap["download.progress"];
      const prefix = payload.mention ? `${payload.mention} ` : "";
      const statusText = payload.stage === "queued"
        ? "queued"
        : payload.stage === "processing"
          ? `processing (${payload.done ?? 0}/${payload.total ?? 1}, failed ${payload.failed ?? 0})`
          : "still processing. Check again later.";
      const embed = new EmbedBuilder()
        .setTitle(`Download Job ${payload.jobId}`)
        .setDescription(statusText);
      return {
        content: clampText(`${prefix}Download update`),
        embeds: [embed]
      };
    }
    case "download.result": {
      const payload = state as RuntimeStateMap["download.result"];
      const prefix = payload.mention ? `${payload.mention} ` : "";
      if (payload.status === "failed") {
        const embed = new EmbedBuilder()
          .setTitle(`Download Job ${payload.jobId}`)
          .setDescription("failed")
          .addFields({ name: "Error", value: clampFieldValue(payload.error ?? "Unknown error") });
        return { content: clampText(`${prefix}Download failed`), embeds: [embed] };
      }

      const lines = payload.uploadedToDiscord
        ? ["Uploaded to Discord"]
        : [
            payload.zipUrl
              ? `Zip: ${payload.zipUrl}`
              : payload.collectionUrl && payload.resultUrl === payload.collectionUrl
                ? undefined
                : payload.resultUrl,
            payload.collectionUrl ? `Files: ${payload.collectionUrl}` : undefined
          ].filter((value): value is string => Boolean(value));
      if (lines.length === 0) lines.push("(no result url)");
      if (!payload.uploadedToDiscord && payload.resultExpiresAt) lines.push(`Expires: ${formatDiscordTimestamp(payload.resultExpiresAt)}`);
      if (payload.qualityText) lines.push(`Quality: ${payload.qualityText}`);
      if (payload.failedItemsText) lines.push(payload.failedItemsText);
      const embed = new EmbedBuilder()
        .setTitle(`Download Job ${payload.jobId}`)
        .setDescription("ready")
        .addFields({ name: "Result", value: clampFieldValue(lines.join("\n")) });
      return {
        content: clampText(`${prefix}Download ready`),
        embeds: [embed]
      };
    }
    case "download.status": {
      const payload = state as RuntimeStateMap["download.status"];
      const summary = `${payload.status} (${payload.done}/${payload.total}, failed ${payload.failed})`;
      const details = [
        payload.zipUrl ? `Zip: ${payload.zipUrl}` : undefined,
        !payload.zipUrl && payload.resultUrl && payload.resultUrl !== payload.collectionUrl ? payload.resultUrl : undefined,
        payload.collectionUrl ? `Files: ${payload.collectionUrl}` : undefined,
        payload.resultExpiresAt ? `Expires: ${formatDiscordTimestamp(payload.resultExpiresAt)}` : undefined,
        payload.qualityText ? `Quality: ${payload.qualityText}` : undefined,
        payload.error ? `Error: ${payload.error}` : undefined,
        payload.failedItemsText
      ]
        .filter(Boolean)
        .join("\n");
      const embed = new EmbedBuilder()
        .setTitle(`Job ${payload.jobId}`)
        .setDescription(clampFieldValue(summary));
      if (details) {
        embed.addFields({ name: "Details", value: clampFieldValue(details) });
      }
      return { embeds: [embed] };
    }
    default: {
      const _exhaustive: never = templateId;
      return _exhaustive;
    }
  }
}

function hashRender(render: RuntimeRender) {
  return JSON.stringify({
    content: render.content ?? "",
    embeds: (render.embeds ?? []).map((embed) => embed.toJSON()),
    components: (render.components ?? []).map((row) => row.toJSON())
  });
}

export class SessionManager {
  private readonly sessions = new Map<string, RuntimeSession>();

  createOrUpdate<T extends TemplateId>(key: string, templateId: T, state: RuntimeStateMap[T], meta?: { ownerId?: string; visibility?: "ephemeral" | "public"; ttlMs?: number }) {
    const existing = this.sessions.get(key) as RuntimeSession<T> | undefined;
    const next: RuntimeSession<T> = {
      key,
      templateId,
      state,
      ownerId: meta?.ownerId ?? existing?.ownerId,
      visibility: meta?.visibility ?? existing?.visibility,
      lastRenderHash: existing?.lastRenderHash,
      expiresAt: Date.now() + (meta?.ttlMs ?? DEFAULT_TTL_MS)
    };
    this.sessions.set(key, next);
    return next;
  }

  get(key: string) {
    const session = this.sessions.get(key);
    if (!session) return null;
    if (session.expiresAt < Date.now()) {
      this.sessions.delete(key);
      return null;
    }
    return session;
  }

  remove(key: string) {
    this.sessions.delete(key);
  }

  sweep() {
    const now = Date.now();
    for (const [key, session] of this.sessions) {
      if (session.expiresAt < now) this.sessions.delete(key);
    }
  }
}

export class MessageUpdater {
  private readonly queues = new Map<string, Promise<void>>();

  constructor(private readonly sessions: SessionManager) {}

  async updateMessage<T extends TemplateId>(params: {
    key: string;
    templateId: T;
    nextState: RuntimeStateMap[T];
    edit: (render: RuntimeRender<T>) => Promise<void>;
    meta?: { ownerId?: string; visibility?: "ephemeral" | "public"; ttlMs?: number };
    sendFallback?: (message: string) => Promise<void>;
  }) {
    const task = async () => {
      const session = this.sessions.createOrUpdate(params.key, params.templateId, params.nextState, params.meta);
      const render = renderMessage(params.templateId, params.nextState);
      const nextHash = hashRender(render);
      if (session.lastRenderHash === nextHash) return;

      try {
        await params.edit(render);
        session.lastRenderHash = nextHash;
      } catch (error) {
        console.error("Runtime message update failed", {
          key: params.key,
          templateId: params.templateId,
          error: error instanceof Error ? error.message : String(error)
        });
        if (params.sendFallback) {
          await params.sendFallback(clampText(`Update failed for ${params.templateId}`));
        }
      }
    };

    const previous = this.queues.get(params.key) ?? Promise.resolve();
    const queued = previous.then(task).finally(() => {
      if (this.queues.get(params.key) === queued) this.queues.delete(params.key);
    });
    this.queues.set(params.key, queued);
    await queued;
  }
}
