import { randomUUID } from "node:crypto";
import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";
import { runtimeConfig } from "../../config";

export const CDN_IMAGE_DEFAULT_MAX_BYTES = 1024 * 1024;
export const CDN_IMAGE_DEFAULT_SQUARE_SIZES = [128, 256, 512] as const;

export class CdnImageValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CdnImageValidationError";
  }
}

export type CdnImageUpload = {
  bytes: Uint8Array;
  mimeType?: string;
  fileName?: string;
};

export type VersionedSquareImageSetInput = CdnImageUpload & {
  rootKey: string;
  version: number;
  maxBytes?: number;
  sizes?: readonly number[];
};

export type VersionedSquareImageSet = {
  key: string;
  url: string;
  width: number;
  height: number;
  version: number;
};

export class CdnImagesService {
  async storeVersionedSquareImageSet(input: VersionedSquareImageSetInput): Promise<VersionedSquareImageSet> {
    this.validateUpload(input);

    const sizes = input.sizes ?? CDN_IMAGE_DEFAULT_SQUARE_SIZES;
    if (sizes.length === 0 || sizes.some((size) => size < 1 || !Number.isInteger(size))) {
      throw new CdnImageValidationError("Image sizes must be positive integers");
    }

    const largestSize = Math.max(...sizes);
    const key = `${input.rootKey}/v${input.version}`;
    const finalDir = this.resolveCdnPath(key);
    const stagingKey = `${input.rootKey}/.upload-${randomUUID()}`;
    const stagingDir = this.resolveCdnPath(stagingKey);
    const inputPath = resolve(tmpdir(), `2tone-cdn-image-${randomUUID()}`);

    try {
      await mkdir(stagingDir, { recursive: true });
      await writeFile(inputPath, input.bytes);

      for (const size of sizes) {
        await this.renderSquareVariant(inputPath, resolve(stagingDir, `${size}.webp`), size);
      }

      await rm(finalDir, { recursive: true, force: true });
      await mkdir(dirname(finalDir), { recursive: true });
      await rename(stagingDir, finalDir);

      return {
        key,
        url: `${runtimeConfig.cdnBaseUrl}/${key}/${largestSize}.webp`,
        width: largestSize,
        height: largestSize,
        version: input.version
      };
    } catch (error) {
      await rm(stagingDir, { recursive: true, force: true }).catch(() => undefined);
      await rm(finalDir, { recursive: true, force: true }).catch(() => undefined);
      throw error;
    } finally {
      await rm(inputPath, { force: true }).catch(() => undefined);
    }
  }

  async removeKey(key: string) {
    const target = this.resolveCdnPath(key);
    await rm(target, { recursive: true, force: true });
  }

  private validateUpload(input: VersionedSquareImageSetInput) {
    if (input.bytes.byteLength === 0) {
      throw new CdnImageValidationError("Image upload is empty");
    }

    const maxBytes = input.maxBytes ?? CDN_IMAGE_DEFAULT_MAX_BYTES;
    if (input.bytes.byteLength > maxBytes) {
      throw new CdnImageValidationError(`Image file is too large. Max size is ${Math.floor(maxBytes / 1024 / 1024)} MB`);
    }

    const mimeType = input.mimeType?.toLowerCase();
    if (mimeType && !["image/jpeg", "image/png", "image/webp"].includes(mimeType)) {
      throw new CdnImageValidationError("Image must be a JPEG, PNG, or WebP image");
    }

    if (input.version < 1 || !Number.isInteger(input.version)) {
      throw new CdnImageValidationError("Image version must be a positive integer");
    }

    if (input.rootKey.length === 0 || input.rootKey.includes("..")) {
      throw new CdnImageValidationError("Invalid image storage key");
    }
  }

  private async renderSquareVariant(inputPath: string, outputPath: string, size: number) {
    const filter = `scale=${size}:${size}:force_original_aspect_ratio=increase,crop=${size}:${size}`;
    const proc = Bun.spawn({
      cmd: [
        "ffmpeg",
        "-hide_banner",
        "-loglevel",
        "error",
        "-y",
        "-i",
        inputPath,
        "-vf",
        filter,
        "-frames:v",
        "1",
        "-an",
        "-c:v",
        "libwebp",
        "-quality",
        "82",
        outputPath
      ],
      stdout: "pipe",
      stderr: "pipe"
    });

    const [stderr, code] = await Promise.all([
      new Response(proc.stderr).text(),
      proc.exited
    ]);

    if (code !== 0) {
      throw new CdnImageValidationError(stderr.trim() || "Unable to process image");
    }
  }

  private resolveCdnPath(key: string) {
    const root = resolve(runtimeConfig.cdnRootDir);
    const target = resolve(root, key);
    if (target !== root && !target.startsWith(`${root}\\`) && !target.startsWith(`${root}/`)) {
      throw new CdnImageValidationError("Invalid image storage key");
    }

    return target;
  }
}
