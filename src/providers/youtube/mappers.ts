import type {
  AlbumDetail,
  AlbumSummary,
  ArtistDetail,
  ArtistSummary,
  ImageRef,
  TrackDetail,
  TrackSummary
} from "../../types/media";
import type { SearchHit, SearchResultsResult, SearchSuggestionsResult } from "../../types/search";
import type { YouTubeExtraction } from "./types";
import type {
  YtmAlbum,
  YtmAlbumTrack,
  YtmArtist,
  YtmNamedRef,
  YtmSearchItem,
  YtmThumbnail
} from "./types";

const YTM_WATCH_URL = (videoId: string) => `https://music.youtube.com/watch?v=${videoId}`;

function bestThumbnail(thumbnails: YtmThumbnail[] | undefined): ImageRef | undefined {
  if (!thumbnails?.length) {
    return undefined;
  }
  const best = thumbnails.reduce((largest, current) =>
    (current.width ?? 0) >= (largest.width ?? 0) ? current : largest
  );
  if (!best.url) {
    return undefined;
  }
  return { url: best.url, width: best.width, height: best.height };
}

function mapArtistRefs(artists: YtmNamedRef[] | undefined): ArtistSummary[] | undefined {
  const mapped = (artists ?? [])
    .filter((artist) => Boolean(artist?.name))
    .map((artist) => mapNamedRefToArtist(artist));
  return mapped.length > 0 ? mapped : undefined;
}

export function mapNamedRefToArtist(artist: YtmNamedRef): ArtistSummary {
  return {
    ref: {
      provider: "youtube",
      id: artist.id ?? "",
      url: artist.id ? `https://music.youtube.com/channel/${artist.id}` : undefined
    },
    name: artist.name
  };
}

export function mapYtmSongToTrack(item: YtmSearchItem): TrackSummary | null {
  if (!item.videoId) {
    return null;
  }
  const album = item.album?.name
    ? {
        ref: { provider: "youtube" as const, id: item.album.id ?? "" },
        title: item.album.name
      }
    : undefined;

  return {
    ref: {
      provider: "youtube",
      id: item.videoId,
      url: YTM_WATCH_URL(item.videoId)
    },
    title: item.title ?? "",
    artists: mapArtistRefs(item.artists),
    album,
    durationMs: typeof item.duration_seconds === "number" ? item.duration_seconds * 1000 : undefined,
    explicit: item.isExplicit,
    image: bestThumbnail(item.thumbnails),
    releaseDate: item.year ?? undefined
  };
}

export function mapYtmAlbumResultToAlbum(item: YtmSearchItem): AlbumSummary | null {
  const id = item.browseId ?? item.playlistId;
  if (!id) {
    return null;
  }
  return {
    ref: {
      provider: "youtube",
      id,
      url: `https://music.youtube.com/browse/${id}`
    },
    title: item.title ?? "",
    image: bestThumbnail(item.thumbnails),
    artists: mapArtistRefs(item.artists),
    albumType: item.type?.toLowerCase() === "single" ? "single" : item.type?.toLowerCase() === "ep" ? "ep" : "album",
    releaseDate: item.year ?? undefined,
    explicit: item.isExplicit
  };
}

export function mapYtmArtistResultToArtist(item: YtmSearchItem): ArtistSummary | null {
  const id = item.browseId;
  if (!id) {
    return null;
  }
  return {
    ref: {
      provider: "youtube",
      id,
      url: `https://music.youtube.com/channel/${id}`
    },
    name: item.artist ?? item.title ?? "",
    image: bestThumbnail(item.thumbnails)
  };
}

export function mapYtmSearchHit(item: YtmSearchItem): SearchHit | null {
  const resultType = (item.resultType ?? item.category ?? "").toLowerCase();
  if (resultType === "song" || resultType === "video") {
    const track = mapYtmSongToTrack(item);
    return track ? { type: "track", item: track } : null;
  }
  if (resultType === "album" || resultType === "ep" || resultType === "single") {
    const album = mapYtmAlbumResultToAlbum(item);
    return album ? { type: "album", item: album } : null;
  }
  if (resultType === "artist") {
    const artist = mapYtmArtistResultToArtist(item);
    return artist ? { type: "artist", item: artist } : null;
  }
  return null;
}

export function mapYtmSearchResults(items: YtmSearchItem[]): SearchResultsResult {
  const hits = items.map(mapYtmSearchHit).filter((hit): hit is SearchHit => Boolean(hit));
  const tracks = hits
    .filter((hit): hit is Extract<SearchHit, { type: "track" }> => hit.type === "track")
    .map((hit) => hit.item);
  const albums = hits
    .filter((hit): hit is Extract<SearchHit, { type: "album" }> => hit.type === "album")
    .map((hit) => hit.item);
  const artists = hits
    .filter((hit): hit is Extract<SearchHit, { type: "artist" }> => hit.type === "artist")
    .map((hit) => hit.item);

  return {
    topHits: hits.slice(0, 5),
    tracks,
    albums,
    artists
  };
}

export function mapYtmSearchSuggestions(items: YtmSearchItem[]): SearchSuggestionsResult {
  const results = mapYtmSearchResults(items);
  return {
    suggestions: [],
    directHits: results.topHits
  };
}

function mapYtmAlbumTrackToTrack(track: YtmAlbumTrack, album: YtmAlbum, browseId: string): TrackSummary | null {
  if (!track.videoId) {
    return null;
  }
  return {
    ref: {
      provider: "youtube",
      id: track.videoId,
      url: YTM_WATCH_URL(track.videoId)
    },
    title: track.title ?? "",
    artists: mapArtistRefs(track.artists ?? album.artists),
    album: {
      ref: { provider: "youtube", id: browseId },
      title: album.title ?? ""
    },
    durationMs: typeof track.duration_seconds === "number" ? track.duration_seconds * 1000 : undefined,
    explicit: track.isExplicit,
    image: bestThumbnail(track.thumbnails ?? album.thumbnails),
    trackNumber: track.trackNumber ?? undefined,
    releaseDate: album.year ?? undefined
  };
}

export function mapYtmAlbumToAlbumDetail(album: YtmAlbum, browseId: string): AlbumDetail {
  return {
    ref: {
      provider: "youtube",
      id: browseId,
      url: `https://music.youtube.com/browse/${browseId}`
    },
    title: album.title ?? "",
    image: bestThumbnail(album.thumbnails),
    artists: mapArtistRefs(album.artists),
    albumType: album.type?.toLowerCase() === "single" ? "single" : album.type?.toLowerCase() === "ep" ? "ep" : "album",
    releaseDate: album.year ?? undefined,
    numberOfItems: album.trackCount ?? album.tracks?.length ?? undefined,
    durationMs: typeof album.duration_seconds === "number" ? album.duration_seconds * 1000 : undefined,
    tracks: (album.tracks ?? [])
      .map((track) => mapYtmAlbumTrackToTrack(track, album, browseId))
      .filter((track): track is TrackSummary => Boolean(track))
  };
}

export function mapYtmArtistTopTracks(artist: YtmArtist): TrackSummary[] {
  return (artist.songs?.results ?? [])
    .map(mapYtmSongToTrack)
    .filter((track): track is TrackSummary => Boolean(track));
}

export function mapYtmArtistAlbums(artist: YtmArtist): AlbumSummary[] {
  return [...(artist.albums?.results ?? []), ...(artist.singles?.results ?? [])]
    .map(mapYtmAlbumResultToAlbum)
    .filter((album): album is AlbumSummary => Boolean(album));
}

export function mapYtmArtistToArtist(artist: YtmArtist, channelId: string): ArtistDetail {
  const albums = mapYtmArtistAlbums(artist);
  const tracks = mapYtmArtistTopTracks(artist);
  return {
    ref: {
      provider: "youtube",
      id: channelId,
      url: `https://music.youtube.com/channel/${channelId}`
    },
    name: artist.name ?? "",
    image: bestThumbnail(artist.thumbnails),
    description: artist.description ?? undefined,
    albums: albums.length > 0 ? albums : undefined,
    tracks: tracks.length > 0 ? tracks : undefined
  };
}

export function mapExtractionToTrack(extraction: YouTubeExtraction): TrackDetail {
  return {
    ref: {
      provider: "youtube",
      id: extraction.videoId,
      url: YTM_WATCH_URL(extraction.videoId)
    },
    title: extraction.title,
    artists: extraction.artists.length > 0

      ? extraction.artists.map((name, index) => {
          const id = index === 0 ? extraction.artistChannelId ?? "" : "";
          return {
            ref: {
              provider: "youtube" as const,
              id,
              url: id ? `https://music.youtube.com/channel/${id}` : undefined
            },
            name
          };
        })
      : undefined,
    album: extraction.album
      ? { ref: { provider: "youtube", id: "" }, title: extraction.album }
      : undefined,
    durationMs: typeof extraction.durationSeconds === "number" ? extraction.durationSeconds * 1000 : undefined,
    image: extraction.thumbnailUrl ? { url: extraction.thumbnailUrl } : undefined
  };
}
