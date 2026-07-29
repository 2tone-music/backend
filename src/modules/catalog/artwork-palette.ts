import { randomUUID } from "node:crypto";
import { rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

export type ArtworkPaletteResponse = {
  primary: string;
  secondary: string;
};

type RgbColor = {
  r: number;
  g: number;
  b: number;
};

type PaletteBucket = RgbColor & {
  count: number;
  score: number;
};

const TIDAL_ARTWORK_HOSTNAME = "resources.tidal.com";
const HUE_BIN_COUNT = 24;
const MAX_ARTWORK_BYTES = 8 * 1024 * 1024;
const SAMPLE_SIZE = 64;
const FETCH_TIMEOUT_MS = 10_000;
const FFMPEG_TIMEOUT_MS = 10_000;

export class ArtworkPaletteValidationError extends Error {}
export class ArtworkPaletteFetchError extends Error {}
export class ArtworkPaletteDecodeError extends Error {}

export async function getArtworkPalette(input: string): Promise<ArtworkPaletteResponse> {
  const url = parseTidalArtworkUrl(input);
  const response = await fetchPreferredArtwork(url);
  const bytes = new Uint8Array(await response.arrayBuffer());
  const sampled = await decodeArtworkSample(bytes);

  return pickPalette(sampled);
}

function parseTidalArtworkUrl(input: string) {
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    throw new ArtworkPaletteValidationError("Invalid artwork URL");
  }

  if (url.protocol !== "https:") {
    throw new ArtworkPaletteValidationError("Artwork URL must use https");
  }

  if (url.hostname.toLowerCase() !== TIDAL_ARTWORK_HOSTNAME) {
    throw new ArtworkPaletteValidationError("Artwork URL hostname must be resources.tidal.com");
  }

  return url;
}

function preferSmallTidalArtwork(url: URL) {
  const sampleUrl = new URL(url.toString());
  sampleUrl.pathname = sampleUrl.pathname.replace(/\/\d+x\d+(\.[a-z0-9]+)$/i, `/${SAMPLE_SIZE * 4}x${SAMPLE_SIZE * 4}$1`);
  return sampleUrl;
}

async function fetchPreferredArtwork(url: URL) {
  const sampleUrl = preferSmallTidalArtwork(url);
  try {
    return await fetchArtwork(sampleUrl);
  } catch (error) {
    if (sampleUrl.toString() === url.toString()) {
      throw error;
    }

    return fetchArtwork(url);
  }
}

async function fetchArtwork(url: URL) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);

  try {
    const response = await fetch(url, {
      headers: {
        accept: "image/avif,image/webp,image/png,image/jpeg,image/*;q=0.8"
      },
      signal: controller.signal
    });

    if (!response.ok) {
      throw new ArtworkPaletteFetchError(`Artwork fetch failed with status ${response.status}`);
    }

    const contentLength = Number(response.headers.get("content-length") ?? "0");
    if (contentLength > MAX_ARTWORK_BYTES) {
      throw new ArtworkPaletteFetchError("Artwork image is too large");
    }

    const contentType = response.headers.get("content-type")?.toLowerCase() ?? "";
    if (contentType && !contentType.startsWith("image/")) {
      throw new ArtworkPaletteFetchError("Artwork URL did not return an image");
    }

    return response;
  } catch (error) {
    if (error instanceof ArtworkPaletteFetchError) {
      throw error;
    }

    throw new ArtworkPaletteFetchError(error instanceof Error ? error.message : "Artwork fetch failed");
  } finally {
    clearTimeout(timeout);
  }
}

async function decodeArtworkSample(bytes: Uint8Array) {
  if (bytes.byteLength > MAX_ARTWORK_BYTES) {
    throw new ArtworkPaletteFetchError("Artwork image is too large");
  }

  const inputPath = resolve(tmpdir(), `2tone-artwork-palette-${randomUUID()}`);
  await writeFile(inputPath, bytes);

  try {
    let ffmpeg: {
      stdout: ReadableStream<Uint8Array>;
      stderr: ReadableStream<Uint8Array>;
      exited: Promise<number>;
      kill(): void;
    };
    try {
      ffmpeg = Bun.spawn({
        cmd: [
          "ffmpeg",
          "-hide_banner",
          "-loglevel",
          "error",
          "-i",
          inputPath,
          "-vf",
          `scale=${SAMPLE_SIZE}:${SAMPLE_SIZE}:force_original_aspect_ratio=decrease`,
          "-frames:v",
          "1",
          "-an",
          "-f",
          "rawvideo",
          "-pix_fmt",
          "rgb24",
          "pipe:1"
        ],
        stdout: "pipe",
        stderr: "pipe"
      });
    } catch (error) {
      throw new ArtworkPaletteDecodeError(error instanceof Error ? error.message : "Unable to start ffmpeg");
    }

    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      ffmpeg.kill();
    }, FFMPEG_TIMEOUT_MS);

    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(ffmpeg.stdout).arrayBuffer(),
      new Response(ffmpeg.stderr).text(),
      ffmpeg.exited
    ]).finally(() => clearTimeout(timer));

    if (timedOut) {
      throw new ArtworkPaletteDecodeError(`ffmpeg timed out after ${FFMPEG_TIMEOUT_MS / 1000}s`);
    }

    if (exitCode !== 0) {
      throw new ArtworkPaletteDecodeError(stderr.trim() || "ffmpeg could not decode artwork image");
    }

    const sample = new Uint8Array(stdout);
    if (sample.length < 3) {
      throw new ArtworkPaletteDecodeError("ffmpeg returned an empty artwork sample");
    }

    return sample;
  } finally {
    await rm(inputPath, { force: true }).catch(() => undefined);
  }
}

function pickPalette(sample: Uint8Array): ArtworkPaletteResponse {
  const buckets = new Map<string, PaletteBucket>();
  let fallback: PaletteBucket | null = null;
  const pixelCount = Math.floor(sample.length / 3);
  const sampleWidth = Math.max(1, Math.round(Math.sqrt(pixelCount)));
  const sampleHeight = Math.max(1, Math.ceil(pixelCount / sampleWidth));
  const hueBins = Array.from({ length: HUE_BIN_COUNT }, () => ({ r: 0, g: 0, b: 0, weight: 0 }));
  let chromaticPixelCount = 0;

  for (let index = 0; index + 2 < sample.length; index += 3) {
    const pixelIndex = index / 3;
    const x = pixelIndex % sampleWidth;
    const y = Math.floor(pixelIndex / sampleWidth);
    const color = {
      r: sample[index],
      g: sample[index + 1],
      b: sample[index + 2]
    };
    const key = `${color.r >> 4},${color.g >> 4},${color.b >> 4}`;
    const saturation = getSaturation(color);
    const lightness = getLightness(color);
    const centerWeight = getCenterWeight(x, y, sampleWidth, sampleHeight);
    const lightnessPenalty = lightness < 0.08
      ? 0.05
      : lightness > 0.96
        ? 0.25
        : 1;
    const score = centerWeight * lightnessPenalty * (0.15 + saturation * 2.5 + getMidtoneWeight(lightness) * 0.35);
    const chroma = Math.max(color.r, color.g, color.b) - Math.min(color.r, color.g, color.b);

    if (Math.max(color.r, color.g, color.b) >= 40 && chroma >= 16) {
      const bin = hueBins[Math.floor(getHue(color) / 15) % HUE_BIN_COUNT];

      if (bin) {
        bin.r += color.r * chroma;
        bin.g += color.g * chroma;
        bin.b += color.b * chroma;
        bin.weight += chroma;
        chromaticPixelCount += 1;
      }
    }

    const existing = buckets.get(key);

    if (existing) {
      existing.r += color.r;
      existing.g += color.g;
      existing.b += color.b;
      existing.count += 1;
      existing.score += score;
    } else {
      buckets.set(key, {
        ...color,
        count: 1,
        score
      });
    }
  }

  const palette = [...buckets.values()]
    .map((bucket) => ({
      r: Math.round(bucket.r / bucket.count),
      g: Math.round(bucket.g / bucket.count),
      b: Math.round(bucket.b / bucket.count),
      count: bucket.count,
      score: bucket.score
    }));

  const dominantPalette = [...palette].sort((a, b) => b.count - a.count);
  const scoredPalette = [...palette].sort((a, b) => b.score - a.score);
  fallback = dominantPalette[0] ?? null;
  const primary = pickHueClusterPrimary(hueBins, chromaticPixelCount, pixelCount)
    ?? scoredPalette.find((color) => isUsablePrimary(color))
    ?? fallback
    ?? { r: 255, g: 255, b: 255 };
  const brightHighlight = getSaturation(primary) > 0.25 && getLightness(primary) < 0.6
    ? dominantPalette.find((color) => getLightness(color) >= 0.82 && colorDistance(color, primary) >= 70)
    : undefined;
  const secondary = brightHighlight
    ?? scoredPalette.find((color) => colorDistance(color, primary) >= 45 && isUsableSecondary(color))
    ?? dominantPalette.find((color) => colorDistance(color, primary) >= 28)
    ?? contrastingColor(primary);

  return {
    primary: toHex(primary),
    secondary: toHex(secondary)
  };
}

function isUsablePrimary(color: RgbColor) {
  const lightness = getLightness(color);
  return lightness >= 0.12 && lightness <= 0.98;
}

function isUsableSecondary(color: RgbColor) {
  const lightness = getLightness(color);
  return lightness >= 0.04 && lightness <= 0.94;
}

function getLightness(color: RgbColor) {
  const max = Math.max(color.r, color.g, color.b) / 255;
  const min = Math.min(color.r, color.g, color.b) / 255;
  return (max + min) / 2;
}

function getSaturation(color: RgbColor) {
  const max = Math.max(color.r, color.g, color.b) / 255;
  const min = Math.min(color.r, color.g, color.b) / 255;
  const lightness = (max + min) / 2;
  const delta = max - min;

  if (delta === 0) {
    return 0;
  }

  return delta / (1 - Math.abs(2 * lightness - 1));
}

function getHue(color: RgbColor) {
  const max = Math.max(color.r, color.g, color.b);
  const min = Math.min(color.r, color.g, color.b);
  const delta = max - min;

  if (delta === 0) {
    return 0;
  }

  let hue: number;

  if (max === color.r) {
    hue = ((color.g - color.b) / delta) % 6;
  } else if (max === color.g) {
    hue = (color.b - color.r) / delta + 2;
  } else {
    hue = (color.r - color.g) / delta + 4;
  }

  hue *= 60;

  return hue < 0 ? hue + 360 : hue;
}

function pickHueClusterPrimary(
  hueBins: Array<{ r: number; g: number; b: number; weight: number }>,
  chromaticPixelCount: number,
  pixelCount: number
): RgbColor | null {
  if (chromaticPixelCount < Math.max(12, pixelCount * 0.01)) {
    return null;
  }

  let bestStart = 0;
  let bestWeight = -1;

  for (let start = 0; start < HUE_BIN_COUNT; start += 1) {
    const weight = (hueBins[start]?.weight ?? 0)
      + (hueBins[(start + 1) % HUE_BIN_COUNT]?.weight ?? 0)
      + (hueBins[(start + 2) % HUE_BIN_COUNT]?.weight ?? 0);

    if (weight > bestWeight) {
      bestStart = start;
      bestWeight = weight;
    }
  }

  const cluster = { r: 0, g: 0, b: 0, weight: 0 };

  for (let offset = 0; offset < 3; offset += 1) {
    const bin = hueBins[(bestStart + offset) % HUE_BIN_COUNT];

    if (bin) {
      cluster.r += bin.r;
      cluster.g += bin.g;
      cluster.b += bin.b;
      cluster.weight += bin.weight;
    }
  }

  if (cluster.weight === 0) {
    return null;
  }

  return {
    r: Math.round(cluster.r / cluster.weight),
    g: Math.round(cluster.g / cluster.weight),
    b: Math.round(cluster.b / cluster.weight)
  };
}

function getCenterWeight(x: number, y: number, width: number, height: number) {
  const normalizedX = width <= 1 ? 0 : (x / (width - 1)) * 2 - 1;
  const normalizedY = height <= 1 ? 0 : (y / (height - 1)) * 2 - 1;
  const distance = Math.min(1, Math.hypot(normalizedX, normalizedY) / Math.SQRT2);
  return 0.45 + (1 - distance) * 1.8;
}

function getMidtoneWeight(lightness: number) {
  return 1 - Math.min(1, Math.abs(lightness - 0.5) * 2);
}

function colorDistance(a: RgbColor, b: RgbColor) {
  return Math.hypot(a.r - b.r, a.g - b.g, a.b - b.b);
}

function contrastingColor(color: RgbColor): RgbColor {
  return getLightness(color) > 0.55
    ? { r: 69, g: 69, b: 69 }
    : { r: 255, g: 255, b: 255 };
}

function toHex(color: RgbColor) {
  return `#${[color.r, color.g, color.b].map((channel) => channel.toString(16).padStart(2, "0")).join("")}`;
}
