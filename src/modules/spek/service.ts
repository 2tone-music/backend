import { access, mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { runtimeConfig } from "../../config";

type Quality = "standard" | "high";

type RenderMode = "spek";
const FFMPEG_TIMEOUT_MS = 45_000;
const FFPROBE_TIMEOUT_MS = 15_000;

type QualityProfile = {
  width: number;
  height: number;
  titleSize: number;
  subSize: number;
  labelSize: number;
};

type NormalizedRenderOptions = {
  quality: Quality;
  profile: QualityProfile;
  dynamicRangeDb: number;
  gain: number;
  startHz: number;
  stopHz: number;
  saturation: number;
  showLegend: boolean;
};

type SpekOverlayLabel = {
  text: string;
  x: number | string;
  y: number | string;
  size: number;
  align?: "right";
};

const SPEK_FFT_BITS = 11;
const SPEK_WINDOW_SIZE = 1 << SPEK_FFT_BITS;
const SPEK_BANDS = (1 << (SPEK_FFT_BITS - 1)) + 1;
const SPEK_LOWER_DB = -120;
const SPEK_UPPER_DB = 0;
const SPEK_DYNAMIC_RANGE_DB = SPEK_UPPER_DB - SPEK_LOWER_DB;
const SPEK_LPAD = 60;
const SPEK_TPAD = 60;
const SPEK_RPAD = 90;
const SPEK_BPAD = 40;
const SPEK_RULER = 10;

export function getQualityProfile(quality: Quality): QualityProfile {
  if (quality === "high") {
    return {
      width: 1200,
      height: 675,
      titleSize: 15,
      subSize: 13,
      labelSize: 12
    };
  }
  return {
    width: 960,
    height: 540,
    titleSize: 13,
    subSize: 11,
    labelSize: 10
  };
}

export function normalizeRenderOptions(input: {
  quality?: Quality;
  showLegend?: boolean;
  nyquistHz: number;
}): NormalizedRenderOptions {
  const quality = input.quality ?? "standard";
  const profile = getQualityProfile(quality);
  const safeNyquist = Math.max(1, Math.floor(input.nyquistHz));
  const displayDefaultStopHz = safeNyquist >= 22000 ? Math.floor(safeNyquist / 1000) * 1000 : safeNyquist;
  const showLegend = input.showLegend !== false;

  return {
    quality,
    profile,
    dynamicRangeDb: SPEK_DYNAMIC_RANGE_DB,
    gain: 0,
    startHz: 0,
    stopHz: displayDefaultStopHz,
    saturation: 1,
    showLegend
  };
}

export function isEffectivelyEmptyGrayBuffer(data: Uint8Array, blackThreshold = 8, emptyRatioThreshold = 0.995) {
  if (data.byteLength === 0) return true;
  let nearBlack = 0;
  for (const value of data) {
    if (value <= blackThreshold) nearBlack++;
  }
  return nearBlack / data.byteLength >= emptyRatioThreshold;
}

export function spekSoxPalette(level: number) {
  const clamped = Math.max(0, Math.min(1, level));
  let r = 0;
  if (clamped >= 0.13 && clamped < 0.73) {
    r = Math.sin(((clamped - 0.13) / 0.60) * Math.PI / 2.0);
  } else if (clamped >= 0.73) {
    r = 1;
  }

  let g = 0;
  if (clamped >= 0.6 && clamped < 0.91) {
    g = Math.sin(((clamped - 0.6) / 0.31) * Math.PI / 2.0);
  } else if (clamped >= 0.91) {
    g = 1;
  }

  let b = 0;
  if (clamped < 0.60) {
    b = 0.5 * Math.sin((clamped / 0.6) * Math.PI);
  } else if (clamped >= 0.78) {
    b = (clamped - 0.78) / 0.22;
  }

  return [
    Math.round(r * 255),
    Math.round(g * 255),
    Math.round(b * 255)
  ] as const;
}

function clampDb(value: number) {
  return Math.min(SPEK_UPPER_DB, Math.max(SPEK_LOWER_DB, Number.isFinite(value) ? value : SPEK_LOWER_DB));
}

function dbToLevel(value: number) {
  return (clampDb(value) - SPEK_LOWER_DB) / SPEK_DYNAMIC_RANGE_DB;
}

function reverseBits(value: number, bits: number) {
  let result = 0;
  for (let i = 0; i < bits; i++) {
    result = (result << 1) | (value & 1);
    value >>= 1;
  }
  return result;
}

function fftMagnitudesDb(input: Float32Array) {
  const n = input.length;
  const bits = Math.round(Math.log2(n));
  const real = new Float64Array(n);
  const imag = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    real[reverseBits(i, bits)] = input[i];
  }

  for (let size = 2; size <= n; size <<= 1) {
    const half = size >> 1;
    const step = -2 * Math.PI / size;
    for (let offset = 0; offset < n; offset += size) {
      for (let j = 0; j < half; j++) {
        const angle = step * j;
        const wr = Math.cos(angle);
        const wi = Math.sin(angle);
        const even = offset + j;
        const odd = even + half;
        const tr = wr * real[odd] - wi * imag[odd];
        const ti = wr * imag[odd] + wi * real[odd];
        real[odd] = real[even] - tr;
        imag[odd] = imag[even] - ti;
        real[even] += tr;
        imag[even] += ti;
      }
    }
  }

  const output = new Float32Array(SPEK_BANDS);
  const n2 = n * n;
  for (let i = 0; i < SPEK_BANDS; i++) {
    const mag2 = real[i] * real[i] + imag[i] * imag[i];
    output[i] = 10 * Math.log10(Math.max(mag2 / n2, Number.MIN_VALUE));
  }
  return output;
}

export function buildSpekColumns(samples: Float32Array, sampleRate: number, durationSeconds: number, columns: number) {
  const framesPerInterval = Math.max(1, Math.floor((durationSeconds * sampleRate) / columns));
  const window = new Float32Array(SPEK_WINDOW_SIZE);
  for (let i = 0; i < SPEK_WINDOW_SIZE; i++) {
    window[i] = 0.5 * (1.0 - Math.cos((2.0 * Math.PI * i) / (SPEK_WINDOW_SIZE - 1.0)));
  }

  const output = new Array<Float32Array>(columns);
  for (let column = 0; column < columns; column++) {
    const start = column * framesPerInterval;
    const end = column === columns - 1 ? samples.length : Math.min(samples.length, start + framesPerInterval);
    const acc = new Float64Array(SPEK_BANDS);
    let count = 0;

    for (let frame = start; frame < end || count === 0; frame += SPEK_WINDOW_SIZE) {
      const block = new Float32Array(SPEK_WINDOW_SIZE);
      for (let i = 0; i < SPEK_WINDOW_SIZE; i++) {
        const sample = samples[frame - SPEK_WINDOW_SIZE + i] ?? 0;
        block[i] = sample * window[i];
      }
      const bins = fftMagnitudesDb(block);
      for (let i = 0; i < SPEK_BANDS; i++) acc[i] += bins[i];
      count++;
      if (frame >= samples.length) break;
    }

    const averaged = new Float32Array(SPEK_BANDS);
    for (let i = 0; i < SPEK_BANDS; i++) averaged[i] = acc[i] / count;
    output[column] = averaged;
  }

  return output;
}

export function meanGray(data: Uint8Array) {
  if (data.byteLength === 0) return 0;
  let sum = 0;
  for (const value of data) sum += value;
  return sum / data.byteLength;
}

type ProbeInfo = {
  hasAudio: boolean;
  hasDisallowedVideo: boolean;
  metadata: {
    title?: string;
    artist?: string;
    albumArtist?: string;
    album?: string;
    codec?: string;
    codecLongName?: string;
    codecProfile?: string;
    codecTag?: string;
    sampleFormat?: string;
    sampleRateHz?: number;
    bitsPerSample?: number;
    bitDepthSource?: "bits_per_raw_sample" | "bits_per_sample";
    streamBitRateKbps?: number;
    bitRateKbps?: number;
    channels?: number;
    channelLayout?: string;
    durationContainerSeconds?: number;
    durationSeconds?: number;
    formatName?: string;
    formatLongName?: string;
    fileSizeBytes?: number;
  };
};

function randomId() {
  const buf = new Uint8Array(12);
  crypto.getRandomValues(buf);
  return Array.from(buf, (v) => v.toString(16).padStart(2, "0")).join("");
}

function sanitizeFileName(value: string) {
  return value
    .replace(/[<>:"/\\|?*\u0000-\u001F]/g, "_")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 120);
}

function safeExtFromMime(mimeType: string) {
  const m = mimeType.toLowerCase();
  if (m === "audio/mpeg") return "mp3";
  if (m === "audio/flac") return "flac";
  if (m === "audio/wav" || m === "audio/wave" || m === "audio/x-wav") return "wav";
  if (m === "audio/aac") return "aac";
  if (m === "audio/mp4" || m === "audio/x-m4a") return "m4a";
  if (m === "audio/ogg" || m === "application/ogg") return "ogg";
  if (m === "audio/webm") return "webm";
  return "bin";
}

function isAllowedAudioUpload(mimeType: string, fileName: string) {
  if (mimeType.startsWith("audio/")) return true;
  return mimeType === "application/ogg" && fileName.toLowerCase().endsWith(".ogg");
}

export function isDisallowedVideoStream(stream: Record<string, unknown>) {
  if (stream.codec_type !== "video") return false;
  const disposition = typeof stream.disposition === "object" && stream.disposition
    ? (stream.disposition as Record<string, unknown>)
    : null;
  const attachedPic = disposition?.attached_pic;
  if (attachedPic === 1 || attachedPic === "1") return false;

  const codecName = typeof stream.codec_name === "string" ? stream.codec_name.toLowerCase() : "";
  return !["mjpeg", "png", "bmp", "webp"].includes(codecName);
}

export class SpekService {
  private readonly tmpDir = join(runtimeConfig.playbackCacheDir, "..", "spek-temp");
  readonly maxBytes = 100 * 1024 * 1024;

  async renderSpectrogram(input: {
    audioBytes: Uint8Array;
    fileName?: string;
    mimeType?: string;
    showLegend?: boolean;
    quality?: "standard" | "high";
    maxBytes?: number;
  }) {
    if (input.audioBytes.byteLength <= 0) {
      throw new Error("Empty upload");
    }

    const maxBytes = input.maxBytes ?? this.maxBytes;
    if (input.audioBytes.byteLength > maxBytes) {
      throw new Error(`File too large (max ${maxBytes} bytes)`);
    }

    await mkdir(this.tmpDir, { recursive: true });
    const id = randomId();
    const safeName = sanitizeFileName(input.fileName ?? "upload") || "upload";
    const mimeType = (input.mimeType ?? "").trim().toLowerCase();
    if (!isAllowedAudioUpload(mimeType, safeName)) {
      throw new Error("Only audio uploads are allowed");
    }

    const ext = safeExtFromMime(mimeType);
    const audioPath = join(this.tmpDir, `${id}-${safeName}.${ext}`);
    const pngPath = join(this.tmpDir, `${id}.png`);
    const ppmPath = join(this.tmpDir, `${id}.ppm`);
    const plotPngPath = join(this.tmpDir, `${id}-plot.png`);
    const headerTextPath = join(this.tmpDir, `${id}.txt`);
    const headerSubTextPath = join(this.tmpDir, `${id}-sub.txt`);

    try {
      await writeFile(audioPath, input.audioBytes);

      const probe = await this.probeFile(audioPath);
      if (!probe.hasAudio || probe.hasDisallowedVideo) {
        throw new Error("Upload must be an audio-only file");
      }

      const startedAt = Date.now();
      const nyquistHz = probe.metadata.sampleRateHz ? Math.max(1, Math.floor(probe.metadata.sampleRateHz / 2)) : 22050;
      const options = normalizeRenderOptions({
        quality: input.quality,
        showLegend: input.showLegend,
        nyquistHz
      });
      const fontFile = await this.resolveFontFile("sans");
      const header = this.buildHeaderText(probe.metadata, safeName);
      const pcm = await this.decodeFirstChannel(audioPath);
      const fullFrame = this.renderSpekFrame(pcm, probe.metadata, safeName, options);
      await writeFile(ppmPath, fullFrame);
      if (fontFile) {
        await writeFile(headerTextPath, header.line1, "utf8");
        await writeFile(headerSubTextPath, header.line2, "utf8");
      }
      await this.convertSpekFrameToPng(ppmPath, pngPath, {
        fontFile,
        headerTextPath,
        headerSubTextPath,
        titleSize: options.profile.titleSize,
        subSize: options.profile.subSize,
        labels: this.buildOverlayLabels(probe.metadata, options)
      });
      const renderMode: RenderMode = "spek";

      const elapsedMs = Date.now() - startedAt;
      console.info("Spek render diagnostics", {
        fileName: safeName,
        codec: probe.metadata.codec,
        sampleRateHz: probe.metadata.sampleRateHz,
        bitsPerSample: probe.metadata.bitsPerSample,
        quality: options.quality,
        fftWindowSize: SPEK_WINDOW_SIZE,
        bands: SPEK_BANDS,
        windowFunction: "hann",
        palette: "sox",
        gain: options.gain,
        dynamicRangeDb: options.dynamicRangeDb,
        startHz: options.startHz,
        stopHz: options.stopHz,
        renderMode,
        elapsedMs
      });

      return {
        image: await readFile(pngPath),
        metadata: probe.metadata,
        renderMode
      };
    } finally {
      await rm(audioPath, { force: true }).catch(() => undefined);
      await rm(pngPath, { force: true }).catch(() => undefined);
      await rm(ppmPath, { force: true }).catch(() => undefined);
      await rm(plotPngPath, { force: true }).catch(() => undefined);
      await rm(headerTextPath, { force: true }).catch(() => undefined);
      await rm(headerSubTextPath, { force: true }).catch(() => undefined);
      await this.cleanupDirIfTooLarge();
    }
  }

  private async resolveFontFile(fontFamily: "mono" | "sans") {
    const candidates = fontFamily === "sans"
      ? [
          "C:/Windows/Fonts/arial.ttf",
          "C:/Windows/Fonts/segoeui.ttf",
          "/usr/share/fonts/TTF/DejaVuSans.ttf",
          "/usr/share/fonts/dejavu/DejaVuSans.ttf",
          "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
          "/usr/share/fonts/liberation/LiberationSans-Regular.ttf",
          "/usr/share/fonts/TTF/LiberationSans-Regular.ttf"
        ]
      : [
          "C:/Windows/Fonts/consola.ttf",
          "C:/Windows/Fonts/cour.ttf",
          "/usr/share/fonts/TTF/DejaVuSansMono.ttf",
          "/usr/share/fonts/dejavu/DejaVuSansMono.ttf",
          "/usr/share/fonts/truetype/dejavu/DejaVuSansMono.ttf"
        ];

    for (const candidate of candidates) {
      try {
        await access(candidate);
        return candidate;
      } catch {
      }
    }

    return null;
  }

  private async decodeFirstChannel(audioPath: string) {
    const ffmpeg = Bun.spawn({
      cmd: [
        "ffmpeg",
        "-v", "error",
        "-y",
        "-i", audioPath,
        "-map", "0:a:0",
        "-af", "pan=mono|c0=c0",
        "-f", "f32le",
        "-"
      ],
      stdout: "pipe",
      stderr: "pipe"
    });
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      ffmpeg.kill();
    }, FFMPEG_TIMEOUT_MS);
    const [stdout, stderr, code] = await Promise.all([
      new Response(ffmpeg.stdout).arrayBuffer(),
      new Response(ffmpeg.stderr).text(),
      ffmpeg.exited
    ]).finally(() => clearTimeout(timer));
    if (timedOut) {
      throw new Error(`ffmpeg timed out after ${FFMPEG_TIMEOUT_MS / 1000}s`);
    }
    if (code !== 0) {
      throw new Error(stderr.trim() || `ffmpeg decode failed (${code})`);
    }
    return new Float32Array(stdout);
  }

  private renderSpekFrame(samples: Float32Array, meta: ProbeInfo["metadata"], fileName: string, options: NormalizedRenderOptions) {
    const { width, height } = options.profile;
    const plotWidth = Math.max(1, width - SPEK_LPAD - SPEK_RPAD);
    const plotHeight = Math.max(1, height - SPEK_TPAD - SPEK_BPAD);
    const image = new Uint8Array(width * height * 3);
    const put = (x: number, y: number, r: number, g: number, b: number) => {
      if (x < 0 || y < 0 || x >= width || y >= height) return;
      const idx = (y * width + x) * 3;
      image[idx] = r;
      image[idx + 1] = g;
      image[idx + 2] = b;
    };
    const line = (x1: number, y1: number, x2: number, y2: number, r = 255, g = 255, b = 255) => {
      if (x1 === x2) {
        for (let y = Math.min(y1, y2); y <= Math.max(y1, y2); y++) put(x1, y, r, g, b);
      } else {
        for (let x = Math.min(x1, x2); x <= Math.max(x1, x2); x++) put(x, y1, r, g, b);
      }
    };

    const duration = meta.durationSeconds ?? samples.length / Math.max(1, meta.sampleRateHz ?? 44100);
    const columns = buildSpekColumns(samples, meta.sampleRateHz ?? 44100, Math.max(duration, 0.001), plotWidth);
    for (let x = 0; x < plotWidth; x++) {
      const column = columns[x];
      for (let y = 0; y < plotHeight; y++) {
        const band = Math.max(0, Math.min(SPEK_BANDS - 1, Math.round(((plotHeight - y - 1) / Math.max(1, plotHeight - 1)) * (SPEK_BANDS - 1))));
        const [r, g, b] = spekSoxPalette(dbToLevel(column[band]));
        put(SPEK_LPAD + x, SPEK_TPAD + y, r, g, b);
      }
    }

    const left = SPEK_LPAD;
    const top = SPEK_TPAD;
    const right = SPEK_LPAD + plotWidth;
    const bottom = SPEK_TPAD + plotHeight;
    line(left, top, right, top);
    line(left, bottom, right, bottom);
    line(left, top, left, bottom);
    line(right, top, right, bottom);

    const sampleRate = meta.sampleRateHz ?? 44100;
    for (const hz of [1000, 2000, 5000, 10000, 20000]) {
      if (hz > sampleRate / 2) continue;
      const y = bottom - Math.round((hz / (sampleRate / 2)) * plotHeight);
      line(left - SPEK_RULER, y, left, y);
    }

    const seconds = Math.floor(duration);
    const tickStep = seconds > 600 ? 120 : seconds > 180 ? 60 : seconds > 60 ? 30 : seconds > 20 ? 10 : 5;
    for (let t = 0; t <= seconds; t += tickStep) {
      const x = left + Math.round((t / Math.max(duration, 0.001)) * plotWidth);
      line(x, bottom, x, bottom + SPEK_RULER);
    }

    if (options.showLegend) {
      const legendX = right + 20;
      for (let y = 0; y < plotHeight; y++) {
        const level = (plotHeight - y - 1) / Math.max(1, plotHeight - 1);
        const [r, g, b] = spekSoxPalette(level);
        for (let x = 0; x < SPEK_RULER; x++) put(legendX + x, top + y, r, g, b);
      }
      line(legendX, top, legendX + SPEK_RULER, top);
      line(legendX, bottom, legendX + SPEK_RULER, bottom);
      line(legendX, top, legendX, bottom);
      line(legendX + SPEK_RULER, top, legendX + SPEK_RULER, bottom);
    }

    const header = Buffer.from(`P6\n${width} ${height}\n255\n`, "ascii");
    return Buffer.concat([header, Buffer.from(image)]);
  }

  private async convertSpekFrameToPng(ppmPath: string, pngPath: string, overlay: {
    fontFile: string | null;
    headerTextPath: string;
    headerSubTextPath: string;
    titleSize: number;
    subSize: number;
    labels: SpekOverlayLabel[];
  }) {
    const filters: string[] = [];
    if (overlay.fontFile) {
      const font = overlay.fontFile.replace(/\\/g, "/").replace(/:/g, "\\:");
      const title = overlay.headerTextPath.replace(/\\/g, "/").replace(/:/g, "\\:");
      const sub = overlay.headerSubTextPath.replace(/\\/g, "/").replace(/:/g, "\\:");
      filters.push(`drawtext=fontfile='${font}':textfile='${title}':x=${SPEK_LPAD}:y=18:fontsize=${overlay.titleSize}:fontcolor=white`);
      filters.push(`drawtext=fontfile='${font}':textfile='${sub}':x=${SPEK_LPAD}:y=38:fontsize=${overlay.subSize}:fontcolor=white`);
      filters.push(`drawtext=fontfile='${font}':text='2tone':x=w-${SPEK_RPAD}+10:y=18:fontsize=${overlay.titleSize}:fontcolor=white`);
      for (const label of overlay.labels) {
        const text = this.escapeDrawText(label.text);
        const x = label.align === "right" && typeof label.x === "number" ? `${label.x}-tw` : String(label.x);
        filters.push(`drawtext=fontfile='${font}':text='${text}':x=${x}:y=${label.y}:fontsize=${label.size}:fontcolor=white`);
      }
    }
    const ffmpeg = Bun.spawn({
      cmd: [
        "ffmpeg",
        "-v", "error",
        "-y",
        "-i", ppmPath,
        ...(filters.length > 0 ? ["-vf", filters.join(",")] : []),
        "-frames:v", "1",
        pngPath
      ],
      stdout: "pipe",
      stderr: "pipe"
    });
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      ffmpeg.kill();
    }, FFMPEG_TIMEOUT_MS);
    const [stdout, stderr, code] = await Promise.all([
      new Response(ffmpeg.stdout).text(),
      new Response(ffmpeg.stderr).text(),
      ffmpeg.exited
    ]).finally(() => clearTimeout(timer));
    if (timedOut) {
      throw new Error(`ffmpeg PNG encode timed out after ${FFMPEG_TIMEOUT_MS / 1000}s`);
    }
    if (code !== 0) {
      throw new Error(stderr.trim() || stdout.trim() || `ffmpeg PNG encode failed (${code})`);
    }
  }

  private buildOverlayLabels(meta: ProbeInfo["metadata"], options: NormalizedRenderOptions): SpekOverlayLabel[] {
    const { width, height, labelSize } = options.profile;
    const plotWidth = Math.max(1, width - SPEK_LPAD - SPEK_RPAD);
    const plotHeight = Math.max(1, height - SPEK_TPAD - SPEK_BPAD);
    const right = SPEK_LPAD + plotWidth;
    const bottom = SPEK_TPAD + plotHeight;
    const sampleRate = meta.sampleRateHz ?? 44100;
    const duration = Math.max(0.001, meta.durationSeconds ?? 0);
    const labels: SpekOverlayLabel[] = [];

    for (const hz of [1000, 2000, 5000, 10000, 20000]) {
      if (hz > sampleRate / 2) continue;
      const y = bottom - Math.round((hz / (sampleRate / 2)) * plotHeight) - Math.round(labelSize / 2);
      labels.push({ text: `${Math.round(hz / 1000)} kHz`, x: SPEK_LPAD - SPEK_RULER - 4, y, size: labelSize, align: "right" });
    }

    const seconds = Math.floor(duration);
    const tickStep = seconds > 600 ? 120 : seconds > 180 ? 60 : seconds > 60 ? 30 : seconds > 20 ? 10 : 5;
    for (let t = 0; t <= seconds; t += tickStep) {
      const x = SPEK_LPAD + Math.round((t / duration) * plotWidth);
      labels.push({ text: this.formatDuration(t), x: `${x}-(tw/2)`, y: bottom + SPEK_RULER + 4, size: labelSize });
    }

    if (options.showLegend) {
      const legendX = right + 20 + SPEK_RULER + 6;
      for (const db of [0, -20, -40, -60, -80, -100, -120]) {
        const level = (db - SPEK_LOWER_DB) / SPEK_DYNAMIC_RANGE_DB;
        const y = bottom - Math.round(level * plotHeight) - Math.round(labelSize / 2);
        labels.push({ text: `${db} dB`, x: legendX, y, size: labelSize });
      }
    }

    return labels;
  }

  private formatDuration(seconds: number) {
    const minutes = Math.floor(seconds / 60);
    const rest = seconds % 60;
    return `${minutes}:${rest.toString().padStart(2, "0")}`;
  }

  private escapeDrawText(text: string) {
    return text
      .replace(/\\/g, "\\\\")
      .replace(/:/g, "\\:")
      .replace(/'/g, "\\'")
      .replace(/\[/g, "\\[")
      .replace(/\]/g, "\\]");
  }

  private async probeFile(path: string): Promise<ProbeInfo> {
    const proc = Bun.spawn({
      cmd: [
        "ffprobe",
        "-v", "error",
        "-print_format", "json",
        "-show_format",
        "-show_streams",
        path
      ],
      stdout: "pipe",
      stderr: "pipe"
    });

    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      proc.kill();
    }, FFPROBE_TIMEOUT_MS);
    const [stdout, stderr, code] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited
    ]).finally(() => clearTimeout(timer));
    if (timedOut) {
      throw new Error(`ffprobe timed out after ${FFPROBE_TIMEOUT_MS / 1000}s`);
    }
    if (code !== 0) {
      throw new Error(`ffprobe failed: ${stderr.trim() || stdout.trim() || `exit ${code}`}`);
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(stdout);
    } catch {
      throw new Error("Could not parse ffprobe output");
    }

    const streams = Array.isArray((parsed as { streams?: unknown[] }).streams)
      ? ((parsed as { streams: Array<Record<string, unknown>> }).streams)
      : [];
    const audioStream = streams.find((stream) => stream.codec_type === "audio");
    const format = typeof (parsed as { format?: unknown }).format === "object" && (parsed as { format?: unknown }).format
      ? ((parsed as { format: Record<string, unknown> }).format)
      : {};
    const formatTags = typeof format.tags === "object" && format.tags
      ? (format.tags as Record<string, unknown>)
      : {};
    const audioTags = typeof audioStream?.tags === "object" && audioStream.tags
      ? (audioStream.tags as Record<string, unknown>)
      : {};
    const readTag = (...keys: string[]) => {
      for (const key of keys) {
        const direct = audioTags[key] ?? formatTags[key] ?? audioTags[key.toUpperCase()] ?? formatTags[key.toUpperCase()];
        if (typeof direct === "string" && direct.trim().length > 0) {
          return direct.trim();
        }
      }
      return undefined;
    };
    const parseNumber = (value: unknown) => {
      if (typeof value === "number" && Number.isFinite(value)) return value;
      if (typeof value === "string") {
        const n = Number.parseFloat(value);
        if (Number.isFinite(n)) return n;
      }
      return undefined;
    };
    const bitRateRaw = parseNumber(audioStream?.bit_rate) ?? parseNumber(format.bit_rate);
    const streamBitRateRaw = parseNumber(audioStream?.bit_rate);
    const sampleRateRaw = parseNumber(audioStream?.sample_rate);
    const bitsPerRaw = parseNumber(audioStream?.bits_per_raw_sample);
    const bitsPerSample = parseNumber(audioStream?.bits_per_sample);
    const bitsPerSampleRaw = bitsPerRaw ?? bitsPerSample;
    const durationRaw = parseNumber(format.duration);
    const streamDurationRaw = parseNumber(audioStream?.duration);
    const fileSizeRaw = parseNumber(format.size);

    const hasDisallowedVideo = streams.some(isDisallowedVideoStream);

    return {
      hasAudio: streams.some((stream) => stream.codec_type === "audio"),
      hasDisallowedVideo,
      metadata: {
        title: readTag("title"),
        artist: readTag("artist"),
        albumArtist: readTag("album_artist", "albumartist"),
        album: readTag("album"),
        codec: typeof audioStream?.codec_name === "string" ? audioStream.codec_name : undefined,
        codecLongName: typeof audioStream?.codec_long_name === "string" ? audioStream.codec_long_name : undefined,
        codecProfile: typeof audioStream?.profile === "string" ? audioStream.profile : undefined,
        codecTag: typeof audioStream?.codec_tag_string === "string" ? audioStream.codec_tag_string : undefined,
        sampleFormat: typeof audioStream?.sample_fmt === "string" ? audioStream.sample_fmt : undefined,
        sampleRateHz: sampleRateRaw ? Math.round(sampleRateRaw) : undefined,
        bitsPerSample: bitsPerSampleRaw ? Math.round(bitsPerSampleRaw) : undefined,
        bitDepthSource: bitsPerRaw ? "bits_per_raw_sample" : bitsPerSample ? "bits_per_sample" : undefined,
        streamBitRateKbps: streamBitRateRaw ? Math.round(streamBitRateRaw / 1000) : undefined,
        bitRateKbps: bitRateRaw ? Math.round(bitRateRaw / 1000) : undefined,
        channels: typeof audioStream?.channels === "number" ? audioStream.channels : undefined,
        channelLayout: typeof audioStream?.channel_layout === "string" ? audioStream.channel_layout : undefined,
        durationContainerSeconds: durationRaw,
        durationSeconds: streamDurationRaw ?? durationRaw,
        formatName: typeof format.format_name === "string" ? format.format_name : undefined,
        formatLongName: typeof format.format_long_name === "string" ? format.format_long_name : undefined,
        fileSizeBytes: fileSizeRaw ? Math.round(fileSizeRaw) : undefined
      }
    };
  }

  private buildHeaderText(meta: ProbeInfo["metadata"], fileName: string) {
    const titleLine = [meta.artist, meta.title].filter(Boolean).join(" - ");
    const line1 = this.clampText((titleLine || fileName).replace(/[\r\n\t]/g, " ").replace(/[:\\']/g, "_"), 80);
    const codecLabel = meta.codecLongName || (meta.codec ? meta.codec.toUpperCase() : null);
    const channelText = meta.channels
      ? `${meta.channels === 1 ? "channel 1/1" : `channels 1/${meta.channels}`}${meta.channelLayout ? ` (${meta.channelLayout})` : ""}`
      : null;
    const line2Parts = [
      "Stream 1/1:",
      codecLabel,
      meta.sampleRateHz ? `${meta.sampleRateHz} Hz` : null,
      meta.bitsPerSample ? `${meta.bitsPerSample} bits` : null,
      channelText
    ].filter(Boolean).join(" ");
    const line2 = this.clampText(line2Parts
      .replace(/[\r\n\t]/g, " ")
      .trim(), 120);
    return { line1, line2: line2 || "audio stream" };
  }

  private clampText(text: string, maxChars: number) {
    if (text.length <= maxChars) return text;
    return `${text.slice(0, Math.max(0, maxChars - 1)).trimEnd()}…`;
  }

  private async cleanupDirIfTooLarge() {
    const info = await stat(this.tmpDir).catch(() => null);
    if (!info || !info.isDirectory()) return;
  }
}
