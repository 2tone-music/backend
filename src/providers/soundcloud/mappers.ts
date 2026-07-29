import type { AlbumDetail, AlbumSummary, ArtistSummary, TrackSummary } from "../../types/media";
import type { SearchHit, SearchResultsResult, SearchSuggestionsResult } from "../../types/search";
import type {
  SoundCloudPlaylist,
  SoundCloudSearchItem,
  SoundCloudSearchQueriesResponse,
  SoundCloudSearchResponse,
  SoundCloudTrack,
  SoundCloudUser
} from "./types";

function normalizeSoundCloudImageUrl(url: string) {
  return url.replace(/-(?:large|t\d+x\d+|original|crop)\.(jpg|jpeg|png|webp)(?=$|\?)/i, "-t500x500.$1");
}

function imageRef(url: string | null | undefined) {
  const normalizedUrl = url ? normalizeSoundCloudImageUrl(url) : undefined;

  return normalizedUrl
    ? {
        url: normalizedUrl,
        width: 500,
        height: 500
      }
    : undefined;
}

function splitTags(value: string | null | undefined) {
  if (!value?.trim()) {
    return undefined;
  }

  const tags = [...value.matchAll(/"([^"]+)"|(\S+)/g)]
    .map((match) => match[1] ?? match[2])
    .filter((tag): tag is string => Boolean(tag));

  return tags.length > 0 ? tags : undefined;
}

function compact<T>(items: Array<T | undefined>) {
  return items.filter((item): item is T => item !== undefined);
}

export function mapSoundCloudUserToArtist(user: SoundCloudUser): ArtistSummary {
  const location = [user.city, user.country_code]
    .filter((value): value is string => Boolean(value))
    .join(", ");

  return {
    ref: {
      provider: "soundcloud",
      id: String(user.id),
      url: user.permalink_url ?? undefined
    },
    name: user.username ?? "",
    image: imageRef(user.avatar_url),
    description: user.description ?? undefined,
    location: location || undefined,
    stats: {
      followers: user.followers_count ?? undefined
    },
    spotlighted: user.verified
  };
}

export function mapSoundCloudTrackToTrack(track: SoundCloudTrack): TrackSummary {
  const artist = track.user ? mapSoundCloudUserToArtist(track.user) : undefined;
  const publisherMetadata = track.publisher_metadata ?? undefined;
  const tags = compact([
    track.genre ?? undefined,
    ...(splitTags(track.tag_list) ?? [])
  ]);

  return {
    ref: {
      provider: "soundcloud",
      id: String(track.id),
      url: track.permalink_url ?? undefined
    },
    title: track.title ?? "",
    artists: artist ? [artist] : undefined,
    durationMs: track.full_duration ?? track.duration ?? undefined,
    explicit: publisherMetadata?.explicit,
    image: imageRef(track.artwork_url ?? track.user?.avatar_url),
    popularity: track.playback_count ?? track.likes_count ?? undefined,
    stats: {
      plays: track.playback_count ?? undefined,
      likes: track.likes_count ?? undefined,
      reposts: track.reposts_count ?? undefined,
      comments: track.comment_count ?? undefined
    },
    description: track.description ?? undefined,
    releaseDate: track.release_date ?? track.display_date ?? undefined,
    genre: track.genre ?? undefined,
    isrc: publisherMetadata?.isrc,
    copyright: publisherMetadata?.p_line_for_display ?? publisherMetadata?.c_line_for_display,
    availability: track.streamable === false ? [] : undefined,
    mediaTags: tags.length > 0 ? tags : undefined,
    createdAt: track.created_at ?? track.display_date ?? track.release_date ?? undefined
  };
}

export function mapSoundCloudPlaylistToAlbum(playlist: SoundCloudPlaylist): AlbumSummary {
  const artist = playlist.user ? mapSoundCloudUserToArtist(playlist.user) : undefined;

  return {
    ref: {
      provider: "soundcloud",
      id: String(playlist.id),
      url: playlist.permalink_url ?? undefined
    },
    title: playlist.title ?? "",
    image: imageRef(playlist.artwork_url ?? playlist.user?.avatar_url),
    artists: artist ? [artist] : undefined,
    albumType: playlist.is_album ? "album" : "unknown",
    releaseDate: playlist.release_date ?? playlist.display_date ?? playlist.created_at ?? undefined,
    popularity: playlist.likes_count ?? undefined,
    stats: {
      likes: playlist.likes_count ?? undefined,
      reposts: playlist.reposts_count ?? undefined
    },
    numberOfItems: playlist.track_count ?? playlist.tracks?.length ?? undefined,
    durationMs: playlist.duration ?? undefined,
    description: playlist.description ?? undefined,
    genre: playlist.genre ?? undefined,
    mediaTags: playlist.genre ? [playlist.genre] : undefined
  };
}

export function mapSoundCloudPlaylistToAlbumDetail(playlist: SoundCloudPlaylist): AlbumDetail {
  return {
    ...mapSoundCloudPlaylistToAlbum(playlist),
    tracks: playlist.tracks?.map(mapSoundCloudTrackToTrack)
  };
}

export function mapSoundCloudSearchHit(item: SoundCloudSearchItem): SearchHit | null {
  if (item.kind === "track") {
    return {
      type: "track",
      item: mapSoundCloudTrackToTrack(item as SoundCloudTrack)
    };
  }

  if (item.kind === "user") {
    return {
      type: "artist",
      item: mapSoundCloudUserToArtist(item as SoundCloudUser)
    };
  }

  if (item.kind === "playlist") {
    return {
      type: "album",
      item: mapSoundCloudPlaylistToAlbum(item as SoundCloudPlaylist)
    };
  }

  return null;
}

export function mapSoundCloudSearchResults(response: SoundCloudSearchResponse): SearchResultsResult {
  const hits = (response.collection ?? [])
    .map(mapSoundCloudSearchHit)
    .filter((hit): hit is SearchHit => Boolean(hit));
  const tracks = hits
    .filter((hit): hit is Extract<SearchHit, { type: "track" }> => hit.type === "track")
    .map((hit) => hit.item);
  const artists = hits
    .filter((hit): hit is Extract<SearchHit, { type: "artist" }> => hit.type === "artist")
    .map((hit) => hit.item);
  const albums = hits
    .filter((hit): hit is Extract<SearchHit, { type: "album" }> => hit.type === "album")
    .map((hit) => hit.item);

  return {
    topHits: hits.slice(0, 5),
    tracks,
    albums,
    artists
  };
}

export function mapSoundCloudSearchSuggestions(response: SoundCloudSearchQueriesResponse): SearchSuggestionsResult {
  return {
    suggestions: (response.collection ?? [])
      .map((item) => item.output ?? item.query ?? "")
      .filter((value) => value.trim().length > 0)
      .map((value) => ({ value })),
    directHits: []
  };
}
