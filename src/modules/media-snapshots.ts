import type { AlbumSummary, ArtistSummary, ExternalLink, ImageRef, ProviderName, TrackSummary } from "../types/media";

type TrackSnapshotRow = {
  provider: string;
  provider_track_id: string;
  provider_url: string | null;
  track_title: string;
  track_duration_ms: number | null;
  track_explicit: boolean | null;
  track_image_url: string | null;
  track_image_artwork_id: string | null;
  track_image_width: number | null;
  track_image_height: number | null;
  track_popularity: number | null;
  track_stat_plays: number | null;
  track_stat_likes: number | null;
  track_stat_reposts: number | null;
  track_stat_comments: number | null;
  track_version: string | null;
  track_description: string | null;
  track_release_date: string | null;
  track_genre: string | null;
  track_isrc: string | null;
  track_copyright: string | null;
  track_bpm: number | null;
  track_key: string | null;
  track_key_scale: string | null;
  track_access_type: string | null;
  track_availability: string[] | null;
  track_media_tags: string[] | null;
  track_external_links: string[] | null;
  track_created_at: string | null;
  album_provider: string | null;
  album_id: string | null;
  album_url: string | null;
  album_title: string | null;
  album_image_url: string | null;
  album_image_artwork_id: string | null;
  album_image_width: number | null;
  album_image_height: number | null;
  album_type: string | null;
  album_release_date: string | null;
  album_duration_ms: number | null;
  album_number_of_items: number | null;
  album_copyright: string | null;
};

export type ArtistSnapshotRow = {
  position: number;
  provider: string;
  provider_artist_id: string;
  provider_url: string | null;
  name: string;
  image_url: string | null;
  image_artwork_id: string | null;
  image_width: number | null;
  image_height: number | null;
  handle: string | null;
  popularity: number | null;
  stat_followers: number | null;
  spotlighted: boolean | null;
};

function cleanArray(values: string[] | undefined) {
  const cleaned = values?.map((value) => value.trim()).filter(Boolean);
  return cleaned && cleaned.length > 0 ? cleaned : null;
}

function externalLinkUrls(links: ExternalLink[] | undefined) {
  return cleanArray(links?.map((link) => link.url));
}

export function trackToSnapshotColumns(track: TrackSummary) {
  const album = track.album;

  return {
    provider: track.ref.provider,
    provider_track_id: track.ref.id,
    provider_url: track.ref.url ?? null,
    track_title: track.title,
    track_duration_ms: track.durationMs ?? null,
    track_explicit: track.explicit ?? null,
    track_image_url: track.image?.url ?? null,
    track_image_artwork_id: track.image?.artworkId ?? null,
    track_image_width: track.image?.width ?? null,
    track_image_height: track.image?.height ?? null,
    track_popularity: track.popularity ?? null,
    track_stat_plays: track.stats?.plays ?? null,
    track_stat_likes: track.stats?.likes ?? null,
    track_stat_reposts: track.stats?.reposts ?? null,
    track_stat_comments: track.stats?.comments ?? null,
    track_version: track.version ?? null,
    track_description: track.description ?? null,
    track_release_date: track.releaseDate ?? null,
    track_genre: track.genre ?? null,
    track_isrc: track.isrc ?? null,
    track_copyright: track.copyright ?? null,
    track_bpm: track.bpm ?? null,
    track_key: track.key ?? null,
    track_key_scale: track.keyScale ?? null,
    track_access_type: track.accessType ?? null,
    track_availability: cleanArray(track.availability),
    track_media_tags: cleanArray(track.mediaTags),
    track_external_links: externalLinkUrls(track.externalLinks),
    track_created_at: track.createdAt ?? null,
    album_provider: album?.ref.provider ?? null,
    album_id: album?.ref.id ?? null,
    album_url: album?.ref.url ?? null,
    album_title: album?.title ?? null,
    album_image_url: album?.image?.url ?? null,
    album_image_artwork_id: album?.image?.artworkId ?? null,
    album_image_width: album?.image?.width ?? null,
    album_image_height: album?.image?.height ?? null,
    album_type: album?.albumType ?? null,
    album_release_date: album?.releaseDate ?? null,
    album_duration_ms: album?.durationMs ?? null,
    album_number_of_items: album?.numberOfItems ?? null,
    album_copyright: album?.copyright ?? null
  };
}

export function artistsToSnapshotRows(artists: ArtistSummary[] | undefined) {
  return (artists ?? []).map((artist, index) => ({
    position: index + 1,
    provider: artist.ref.provider,
    provider_artist_id: artist.ref.id,
    provider_url: artist.ref.url ?? null,
    name: artist.name,
    image_url: artist.image?.url ?? null,
    image_artwork_id: artist.image?.artworkId ?? null,
    image_width: artist.image?.width ?? null,
    image_height: artist.image?.height ?? null,
    handle: artist.handle ?? null,
    popularity: artist.popularity ?? null,
    stat_followers: artist.stats?.followers ?? null,
    spotlighted: artist.spotlighted ?? null
  }));
}

function imageFromColumns(url: string | null, artworkId: string | null, width: number | null, height: number | null) {
  if (!url && !artworkId && width === null && height === null) {
    return undefined;
  }

  return {
    url: url ?? undefined,
    artworkId: artworkId ?? undefined,
    width: width ?? undefined,
    height: height ?? undefined
  };
}

function statsFromColumns(row: TrackSnapshotRow) {
  if (
    row.track_stat_plays === null &&
    row.track_stat_likes === null &&
    row.track_stat_reposts === null &&
    row.track_stat_comments === null
  ) {
    return undefined;
  }

  return {
    plays: row.track_stat_plays ?? undefined,
    likes: row.track_stat_likes ?? undefined,
    reposts: row.track_stat_reposts ?? undefined,
    comments: row.track_stat_comments ?? undefined
  };
}

function externalLinksFromUrls(urls: string[] | null) {
  return urls && urls.length > 0 ? urls.map((url) => ({ url })) : undefined;
}

export function artistFromSnapshotRow(row: ArtistSnapshotRow): ArtistSummary {
  return {
    ref: {
      provider: row.provider as ProviderName,
      id: row.provider_artist_id,
      url: row.provider_url ?? undefined
    },
    name: row.name,
    image: imageFromColumns(row.image_url, row.image_artwork_id, row.image_width, row.image_height),
    handle: row.handle ?? undefined,
    popularity: row.popularity ?? undefined,
    stats: row.stat_followers === null ? undefined : { followers: row.stat_followers },
    spotlighted: row.spotlighted ?? undefined
  };
}

export function trackFromSnapshotRow(row: TrackSnapshotRow, artistRows: ArtistSnapshotRow[]): TrackSummary {
  const album = row.album_provider && row.album_id && row.album_title
    ? {
        ref: {
          provider: row.album_provider as ProviderName,
          id: row.album_id,
          url: row.album_url ?? undefined
        },
        title: row.album_title,
        image: imageFromColumns(row.album_image_url, row.album_image_artwork_id, row.album_image_width, row.album_image_height),
        albumType: row.album_type as AlbumSummary["albumType"] | undefined,
        releaseDate: row.album_release_date ?? undefined,
        durationMs: row.album_duration_ms ?? undefined,
        numberOfItems: row.album_number_of_items ?? undefined,
        copyright: row.album_copyright ?? undefined
      } satisfies AlbumSummary
    : undefined;

  const artists = artistRows
    .sort((left, right) => left.position - right.position)
    .map(artistFromSnapshotRow);

  return {
    ref: {
      provider: row.provider as ProviderName,
      id: row.provider_track_id,
      url: row.provider_url ?? undefined
    },
    title: row.track_title,
    artists: artists.length > 0 ? artists : undefined,
    album,
    durationMs: row.track_duration_ms ?? undefined,
    explicit: row.track_explicit ?? undefined,
    image: imageFromColumns(row.track_image_url, row.track_image_artwork_id, row.track_image_width, row.track_image_height),
    popularity: row.track_popularity ?? undefined,
    stats: statsFromColumns(row),
    version: row.track_version ?? undefined,
    description: row.track_description ?? undefined,
    releaseDate: row.track_release_date ?? undefined,
    genre: row.track_genre ?? undefined,
    isrc: row.track_isrc ?? undefined,
    copyright: row.track_copyright ?? undefined,
    bpm: row.track_bpm ?? undefined,
    key: row.track_key ?? undefined,
    keyScale: row.track_key_scale ?? undefined,
    accessType: row.track_access_type ?? undefined,
    availability: row.track_availability ?? undefined,
    mediaTags: row.track_media_tags ?? undefined,
    externalLinks: externalLinksFromUrls(row.track_external_links),
    createdAt: row.track_created_at ?? undefined
  };
}
