import Elysia, { status, t } from "elysia";
import type { AppSingleton } from "../../core/app-types";
import { ProviderNotConfiguredError, PROVIDER_NAMES } from "../../providers";
import { AuthorizationDeniedError } from "../authorization";
import { requireBotUser } from "../auth/bot-auth";

export const formatAttachmentContentDisposition = (fileName: string) => {
  const fallbackName = fileName
    .normalize("NFKD")
    .replace(/[^\x20-\x7E]+/g, "")
    .replace(/["\\]/g, "")
    .replace(/\s+/g, " ")
    .trim() || "download";
  const encodedName = encodeURIComponent(fileName).replace(/['()]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);

  return `attachment; filename="${fallbackName}"; filename*=UTF-8''${encodedName}`;
};

export const downloadRoutes = new Elysia<"/downloads", AppSingleton>({ prefix: "/downloads", normalize: "exactMirror" })
  .post("/bot/jobs", async ({ body, services, request }) => {
    const botAuth = await requireBotUser(services.authService, request.headers);
    if (botAuth.error) return botAuth.error;

    try {
      const job = await services.downloadService.createJob({
        discordId: botAuth.discordId,
        source: body.source,
        quality: body.quality,
        provider: body.provider
      });
      return { success: true, job };
    } catch (error) {
      if (error instanceof ProviderNotConfiguredError) {
        return status(501, { code: "DOWNLOAD_PROVIDER_NOT_CONFIGURED", detail: error.message });
      }
      if (error instanceof AuthorizationDeniedError) {
        return status(error.status, { code: error.code, detail: error.message });
      }

      return status(400, { detail: error instanceof Error ? error.message : "Failed to create download job" });
    }
  }, {
    body: t.Object({
      source: t.String({ minLength: 1 }),
      quality: t.Optional(t.String()),
      provider: t.Optional(t.UnionEnum(PROVIDER_NAMES))
    })
  })
  .get("/bot/jobs/:id", async ({ params, services, request }) => {
    const botAuth = await requireBotUser(services.authService, request.headers);
    if (botAuth.error) return botAuth.error;

    const job = services.downloadService.getJob(params.id, botAuth.discordId);
    if (!job) {
      return status(404, { detail: "Job not found" });
    }

    return { success: true, job };
  }, {
    params: t.Object({
      id: t.String({ minLength: 1 })
    })
  })
  .delete("/bot/files/:id", async ({ params, services, request }) => {
    const botAuth = await requireBotUser(services.authService, request.headers);
    if (botAuth.error) return botAuth.error;

    const deleted = await services.downloadService.deleteStoredFileForBot(params.id, botAuth.discordId);
    if (!deleted) {
      return status(404, { detail: "File not found" });
    }

    return { success: true };
  }, {
    params: t.Object({
      id: t.String({ minLength: 1 })
    })
  })
  .get("/files/:id", async ({ params, query, services, set }) => {
    const file = await services.downloadService.getStoredFile(params.id, query.signature, query.expires);
    if (!file) {
      return status(404, { detail: "File not found or expired" });
    }

    set.headers["content-type"] = file.mimeType;
    set.headers["content-disposition"] = formatAttachmentContentDisposition(file.fileName);
    set.headers["cache-control"] = "private, max-age=300";
    return Bun.file(file.path);
  }, {
    params: t.Object({
      id: t.String({ minLength: 1 })
    }),
    query: t.Object({
      expires: t.String({ minLength: 1 }),
      signature: t.String({ minLength: 1 })
    })
  })
  .get("/collections/:id/zip", async ({ params, query, services, set }) => {
    const collection = await services.downloadService.getCollection(params.id, query.signature, query.expires);
    if (!collection) {
      return status(404, { detail: "Collection not found or expired" });
    }

    const zipFile = await services.downloadService.getOrCreateCollectionZip(collection);
    if (!zipFile) {
      return status(413, { detail: "Collection zip is unavailable or too large" });
    }

    set.headers["content-type"] = zipFile.mimeType;
    set.headers["content-disposition"] = formatAttachmentContentDisposition(zipFile.fileName);
    set.headers["cache-control"] = "private, max-age=300";
    return Bun.file(zipFile.path);
  }, {
    params: t.Object({
      id: t.String({ minLength: 1 })
    }),
    query: t.Object({
      expires: t.String({ minLength: 1 }),
      signature: t.String({ minLength: 1 })
    })
  })
  .get("/collections/:id", async ({ params, query, services }) => {
    const collection = await services.downloadService.getCollection(params.id, query.signature, query.expires);
    if (!collection) {
      return status(404, { detail: "Collection not found or expired" });
    }

    const files = (await Promise.all(collection.fileIds
      .map(async (fileId) => {
        const file = await services.downloadService.getStoredFileForCollection(fileId);
        if (!file) return null;
        return {
          id: file.id,
          fileName: file.fileName,
          bytes: file.bytes,
          url: services.downloadService.buildSignedFileUrl(file)
        };
      })))
      .filter(Boolean);
    const zipFile = collection.zipFileId
      ? await services.downloadService.getStoredFileForCollection(collection.zipFileId)
      : null;

    return {
      id: collection.id,
      jobId: collection.jobId,
      expiresAt: new Date(collection.expiresAt).toISOString(),
      zipUrl: services.downloadService.buildSignedCollectionZipUrl("", collection),
      zipFileName: zipFile?.fileName ?? `${collection.jobId}.zip`,
      zipBytes: zipFile?.bytes,
      files
    };
  }, {
    params: t.Object({
      id: t.String({ minLength: 1 })
    }),
    query: t.Object({
      expires: t.String({ minLength: 1 }),
      signature: t.String({ minLength: 1 })
    })
  });
