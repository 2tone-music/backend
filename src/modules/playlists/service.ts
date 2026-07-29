import type {
  AddPlaylistTrackInput,
  BulkAddPlaylistTracksInput,
  BulkAddSource,
  BulkAddTrackRef,
  CreatePlaylistInput,
  ReorderPlaylistTrackInput,
  UpdatePlaylistInput
} from "./types";
import { PlaylistsRepository } from "./repository";
import { CdnImageValidationError, CdnImagesService, type CdnImageUpload } from "../cdn-images";
import { PROVIDER_NAMES, type ProviderName, type ProviderRegistry } from "../../providers";
import type { TrackSummary } from "../../types/media";

export const PLAYLIST_COVER_MAX_BYTES = 1024 * 1024;
export const PLAYLIST_BULK_ADD_MAX_TRACKS = 2000;

const BULK_RESOLVE_CHUNK_SIZE = 100;

function trackKey(ref: { provider: string; id: string }) {
  return `${ref.provider}:${ref.id}`;
}

export class PlaylistNotFoundError extends Error {
  constructor() {
    super("Playlist not found");
    this.name = "PlaylistNotFoundError";
  }
}

export class PlaylistValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PlaylistValidationError";
  }
}

export class PlaylistsService {
  constructor(
    private readonly repository: PlaylistsRepository,
    private readonly providerRegistry: ProviderRegistry,
    private readonly cdnImagesService: CdnImagesService
  ) {}

  create(userId: number, input: CreatePlaylistInput) {
    return this.repository.create(userId, input);
  }

  listOwned(userId: number) {
    return this.repository.listOwned(userId);
  }

  searchPublic(query?: string) {
    return this.repository.searchPublic(query);
  }

  async getAccessible(playlistId: number, userId: number) {
    const playlist = await this.repository.getAccessible(playlistId, userId);
    if (!playlist) {
      throw new PlaylistNotFoundError();
    }

    return playlist;
  }

  async update(playlistId: number, userId: number, input: UpdatePlaylistInput) {
    const playlist = await this.repository.update(playlistId, userId, input);
    if (!playlist) {
      throw new PlaylistNotFoundError();
    }

    return playlist;
  }

  async delete(playlistId: number, userId: number) {
    const existing = await this.repository.getOwned(playlistId, userId);
    const deleted = await this.repository.delete(playlistId, userId);
    if (!deleted) {
      throw new PlaylistNotFoundError();
    }

    if (existing?.cover?.key) {
      await this.cdnImagesService.removeKey(existing.cover.key);
    }
  }

  async setCover(playlistId: number, userId: number, upload: CdnImageUpload) {
    const existing = await this.repository.getOwned(playlistId, userId);
    if (!existing) {
      throw new PlaylistNotFoundError();
    }

    const version = (existing.cover?.version ?? 0) + 1;
    const rootKey = `playlist-covers/${playlistId}`;
    let cover;

    try {
      cover = await this.cdnImagesService.storeVersionedSquareImageSet({
        ...upload,
        rootKey,
        version,
        maxBytes: PLAYLIST_COVER_MAX_BYTES
      });
    } catch (error) {
      this.rethrowImageValidationError(error, "Cover");
      throw error;
    }

    try {
      const playlist = await this.repository.setCover(playlistId, userId, {
        key: cover.key,
        url: cover.url,
        width: cover.width,
        height: cover.height,
        version
      });
      if (!playlist) {
        throw new PlaylistNotFoundError();
      }

      if (existing.cover?.key && existing.cover.key !== cover.key) {
        await this.cdnImagesService.removeKey(existing.cover.key).catch(() => undefined);
      }

      return playlist;
    } catch (error) {
      await this.cdnImagesService.removeKey(cover.key).catch(() => undefined);
      throw error;
    }
  }

  async clearCover(playlistId: number, userId: number) {
    const existing = await this.repository.getOwned(playlistId, userId);
    if (!existing) {
      throw new PlaylistNotFoundError();
    }

    const playlist = await this.repository.clearCover(playlistId, userId);
    if (!playlist) {
      throw new PlaylistNotFoundError();
    }

    if (existing.cover?.key) {
      await this.cdnImagesService.removeKey(existing.cover.key);
    }

    return playlist;
  }

  async addTrack(playlistId: number, userId: number, input: AddPlaylistTrackInput) {
    const ref = this.validateTrack(input.track);
    const track = await this.resolveCanonicalTrack(ref);
    const playlist = await this.repository.addTrack(playlistId, userId, userId, {
      track,
      position: input.position
    });
    if (!playlist) {
      throw new PlaylistNotFoundError();
    }

    return playlist;
  }

  async bulkAddTracks(playlistId: number, userId: number, input: BulkAddPlaylistTracksInput) {
    const hasTracks = Boolean(input.tracks?.length);
    const hasSource = Boolean(input.source);
    if (hasTracks === hasSource) {
      throw new PlaylistValidationError("Provide exactly one of tracks or source");
    }

    const target = await this.repository.getOwned(playlistId, userId);
    if (!target) {
      throw new PlaylistNotFoundError();
    }

    const candidates = input.tracks
      ? await this.resolveTrackRefs(input.tracks)
      : await this.resolveSourceTracks(input.source!, playlistId, userId);

    if (candidates.length > PLAYLIST_BULK_ADD_MAX_TRACKS) {
      throw new PlaylistValidationError(`Cannot add more than ${PLAYLIST_BULK_ADD_MAX_TRACKS} tracks in one request`);
    }

    const existingKeys = new Set(target.tracks.map((item) => trackKey({ provider: item.provider, id: item.providerTrackId })));
    const onDuplicate = input.onDuplicate ?? "skip";
    const batchKeys = new Set<string>();
    const fresh: TrackSummary[] = [];
    let skippedDuplicates = 0;

    for (const track of candidates) {
      const key = trackKey(track.ref);
      if (onDuplicate === "skip" && (existingKeys.has(key) || batchKeys.has(key))) {
        skippedDuplicates += 1;
        continue;
      }

      batchKeys.add(key);
      fresh.push(track);
    }

    if (fresh.length === 0) {
      return { playlist: target, added: 0, skippedDuplicates };
    }

    const playlist = await this.repository.bulkAppendTracks(playlistId, userId, userId, fresh);
    if (!playlist) {
      throw new PlaylistNotFoundError();
    }

    return { playlist, added: fresh.length, skippedDuplicates };
  }

  async removeTrack(playlistId: number, userId: number, itemId: number) {
    const playlist = await this.repository.removeTrack(playlistId, userId, itemId);
    if (!playlist) {
      throw new PlaylistNotFoundError();
    }

    return playlist;
  }

  async reorderTracks(playlistId: number, userId: number, input: ReorderPlaylistTrackInput[]) {
    if (input.length === 0) {
      throw new PlaylistValidationError("Reorder payload cannot be empty");
    }

    let playlist;
    try {
      playlist = await this.repository.reorderTracks(playlistId, userId, input);
    } catch (error) {
      if (error instanceof Error && error.message.startsWith("Reorder payload")) {
        throw new PlaylistValidationError(error.message);
      }

      throw error;
    }
    if (!playlist) {
      throw new PlaylistNotFoundError();
    }

    return playlist;
  }

  private validateTrack(track: TrackSummary | undefined) {
    const provider = track?.ref?.provider;
    const id = track?.ref?.id;
    if (!provider || !PROVIDER_NAMES.includes(provider)) {
      throw new PlaylistValidationError(`Track ref.provider must be one of: ${PROVIDER_NAMES.join(", ")}`);
    }

    if (!id || id.trim().length === 0) {
      throw new PlaylistValidationError("Track ref.id is required");
    }

    return { provider, id };
  }

  private rethrowImageValidationError(error: unknown, label: string): never | void {
    if (!(error instanceof CdnImageValidationError)) {
      return;
    }

    const detail = error.message.replace(/^Image/, label);
    throw new PlaylistValidationError(detail);
  }

  private async resolveTrackRefs(refs: BulkAddTrackRef[]): Promise<TrackSummary[]> {
    const idsByProvider = new Map<ProviderName, string[]>();
    for (const { ref } of refs) {
      if (!ref?.provider || !PROVIDER_NAMES.includes(ref.provider)) {
        throw new PlaylistValidationError(`Track ref.provider must be one of: ${PROVIDER_NAMES.join(", ")}`);
      }

      if (!ref.id || ref.id.trim().length === 0) {
        throw new PlaylistValidationError("Track ref.id is required");
      }

      const ids = idsByProvider.get(ref.provider) ?? [];
      ids.push(ref.id);
      idsByProvider.set(ref.provider, ids);
    }

    const resolvedByKey = new Map<string, TrackSummary>();
    for (const [provider, ids] of idsByProvider) {
      const resolved = await this.resolveProviderTracks(provider, ids);
      for (const track of resolved) {
        resolvedByKey.set(trackKey(track.ref), track);
      }
    }

    return refs
      .map(({ ref }) => resolvedByKey.get(trackKey(ref)))
      .filter((track): track is TrackSummary => Boolean(track));
  }

  private async resolveProviderTracks(provider: ProviderName, ids: string[]): Promise<TrackSummary[]> {
    const client = this.providerRegistry.getCatalogClient(provider);
    const tracks: TrackSummary[] = [];

    try {
      for (let index = 0; index < ids.length; index += BULK_RESOLVE_CHUNK_SIZE) {
        const chunk = ids.slice(index, index + BULK_RESOLVE_CHUNK_SIZE);
        const result = await client.getTracks(chunk);
        tracks.push(...result.data);
      }
    } catch (error) {
      const detail = error instanceof Error ? error.message : "Unknown provider error";
      throw new PlaylistValidationError(`Tracks could not be resolved from provider: ${detail}`);
    }

    return tracks;
  }

  private async resolveSourceTracks(source: BulkAddSource, playlistId: number, userId: number): Promise<TrackSummary[]> {
    if (source.type === "playlist") {
      const sourceId = Number.parseInt(source.id, 10);
      if (!Number.isFinite(sourceId) || sourceId <= 0) {
        throw new PlaylistValidationError("Invalid source playlist id");
      }

      if (sourceId === playlistId) {
        throw new PlaylistValidationError("Cannot add a playlist to itself");
      }

      const sourcePlaylist = await this.repository.getAccessible(sourceId, userId);
      if (!sourcePlaylist) {
        throw new PlaylistNotFoundError();
      }

      return [...sourcePlaylist.tracks]
        .sort((left, right) => left.position - right.position)
        .map((item) => item.track);
    }

    if (!PROVIDER_NAMES.includes(source.provider)) {
      throw new PlaylistValidationError(`Source provider must be one of: ${PROVIDER_NAMES.join(", ")}`);
    }

    const client = this.providerRegistry.getCatalogClient(source.provider);
    const summaries: TrackSummary[] = [];
    let cursor: string | undefined;

    try {
      do {
        const page = await client.getAlbumTracks(source.id, { cursor });
        summaries.push(...page.data);
        cursor = page.page?.nextCursor;
      } while (cursor && summaries.length < PLAYLIST_BULK_ADD_MAX_TRACKS);
    } catch (error) {
      const detail = error instanceof Error ? error.message : "Unknown provider error";
      throw new PlaylistValidationError(`Album tracks could not be resolved from provider: ${detail}`);
    }

    try {
      const enriched = await this.resolveProviderTracks(source.provider, summaries.map((track) => track.ref.id));
      const byKey = new Map(enriched.map((track) => [trackKey(track.ref), track]));
      return summaries.map((track) => byKey.get(trackKey(track.ref)) ?? track);
    } catch {
      return summaries;
    }
  }

  private async resolveCanonicalTrack(ref: { provider: ProviderName; id: string }) {
    try {
      const track = await this.providerRegistry.getCatalogClient(ref.provider).getTrack(ref.id);
      if (!track.title?.trim()) {
        throw new PlaylistValidationError("Resolved track title is empty");
      }

      return track;
    } catch (error) {
      if (error instanceof PlaylistValidationError) {
        throw error;
      }

      const detail = error instanceof Error ? error.message : "Unknown provider error";
      throw new PlaylistValidationError(`Track could not be resolved from provider: ${detail}`);
    }
  }
}
