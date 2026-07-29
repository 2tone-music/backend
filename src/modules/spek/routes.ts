import Elysia, { status } from "elysia";
import type { AppSingleton } from "../../core/app-types";
import { requireSession } from "../auth";
import { requireBotUser } from "../auth/bot-auth";
import type { SpekService } from "./service";

const BOT_SPEK_MAX_BYTES = 50 * 1024 * 1024;
const USER_SPEK_MAX_BYTES = 100 * 1024 * 1024;

type SpekRenderResult = Awaited<ReturnType<SpekService["renderSpectrogram"]>>;

function readSpekOptions(headers: Headers) {
  return {
    showLegend: (headers.get("x-spek-legend") ?? "1") !== "0",
    quality: headers.get("x-spek-quality") === "high" ? "high" as const : "standard" as const
  };
}

function setSpekResponseHeaders(set: { headers: Record<string, string | number> }, result: SpekRenderResult) {
  set.headers["content-type"] = "image/png";
  set.headers["cache-control"] = "no-store";
  set.headers["x-content-type-options"] = "nosniff";
  set.headers["x-spek-render-mode"] = result.renderMode;
  if (result.metadata.codec) set.headers["x-audio-codec"] = result.metadata.codec;
  if (result.metadata.title) set.headers["x-audio-title"] = result.metadata.title;
  if (result.metadata.artist) set.headers["x-audio-artist"] = result.metadata.artist;
  if (result.metadata.albumArtist) set.headers["x-audio-album-artist"] = result.metadata.albumArtist;
  if (result.metadata.album) set.headers["x-audio-album"] = result.metadata.album;
  if (result.metadata.codecLongName) set.headers["x-audio-codec-long"] = result.metadata.codecLongName;
  if (result.metadata.codecProfile) set.headers["x-audio-codec-profile"] = result.metadata.codecProfile;
  if (result.metadata.codecTag) set.headers["x-audio-codec-tag"] = result.metadata.codecTag;
  if (result.metadata.sampleFormat) set.headers["x-audio-sample-format"] = result.metadata.sampleFormat;
  if (result.metadata.sampleRateHz) set.headers["x-audio-sample-rate-hz"] = String(result.metadata.sampleRateHz);
  if (result.metadata.bitsPerSample) set.headers["x-audio-bits-per-sample"] = String(result.metadata.bitsPerSample);
  if (result.metadata.bitDepthSource) set.headers["x-audio-bit-depth-source"] = result.metadata.bitDepthSource;
  if (result.metadata.streamBitRateKbps) set.headers["x-audio-stream-bitrate-kbps"] = String(result.metadata.streamBitRateKbps);
  if (result.metadata.bitRateKbps) set.headers["x-audio-bitrate-kbps"] = String(result.metadata.bitRateKbps);
  if (result.metadata.channels) set.headers["x-audio-channels"] = String(result.metadata.channels);
  if (result.metadata.channelLayout) set.headers["x-audio-channel-layout"] = result.metadata.channelLayout;
  if (typeof result.metadata.durationContainerSeconds === "number") set.headers["x-audio-container-duration-seconds"] = result.metadata.durationContainerSeconds.toFixed(2);
  if (typeof result.metadata.durationSeconds === "number") set.headers["x-audio-duration-seconds"] = result.metadata.durationSeconds.toFixed(2);
  if (result.metadata.formatName) set.headers["x-audio-format-name"] = result.metadata.formatName;
  if (result.metadata.formatLongName) set.headers["x-audio-format-long"] = result.metadata.formatLongName;
  if (typeof result.metadata.fileSizeBytes === "number") set.headers["x-audio-file-size-bytes"] = String(result.metadata.fileSizeBytes);
}

function mapSpekError(error: unknown) {
  const message = error instanceof Error ? error.message : "Unable to render spectrogram";
  if (message.toLowerCase().includes("only audio") || message.toLowerCase().includes("audio-only")) {
    return status(415, { detail: message });
  }
  if (message.toLowerCase().includes("too large")) {
    return status(413, { detail: message });
  }
  return status(400, { detail: message });
}

function checkContentLength(headers: Headers, maxBytes: number) {
  const contentLength = Number.parseInt(headers.get("content-length") ?? "", 10);
  if (Number.isFinite(contentLength) && contentLength > maxBytes) {
    return status(413, { detail: "File too large" });
  }
  return null;
}

async function readRawUpload(request: Request) {
  const mimeType = request.headers.get("content-type") ?? "";
  const fileName = request.headers.get("x-file-name") ?? "upload";
  const body = new Uint8Array(await request.arrayBuffer());
  return { body, mimeType, fileName };
}

function isFileUpload(value: unknown): value is File {
  return typeof File !== "undefined" && value instanceof File;
}

async function readUserUpload(request: Request) {
  const contentType = request.headers.get("content-type") ?? "";
  if (!contentType.toLowerCase().startsWith("multipart/form-data")) {
    return readRawUpload(request);
  }

  const form = await request.formData();
  const field = form.get("file") ?? [...form.values()].find(isFileUpload);
  if (!isFileUpload(field)) {
    throw new Error("Missing file upload");
  }

  return {
    body: new Uint8Array(await field.arrayBuffer()),
    mimeType: field.type,
    fileName: field.name || "upload"
  };
}

export const spekRoutes = new Elysia<"/spek", AppSingleton>({ prefix: "/spek", normalize: "exactMirror" })
  .post("/bot/render", async ({ request, services, set }) => {
    const botAuth = await requireBotUser(services.authService, request.headers);
    if (botAuth.error) return botAuth.error;

    const lengthError = checkContentLength(request.headers, BOT_SPEK_MAX_BYTES);
    if (lengthError) return lengthError;

    try {
      const { body, mimeType, fileName } = await readRawUpload(request);
      const options = readSpekOptions(request.headers);
      const result = await services.spekService.renderSpectrogram({
        audioBytes: body,
        mimeType,
        fileName,
        ...options,
        maxBytes: BOT_SPEK_MAX_BYTES
      });

      setSpekResponseHeaders(set, result);
      return result.image;
    } catch (error) {
      return mapSpekError(error);
    }
  })
  .guard(
    {
      beforeHandle: requireSession
    },
    (guarded) =>
      guarded.post("/render", async ({ request, services, set }) => {
        const lengthError = checkContentLength(request.headers, USER_SPEK_MAX_BYTES);
        if (lengthError) return lengthError;

        try {
          const { body, mimeType, fileName } = await readUserUpload(request);
          const options = readSpekOptions(request.headers);
          const result = await services.spekService.renderSpectrogram({
            audioBytes: body,
            mimeType,
            fileName,
            ...options,
            maxBytes: USER_SPEK_MAX_BYTES
          });

          setSpekResponseHeaders(set, result);
          return result.image;
        } catch (error) {
          return mapSpekError(error);
        }
      })
  );
