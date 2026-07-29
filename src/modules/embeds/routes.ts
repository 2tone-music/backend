import Elysia, { status, t } from "elysia";
import type { AppSingleton } from "../../core/app-types";
import type { AlbumDetail, ImageRef, TrackDetail } from "../../types/media";
import { ProviderNotConfiguredError, type ProviderName } from "../../providers";
import {
  SoundCloudApiError,
  SoundCloudConfigError,
  SoundCloudUnsupportedCatalogOperationError
} from "../../providers/soundcloud";
import {
  TidalAccountFlaggedError,
  TidalApiError,
  TidalAuthError,
  TidalRateLimitError
} from "../../providers/tidal";
import { YouTubeApiError, YouTubeUnsupportedCatalogOperationError } from "../../providers/youtube";

type EmbedEntityType = "track" | "album" | "artist";
type EmbedMetadata = {
  title: string;
  description: string;
  image?: string;
  imageWidth?: number;
  imageHeight?: number;
  themeColor?: string;
  url: string;
};

const providerPrefixes: Record<ProviderName, string> = {
  tidal: "t",
  soundcloud: "sc",
  youtube: "yt"
};

const providerByPrefix: Record<string, ProviderName | undefined> = {
  t: "tidal",
  sc: "soundcloud",
  yt: "youtube"
};

const providerLabels: Record<ProviderName, string> = {
  tidal: "TIDAL",
  soundcloud: "SoundCloud",
  youtube: "YouTube"
};

function compact(items: Array<string | undefined | null | false>) {
  return items.filter((item): item is string => Boolean(item));
}

function htmlEscape(value: string) {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function truncate(value: string, maxLength: number) {
  const normalized = value.replace(/\s+/g, " ").trim();
  if (normalized.length <= maxLength) {
    return normalized;
  }

  return `${normalized.slice(0, maxLength - 1).trimEnd()}...`;
}

function artistNames(artists: Array<{ name?: string }> | undefined) {
  return artists?.map((artist) => artist.name?.trim()).filter(Boolean).join(", ");
}

function formatYear(value: string | undefined) {
  return value?.match(/\d{4}/)?.[0];
}

function imageVariantSize(variant: { width?: number; height?: number }) {
  return Math.max(variant.width ?? 0, variant.height ?? 0);
}

function bestImageVariant<T extends { url: string; width?: number; height?: number }>(variants: T[] | undefined, targetSize = 1200) {
  const sorted = [...(variants ?? [])]
    .filter((variant) => Boolean(variant.url))
    .sort((left, right) => imageVariantSize(left) - imageVariantSize(right));

  return sorted.find((variant) => imageVariantSize(variant) >= targetSize) ?? sorted[sorted.length - 1];
}

function normalizeSoundCloudImageUrl(url: string) {
  return url.replace(/-(?:large|t\d+x\d+|original|crop)\.(jpg|jpeg|png|webp)(?=$|\?)/i, "-t500x500.$1");
}

function normalizeImageUrl(url: string) {
  return url.includes("sndcdn.com/") ? normalizeSoundCloudImageUrl(url) : url;
}

function artworkIdFromUrl(url: string | undefined) {
  return url?.match(/\/artworks\/([^/?#]+)/)?.[1];
}

function isCatalogArtworkUrl(url: string | undefined) {
  if (!url) {
    return false;
  }

  try {
    const parsed = new URL(url, "https://2tone.xyz");
    return Boolean(parsed.pathname.match(/^\/catalog\/artworks\/[^/]+$/) || parsed.pathname.match(/^\/v2\/artworks\/[^/]+$/));
  } catch {
    return Boolean(url.match(/^\/?catalog\/artworks\/[^/?#]+$/));
  }
}

function normalizeThemeColor(value: string | undefined) {
  if (value?.match(/^#[0-9a-f]{6}$/i)) {
    return value.toUpperCase();
  }

  const bareHex = value?.match(/^[0-9a-f]{6}$/i)?.[0];
  return bareHex ? `#${bareHex.toUpperCase()}` : undefined;
}

async function resolveImage(
  provider: ProviderName,
  image: ImageRef | undefined,
  services: AppSingleton["decorator"]["services"]
) {
  if (!image) {
    return undefined;
  }

  if (image.url && !isCatalogArtworkUrl(image.url)) {
    return {
      url: normalizeImageUrl(image.url),
      width: image.width,
      height: image.height,
      themeColor: undefined
    };
  }

  const artworkId = image.artworkId ?? artworkIdFromUrl(image.url);
  if (!artworkId) {
    return image.url
      ? {
          url: normalizeImageUrl(image.url),
          width: image.width,
          height: image.height,
          themeColor: undefined
        }
      : undefined;
  }

  try {
    const artwork = await services.providerRegistry.getCatalogClient(provider).getArtwork(decodeURIComponent(artworkId));
    const variant = bestImageVariant(artwork.variants);
    const url = variant?.url ?? artwork.image?.url ?? image.url;
    return url
      ? {
          url: normalizeImageUrl(url),
          width: variant?.width ?? artwork.image?.width ?? image.width,
          height: variant?.height ?? artwork.image?.height ?? image.height,
          themeColor: normalizeThemeColor(artwork.visualMetadata?.selectedPaletteColor)
        }
      : undefined;
  } catch {
    return image.url
      ? {
          url: normalizeImageUrl(image.url),
          width: image.width,
          height: image.height,
          themeColor: undefined
        }
      : undefined;
  }
}

function requestOrigin(request: Request) {
  const headers = request.headers;
  const proto = headers.get("x-forwarded-proto") ?? new URL(request.url).protocol.replace(/:$/, "") ?? "https";
  const host = headers.get("host") ?? new URL(request.url).host;
  return `${proto}://${host}`;
}

function canonicalUrl(request: Request, path: string) {
  return new URL(path, requestOrigin(request)).toString();
}

function htmlResponse(metadata: EmbedMetadata) {
  const title = truncate(metadata.title || "2tone", 160);
  const description = truncate(metadata.description || "Open on 2tone", 240);
  const themeColor = normalizeThemeColor(metadata.themeColor) ?? "#202020";
  const imageTags = metadata.image
    ? [
        `<meta property="og:image" content="${htmlEscape(metadata.image)}" />`,
        `<meta name="twitter:image" content="${htmlEscape(metadata.image)}" />`,
        metadata.imageWidth ? `<meta property="og:image:width" content="${metadata.imageWidth}" />` : "",
        metadata.imageHeight ? `<meta property="og:image:height" content="${metadata.imageHeight}" />` : ""
      ].filter(Boolean).join("\n    ")
    : "";

  return new Response(`<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>${htmlEscape(title)}</title>
    <meta name="description" content="${htmlEscape(description)}" />
    <meta property="og:type" content="music.song" />
    <meta property="og:site_name" content="2tone" />
    <meta property="og:title" content="${htmlEscape(title)}" />
    <meta property="og:description" content="${htmlEscape(description)}" />
    <meta property="og:url" content="${htmlEscape(metadata.url)}" />
    ${imageTags}
    <meta name="theme-color" content="${themeColor}" />
    <meta name="twitter:card" content="summary_large_image" />
    <meta name="twitter:title" content="${htmlEscape(title)}" />
    <meta name="twitter:description" content="${htmlEscape(description)}" />
    <link rel="canonical" href="${htmlEscape(metadata.url)}" />
  </head>
  <body>
    <script>location.replace(${JSON.stringify(metadata.url)});</script>
    <a href="${htmlEscape(metadata.url)}">Open on 2tone</a>
  </body>
</html>`, {
    headers: {
      "cache-control": "public, max-age=300, stale-while-revalidate=3600",
      "content-type": "text/html; charset=utf-8"
    }
  });
}

async function trackEmbed(
  provider: ProviderName,
  id: string,
  path: string,
  request: Request,
  services: AppSingleton["decorator"]["services"]
): Promise<EmbedMetadata> {
  const track = await services.providerRegistry.getCatalogClient(provider).getTrack(id);
  const artists = artistNames(track.artists);
  const albumTitle = track.album?.title?.trim();
  const image = await resolveTrackImage(provider, track, services);

  return {
    title: trackTitle(track),
    description: compact([
      artists,
      albumTitle ? `from ${albumTitle}` : undefined,
      providerLabels[provider]
    ]).join(" - "),
    image: image?.url,
    imageWidth: image?.width,
    imageHeight: image?.height,
    themeColor: image?.themeColor,
    url: canonicalUrl(request, path)
  };
}

async function resolveTrackImage(
  provider: ProviderName,
  track: TrackDetail,
  services: AppSingleton["decorator"]["services"]
) {
  const image = await resolveImage(provider, track.album?.image ?? track.image, services);
  if (image || provider !== "tidal" || !track.album?.ref?.id) {
    return image;
  }

  try {
    const album = await services.providerRegistry.getCatalogClient(provider).getAlbum(track.album.ref.id);
    return resolveImage(provider, album.image, services);
  } catch {
    return undefined;
  }
}

async function albumEmbed(
  provider: ProviderName,
  id: string,
  path: string,
  request: Request,
  services: AppSingleton["decorator"]["services"]
): Promise<EmbedMetadata> {
  const album = await services.providerRegistry.getCatalogClient(provider).getAlbum(id);
  return albumLikeEmbed(provider, album, path, request, services);
}

async function playlistEmbed(
  provider: ProviderName,
  id: string,
  path: string,
  request: Request,
  services: AppSingleton["decorator"]["services"]
): Promise<EmbedMetadata> {
  const playlist = await services.providerRegistry.getCatalogClient(provider).getPlaylist(id);
  return albumLikeEmbed(provider, playlist, path, request, services);
}

async function albumLikeEmbed(
  provider: ProviderName,
  album: AlbumDetail,
  path: string,
  request: Request,
  services: AppSingleton["decorator"]["services"]
): Promise<EmbedMetadata> {
  const artists = artistNames(album.artists);
  const image = await resolveImage(provider, album.image, services);

  return {
    title: album.title,
    description: compact([
      artists,
      formatYear(album.releaseDate),
      album.numberOfItems ? `${album.numberOfItems} tracks` : undefined,
      providerLabels[provider]
    ]).join(" - "),
    image: image?.url,
    imageWidth: image?.width,
    imageHeight: image?.height,
    themeColor: image?.themeColor,
    url: canonicalUrl(request, path)
  };
}

async function artistEmbed(
  provider: ProviderName,
  id: string,
  path: string,
  request: Request,
  services: AppSingleton["decorator"]["services"]
): Promise<EmbedMetadata> {
  const artist = await services.providerRegistry.getCatalogClient(provider).getArtist(id);
  const image = await resolveImage(provider, artist.image, services);

  return {
    title: artist.name,
    description: compact([
      artist.biography?.summary ?? artist.description,
      providerLabels[provider]
    ]).join(" - "),
    image: image?.url,
    imageWidth: image?.width,
    imageHeight: image?.height,
    themeColor: image?.themeColor,
    url: canonicalUrl(request, path)
  };
}

function trackTitle(track: TrackDetail) {
  const version = track.version?.trim();
  return version ? `${track.title} (${version})` : track.title;
}

async function directEmbed(
  prefix: string,
  type: string,
  id: string,
  request: Request,
  services: AppSingleton["decorator"]["services"]
) {
  const provider = providerByPrefix[prefix];
  if (!provider) {
    return status(404, { detail: "Unknown embed provider" });
  }

  if (!isEmbedEntityType(type)) {
    return status(404, { detail: "Unknown embed type" });
  }

  const path = `/${providerPrefixes[provider]}/${type}/${encodeURIComponent(id)}`;
  if (type === "track") return htmlResponse(await trackEmbed(provider, id, path, request, services));
  if (type === "album") return htmlResponse(await albumEmbed(provider, id, path, request, services));
  return htmlResponse(await artistEmbed(provider, id, path, request, services));
}

function isEmbedEntityType(value: string): value is EmbedEntityType {
  return value === "track" || value === "album" || value === "artist";
}

async function pathEmbed(
  parts: string[],
  request: Request,
  services: AppSingleton["decorator"]["services"]
) {
  const [prefix, second, third] = parts;

  if (!prefix || !second || !third) {
    return status(404, { detail: "Invalid embed path" });
  }

  if (prefix === "sc" && !isEmbedEntityType(second)) {
    return soundCloudPermalinkEmbed([second, third], request, services);
  }

  return directEmbed(prefix, second, third, request, services);
}

async function extendedPathEmbed(
  parts: string[],
  request: Request,
  services: AppSingleton["decorator"]["services"]
) {
  const [prefix, second, third, fourth] = parts;

  if (prefix === "sc" && second && third && fourth) {
    return soundCloudPermalinkEmbed([second, third, fourth], request, services);
  }

  return status(404, { detail: "Invalid embed path" });
}

async function soundCloudPermalinkEmbed(
  parts: string[],
  request: Request,
  services: AppSingleton["decorator"]["services"]
) {
  const permalinkPath = `/sc/${parts.map(encodeURIComponent).join("/")}`;
  const soundCloudPath = parts.map(encodeURIComponent).join("/");
  const resolved = await services.providerRegistry.getCatalogClient("soundcloud").resolveUrl(`https://soundcloud.com/${soundCloudPath}`);

  if (resolved.type === "track") {
    return htmlResponse(await trackEmbed("soundcloud", resolved.id, permalinkPath, request, services));
  }

  if (resolved.type === "album" || resolved.type === "playlist") {
    return htmlResponse(await playlistEmbed("soundcloud", resolved.id, permalinkPath, request, services));
  }

  if (resolved.type === "artist") {
    return htmlResponse(await artistEmbed("soundcloud", resolved.id, permalinkPath, request, services));
  }

  return status(404, { detail: "Unsupported SoundCloud embed permalink" });
}

function mapEmbedError(error: unknown) {
  if (error instanceof TidalRateLimitError) {
    return status(429, { detail: error.message });
  }

  if (error instanceof TidalAccountFlaggedError) {
    return status(403, { detail: error.message });
  }

  if (error instanceof ProviderNotConfiguredError || error instanceof SoundCloudConfigError) {
    return status(501, { detail: error.message });
  }

  if (
    error instanceof TidalAuthError
    || error instanceof TidalApiError
    || error instanceof SoundCloudApiError
    || error instanceof YouTubeApiError
  ) {
    return status(error instanceof SoundCloudApiError && error.status === 404 ? 404 : 502, {
      detail: error.message
    });
  }

  if (
    error instanceof SoundCloudUnsupportedCatalogOperationError
    || error instanceof YouTubeUnsupportedCatalogOperationError
  ) {
    return status(error.message.includes("not found") || error.message.includes("did not resolve") ? 404 : 501, {
      detail: error.message
    });
  }

  return status(500, {
    detail: error instanceof Error ? error.message : "Unknown embed error"
  });
}

async function handleEmbed<T>(callback: () => Promise<T>) {
  try {
    return await callback();
  } catch (error) {
    return mapEmbedError(error);
  }
}

export const embedRoutes = new Elysia<"/embeds", AppSingleton>({ prefix: "/embeds", normalize: "exactMirror" })
  .get("/:prefix/:type/:id", ({ params, request, services }) =>
    handleEmbed(async () => pathEmbed([params.prefix, params.type, params.id], request, services)), {
    params: t.Object({
      prefix: t.String({ minLength: 1 }),
      type: t.String({ minLength: 1 }),
      id: t.String({ minLength: 1 })
    })
  })
  .get("/:prefix/:type/:id/:slug", ({ params, request, services }) =>
    handleEmbed(async () => extendedPathEmbed([params.prefix, params.type, params.id, params.slug], request, services)), {
    params: t.Object({
      prefix: t.String({ minLength: 1 }),
      type: t.String({ minLength: 1 }),
      id: t.String({ minLength: 1 }),
      slug: t.String({ minLength: 1 })
    })
  });
