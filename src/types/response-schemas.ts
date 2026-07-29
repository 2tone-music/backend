import { t } from "elysia";
import type { TSchema } from "@sinclair/typebox";
import { PROVIDER_NAMES } from "../providers";

export const ErrorResponseSchema = t.Object({
  code: t.Optional(t.String()),
  detail: t.String(),
  retryAfterSeconds: t.Optional(t.Number()),
  totalBytes: t.Optional(t.Number())
});

export const PublicUserSchema = t.Object({
  id: t.Number(),
  username: t.String(),
  displayName: t.String(),
  avatarUrl: t.Nullable(t.String()),
  role: t.UnionEnum(["user", "supporter", "verified", "admin"]),
  status: t.UnionEnum(["active", "disabled"]),
  playbackHistoryEnabled: t.Boolean(),
  scrobbleEachRepeat: t.Boolean(),
  tidalQuality: t.Nullable(t.String()),
  soundcloudQuality: t.Nullable(t.String()),
  youtubeQuality: t.Nullable(t.String())
});

export const SessionSummarySchema = t.Object({
  id: t.Optional(t.Number()),
  expiresAt: t.String()
});

export const AuthSessionResponseSchema = t.Object({
  user: PublicUserSchema,
  session: SessionSummarySchema
});

export const AuthMeResponseSchema = t.Object({
  user: t.Object({
    id: t.Number(),
    username: t.String(),
    displayName: t.String(),
    avatarUrl: t.Nullable(t.String()),
    role: t.UnionEnum(["user", "supporter", "verified", "admin"]),
    status: t.UnionEnum(["active", "disabled"]),
    playbackHistoryEnabled: t.Boolean(),
    scrobbleEachRepeat: t.Boolean(),
    tidalQuality: t.Nullable(t.String()),
    soundcloudQuality: t.Nullable(t.String()),
    youtubeQuality: t.Nullable(t.String())
  }),
  session: t.Object({
    id: t.Number(),
    expiresAt: t.String()
  })
});

export const AccountCapabilitiesSchema = t.Object({
  hasPassword: t.Boolean(),
  canSetPassword: t.Boolean(),
  canChangePassword: t.Boolean(),
  canRecoverPasswordWithDiscord: t.Boolean(),
  totpEnabled: t.Boolean(),
  linkedProviders: t.Array(t.UnionEnum(["discord", "lastfm"]))
});

export const TotpStatusResponseSchema = t.Object({
  enabled: t.Boolean(),
  pending: t.Boolean(),
  recoveryCodesRemaining: t.Number()
});

export const TotpSetupResponseSchema = t.Object({
  secret: t.String(),
  otpauthUri: t.String()
});

export const TotpConfirmResponseSchema = t.Object({
  enabled: t.Literal(true),
  recoveryCodes: t.Array(t.String())
});

export const TotpDisableResponseSchema = t.Object({
  enabled: t.Literal(false)
});

export const TotpRecoveryCodesResponseSchema = t.Object({
  recoveryCodes: t.Array(t.String())
});

export const AccountIdentitySchema = t.Object({
  provider: t.UnionEnum(["discord", "lastfm"]),
  providerUserId: t.String(),
  providerUsername: t.Nullable(t.String()),
  providerAvatarUrl: t.Nullable(t.String()),
  linkedAt: t.String(),
  lastLoginAt: t.Nullable(t.String())
});

export const AccountResponseSchema = t.Object({
  user: PublicUserSchema,
  account: AccountCapabilitiesSchema,
  identities: t.Array(AccountIdentitySchema)
});

export const ProviderRefSchema = t.Object({
  provider: t.UnionEnum(PROVIDER_NAMES),
  id: t.String(),
  url: t.Optional(t.String())
});

export const CatalogResolveResultSchema = t.Object({
  provider: t.UnionEnum(PROVIDER_NAMES),
  type: t.UnionEnum(["track", "album", "artist", "playlist"]),
  id: t.String(),
  canonicalUrl: t.Optional(t.String())
});

export const ImageRefSchema = t.Object({
  url: t.Optional(t.String()),
  artworkId: t.Optional(t.String()),
  width: t.Optional(t.Number()),
  height: t.Optional(t.Number())
});

export const ExternalLinkSchema = t.Object({
  url: t.String(),
  label: t.Optional(t.String()),
  type: t.Optional(t.String())
});

export const MediaStatsSchema = t.Object({
  plays: t.Optional(t.Number()),
  likes: t.Optional(t.Number()),
  reposts: t.Optional(t.Number()),
  comments: t.Optional(t.Number()),
  followers: t.Optional(t.Number())
});

export const ArtworkVariantSchema = t.Object({
  url: t.String(),
  width: t.Optional(t.Number()),
  height: t.Optional(t.Number())
});

export const ArtworkVisualMetadataSchema = t.Object({
  selectedPaletteColor: t.Optional(t.String()),
  blurHash: t.Optional(t.String()),
  status: t.Optional(t.String())
});

export const ArtworkSummarySchema = t.Object({
  ref: ProviderRefSchema,
  mediaType: t.Optional(t.String()),
  image: t.Optional(ImageRefSchema),
  variants: t.Optional(t.Array(ArtworkVariantSchema)),
  visualMetadata: t.Optional(ArtworkVisualMetadataSchema)
});

export const ArtworkPaletteResponseSchema = t.Object({
  primary: t.String(),
  secondary: t.String()
});

export const ArtistBiographySchema = t.Object({
  artistId: t.String(),
  text: t.String(),
  summary: t.Optional(t.String())
});

export const ArtistSummarySchema = t.Object({
  ref: ProviderRefSchema,
  name: t.String(),
  image: t.Optional(ImageRefSchema),
  handle: t.Optional(t.String()),
  description: t.Optional(t.String()),
  location: t.Optional(t.String()),
  popularity: t.Optional(t.Number()),
  stats: t.Optional(MediaStatsSchema),
  spotlighted: t.Optional(t.Boolean()),
  contributionsEnabled: t.Optional(t.Boolean()),
  externalLinks: t.Optional(t.Array(ExternalLinkSchema))
});

export const AlbumSummarySchema = t.Object({
  ref: ProviderRefSchema,
  title: t.String(),
  image: t.Optional(ImageRefSchema),
  artists: t.Optional(t.Array(ArtistSummarySchema)),
  albumType: t.Optional(t.UnionEnum(["album", "single", "ep", "compilation", "live", "unknown"])),
  releaseDate: t.Optional(t.String()),
  popularity: t.Optional(t.Number()),
  stats: t.Optional(MediaStatsSchema),
  explicit: t.Optional(t.Boolean()),
  barcodeId: t.Optional(t.String()),
  numberOfVolumes: t.Optional(t.Number()),
  numberOfItems: t.Optional(t.Number()),
  durationMs: t.Optional(t.Number()),
  copyright: t.Optional(t.String()),
  description: t.Optional(t.String()),
  genre: t.Optional(t.String()),
  accessType: t.Optional(t.String()),
  availability: t.Optional(t.Array(t.String())),
  mediaTags: t.Optional(t.Array(t.String())),
  externalLinks: t.Optional(t.Array(ExternalLinkSchema))
});

export const TrackLyricsSchema = t.Object({
  trackId: t.String(),
  text: t.String(),
  subtitles: t.Optional(t.String()),
  source: t.Optional(t.UnionEnum(["provider", "lrclib"])),
  synced: t.Optional(t.Boolean())
});

export const TrackSummarySchema = t.Object({
  ref: ProviderRefSchema,
  title: t.String(),
  artists: t.Optional(t.Array(ArtistSummarySchema)),
  album: t.Optional(AlbumSummarySchema),
  durationMs: t.Optional(t.Number()),
  explicit: t.Optional(t.Boolean()),
  image: t.Optional(ImageRefSchema),
  popularity: t.Optional(t.Number()),
  stats: t.Optional(MediaStatsSchema),
  trackNumber: t.Optional(t.Number()),
  volumeNumber: t.Optional(t.Number()),
  discNumber: t.Optional(t.Number()),
  version: t.Optional(t.String()),
  description: t.Optional(t.String()),
  releaseDate: t.Optional(t.String()),
  genre: t.Optional(t.String()),
  isrc: t.Optional(t.String()),
  copyright: t.Optional(t.String()),
  bpm: t.Optional(t.Number()),
  key: t.Optional(t.String()),
  keyScale: t.Optional(t.String()),
  accessType: t.Optional(t.String()),
  availability: t.Optional(t.Array(t.String())),
  mediaTags: t.Optional(t.Array(t.String())),
  externalLinks: t.Optional(t.Array(ExternalLinkSchema)),
  createdAt: t.Optional(t.String())
});

export const ArtistDetailSchema = t.Intersect([
  ArtistSummarySchema,
  t.Object({
    biography: t.Optional(ArtistBiographySchema),
    albums: t.Optional(t.Array(AlbumSummarySchema)),
    tracks: t.Optional(t.Array(TrackSummarySchema))
  })
]);

export const AlbumDetailSchema = t.Intersect([
  AlbumSummarySchema,
  t.Object({
    tracks: t.Optional(t.Array(TrackSummarySchema))
  })
]);

export const CatalogPlaylistSummarySchema = AlbumSummarySchema;
export const CatalogPlaylistDetailSchema = AlbumDetailSchema;

export const TrackDetailSchema = t.Intersect([
  TrackSummarySchema,
  t.Object({
    lyrics: t.Optional(TrackLyricsSchema)
  })
]);

export const CatalogPageSchema = t.Object({
  nextCursor: t.Optional(t.String())
});

export function catalogItemResponse(data: TSchema) {
  return t.Object({
    provider: t.UnionEnum(PROVIDER_NAMES),
    id: t.String(),
    data,
    page: t.Optional(CatalogPageSchema)
  });
}

export function catalogQueryResponse(data: TSchema) {
  return t.Object({
    provider: t.UnionEnum(PROVIDER_NAMES),
    query: t.String(),
    data
  });
}

export const SearchSuggestionSchema = t.Object({
  value: t.String(),
  popularity: t.Optional(t.Number())
});

export const SearchHitSchema = t.Union([
  t.Object({
    type: t.Literal("artist"),
    item: ArtistSummarySchema
  }),
  t.Object({
    type: t.Literal("album"),
    item: AlbumSummarySchema
  }),
  t.Object({
    type: t.Literal("track"),
    item: TrackSummarySchema
  })
]);

export const SearchSuggestionsSchema = t.Object({
  suggestions: t.Array(SearchSuggestionSchema),
  directHits: t.Array(SearchHitSchema)
});

export const SearchResultsSchema = t.Object({
  topHits: t.Array(SearchHitSchema),
  tracks: t.Array(TrackSummarySchema),
  albums: t.Array(AlbumSummarySchema),
  artists: t.Array(ArtistSummarySchema)
});

export const ProviderAccessDecisionSchema = t.Union([
  t.Object({ allowed: t.Literal(true) }),
  t.Object({
    allowed: t.Literal(false),
    code: t.String(),
    detail: t.String()
  })
]);

export const ProviderAccessSchema = t.Object({
  provider: t.UnionEnum(PROVIDER_NAMES),
  policy: t.Object({
    catalog: t.UnionEnum(["public", "elevated"]),
    playback: t.UnionEnum(["public", "elevated"]),
    download: t.UnionEnum(["public", "elevated"])
  }),
  catalog: ProviderAccessDecisionSchema,
  playback: ProviderAccessDecisionSchema,
  download: ProviderAccessDecisionSchema
});

export const PlaylistCoverSchema = t.Object({
  key: t.String(),
  url: t.String(),
  width: t.Nullable(t.Number()),
  height: t.Nullable(t.Number()),
  version: t.Number()
});

export const PlaylistSchema = t.Object({
  id: t.String(),
  ownerUserId: t.Number(),
  name: t.String(),
  description: t.Nullable(t.String()),
  cover: t.Nullable(PlaylistCoverSchema),
  isPublic: t.Boolean(),
  trackCount: t.Number(),
  createdAt: t.String(),
  updatedAt: t.String()
});

export const PlaylistItemSchema = t.Object({
  id: t.String(),
  playlistId: t.String(),
  position: t.Number(),
  addedAt: t.String(),
  addedByUserId: t.Nullable(t.Number()),
  provider: t.UnionEnum(PROVIDER_NAMES),
  providerTrackId: t.String(),
  providerUrl: t.Optional(t.String()),
  track: TrackSummarySchema
});

export const PlaylistDetailSchema = t.Intersect([
  PlaylistSchema,
  t.Object({
    tracks: t.Array(PlaylistItemSchema)
  })
]);

export const LikedTrackItemSchema = t.Object({
  provider: t.UnionEnum(PROVIDER_NAMES),
  trackId: t.String(),
  track: TrackSummarySchema,
  likedAt: t.String()
});

export const LikedTracksPageSchema = t.Object({
  data: t.Array(LikedTrackItemSchema),
  page: t.Optional(t.Object({
    nextCursor: t.Optional(t.String())
  }))
});

export const LikedTracksCountResponseSchema = t.Object({
  count: t.Number()
});

export const TrackLikeResponseSchema = t.Intersect([
  LikedTrackItemSchema,
  t.Object({
    liked: t.Literal(true)
  })
]);

export const TrackUnlikeResponseSchema = t.Object({
  liked: t.Literal(false),
  provider: t.UnionEnum(PROVIDER_NAMES),
  trackId: t.String()
});

export const LikedTracksContainsResponseSchema = t.Object({
  liked: t.Boolean(),
  provider: t.UnionEnum(PROVIDER_NAMES),
  trackId: t.String()
});

export const LikedTracksContainsManyResponseSchema = t.Object({
  liked: t.Array(t.Object({
    provider: t.UnionEnum(PROVIDER_NAMES),
    id: t.String(),
    liked: t.Boolean()
  }))
});

export const PlaybackHistoryEntrySchema = t.Object({
  id: t.String(),
  playbackSessionId: t.String(),
  provider: t.UnionEnum(PROVIDER_NAMES),
  providerTrackId: t.String(),
  track: TrackSummarySchema,
  startedAt: t.String(),
  completedAt: t.Nullable(t.String()),
  listenedMs: t.Number(),
  durationMs: t.Number(),
  countedAsPlay: t.Boolean(),
  source: t.Nullable(t.String())
});

export const PlaybackHistoryStatsSchema = t.Object({
  provider: t.UnionEnum(PROVIDER_NAMES),
  providerTrackId: t.String(),
  totalPlays: t.Number(),
  totalListenedMs: t.Number(),
  lastPlayedAt: t.Nullable(t.String())
});

export const PlaybackHistorySummarySchema = t.Object({
  totalPlays: t.Number(),
  totalListenedMs: t.Number(),
  uniqueTracks: t.Number(),
  firstPlayedAt: t.Nullable(t.String()),
  lastPlayedAt: t.Nullable(t.String()),
  byProvider: t.Array(t.Object({
    provider: t.UnionEnum(PROVIDER_NAMES),
    totalPlays: t.Number(),
    totalListenedMs: t.Number(),
    uniqueTracks: t.Number()
  }))
});

export const PlaybackHistoryTopTrackSchema = t.Object({
  provider: t.UnionEnum(PROVIDER_NAMES),
  providerTrackId: t.String(),
  track: TrackSummarySchema,
  totalPlays: t.Number(),
  totalListenedMs: t.Number(),
  lastPlayedAt: t.Nullable(t.String())
});

export const PlaybackHistoryTopArtistSchema = t.Object({
  provider: t.UnionEnum(PROVIDER_NAMES),
  providerArtistId: t.Nullable(t.String()),
  name: t.String(),
  image: t.Optional(ImageRefSchema),
  totalPlays: t.Number(),
  totalListenedMs: t.Number(),
  uniqueTracks: t.Number(),
  lastPlayedAt: t.Nullable(t.String())
});

export const PlaybackProgressAcceptedSchema = t.Object({
  accepted: t.Boolean(),
  tracked: t.Boolean(),
  countedAsPlay: t.Boolean(),
  reason: t.Optional(t.UnionEnum(["playback_history_disabled"]))
});

export const PlaybackLeaseSchema = t.Object({
  provider: t.UnionEnum(PROVIDER_NAMES),
  token: t.String(),
  trackId: t.String(),
  manifestType: t.UnionEnum(["HLS", "MPEG_DASH", "FILE"]),
  manifestUrl: t.String(),
  expiresAt: t.String(),
  previewReason: t.Optional(t.String()),
  trackPresentation: t.Optional(t.String()),
  formats: t.Optional(t.Array(t.String())),
  audioOptions: t.Optional(t.Array(t.Object({
    itag: t.String(),
    codec: t.String(),
    container: t.String(),
    bitrateKbps: t.Optional(t.Number()),
    sampleRateHz: t.Optional(t.Number()),
    filesize: t.Optional(t.Number())
  })))
});
