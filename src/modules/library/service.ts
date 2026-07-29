import { PROVIDER_NAMES, type CatalogProviderClient, type ProviderName, type ProviderRegistry } from "../../providers";
import type { ImageRef, TrackSummary } from "../../types/media";
import type { LibraryRepository } from "./repository";
import type { TrackLikeRef } from "./types";

export class LibraryValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "LibraryValidationError";
  }
}

export class LibraryService {
  constructor(
    private readonly repository: LibraryRepository,
    private readonly providerRegistry: ProviderRegistry
  ) {}

  listLikedTracks(userId: number, limit?: number, cursor?: string) {
    return this.repository.listLikedTracks(userId, this.normalizeLimit(limit), cursor);
  }

  async countLikedTracks(userId: number) {
    return {
      count: await this.repository.countLikedTracks(userId)
    };
  }

  async likeTrack(userId: number, provider: ProviderName, trackId: string) {
    const ref = this.validateRef(provider, trackId);
    const existing = await this.repository.getLikedTrack(userId, ref.provider, ref.id);
    if (existing) {
      return {
        liked: true as const,
        ...existing
      };
    }

    const track = await this.resolveTrack(ref);
    const liked = await this.repository.likeTrack(userId, track);
    return {
      liked: true as const,
      ...liked
    };
  }

  async unlikeTrack(userId: number, provider: ProviderName, trackId: string) {
    const ref = this.validateRef(provider, trackId);
    await this.repository.unlikeTrack(userId, ref.provider, ref.id);

    return {
      liked: false as const,
      provider: ref.provider,
      trackId: ref.id
    };
  }

  async contains(userId: number, provider: ProviderName, trackId: string) {
    const ref = this.validateRef(provider, trackId);
    return {
      liked: await this.repository.contains(userId, ref.provider, ref.id),
      provider: ref.provider,
      trackId: ref.id
    };
  }

  async containsMany(userId: number, tracks: TrackLikeRef[]) {
    const normalized = tracks.map((track) => this.validateRef(track.provider, track.id));
    const liked = await this.repository.containsMany(userId, normalized);

    return normalized.map((track) => ({
      provider: track.provider,
      id: track.id,
      liked: liked.has(`${track.provider}:${track.id}`)
    }));
  }

  private normalizeLimit(limit?: number) {
    if (limit === undefined) {
      return 50;
    }

    return Math.min(Math.max(Math.floor(limit), 1), 100);
  }

  private validateRef(provider: ProviderName, id: string): TrackLikeRef {
    if (!PROVIDER_NAMES.includes(provider)) {
      throw new LibraryValidationError(`provider must be one of: ${PROVIDER_NAMES.join(", ")}`);
    }

    const trimmedId = id.trim();
    if (!trimmedId) {
      throw new LibraryValidationError("track id is required");
    }

    return { provider, id: trimmedId };
  }

  private async resolveTrack(ref: TrackLikeRef) {
    try {
      const client = this.providerRegistry.getCatalogClient(ref.provider);
      const track = await client.getTrack(ref.id);
      if (!track.title?.trim()) {
        throw new LibraryValidationError("Resolved track title is empty");
      }

      return await this.hydrateMissingAlbumImage(client, track);
    } catch (error) {
      if (error instanceof LibraryValidationError) {
        throw error;
      }

      const detail = error instanceof Error ? error.message : "Unknown provider error";
      throw new LibraryValidationError(`Track could not be resolved from provider: ${detail}`);
    }
  }

  private hasImage(image?: ImageRef) {
    return Boolean(image?.url || image?.artworkId);
  }

  private async hydrateMissingAlbumImage(client: CatalogProviderClient, track: TrackSummary) {
    if (!track.album?.ref.id) {
      return track;
    }

    if (this.hasImage(track.album.image)) {
      return {
        ...track,
        image: track.image ?? track.album.image
      };
    }

    const album = await client.getAlbum(track.album.ref.id).catch(() => null);
    if (!album?.image) {
      return track;
    }

    return {
      ...track,
      image: track.image ?? album.image,
      album: {
        ...album,
        ...track.album,
        artists: track.album.artists ?? album.artists,
        image: album.image
      }
    };
  }
}
