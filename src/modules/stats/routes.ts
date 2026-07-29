import Elysia, { status, t } from "elysia";
import type { AppSingleton } from "../../core/app-types";
import { ProviderNotConfiguredError, PROVIDER_NAMES, type ProviderName } from "../../providers";
import { requireSession } from "../auth";

export const statsRoutes = new Elysia<"/stats", AppSingleton>({ prefix: "/stats", normalize: "exactMirror" })
  .guard(
    {
      beforeHandle: requireSession
    },
    (guarded) =>
      guarded.get("/playback/:provider", ({ services, params }) => {
        try {
          const provider = params.provider as ProviderName;
          return services.providerRegistry.getPlaybackLeaseService(provider).getPlaybackStats();
        } catch (error) {
          if (!(error instanceof ProviderNotConfiguredError)) {
            return status(500, {
              code: "STATS_INTERNAL_ERROR",
              detail: error instanceof Error ? error.message : "Unknown stats error"
            });
          }
          return status(501, {
            code: "PLAYBACK_PROVIDER_NOT_CONFIGURED",
            detail: error.message
          });
        }
      }, {
        params: t.Object({
          provider: t.UnionEnum(PROVIDER_NAMES)
        })
      })
      .get("/playback/:provider/cache", async ({ services, params }) => {
        try {
          const provider = params.provider as ProviderName;
          return services.providerRegistry.getPlaybackLeaseService(provider).getCacheStats();
        } catch (error) {
          if (!(error instanceof ProviderNotConfiguredError)) {
            return status(500, {
              code: "STATS_INTERNAL_ERROR",
              detail: error instanceof Error ? error.message : "Unknown stats error"
            });
          }
          return status(501, {
            code: "PLAYBACK_PROVIDER_NOT_CONFIGURED",
            detail: error.message
          });
        }
      }, {
        params: t.Object({
          provider: t.UnionEnum(PROVIDER_NAMES)
        })
      })

      .get("/playback/tidal", ({ services }) => {
        return services.providerRegistry.getPlaybackLeaseService("tidal").getPlaybackStats();
      })
      .get("/playback/tidal/cache", async ({ services }) => {
        return services.providerRegistry.getPlaybackLeaseService("tidal").getCacheStats();
      })
  );
