import { describe, expect, it } from "bun:test";
import { Value } from "@sinclair/typebox/value";
import { t } from "elysia";
import { PlaylistDetailSchema } from "../../types/response-schemas";
import { PlaylistsRepository } from "./repository";

const createdPlaylistRow = {
  id: 2,
  owner_user_id: 1,
  name: "playlist one",
  description: "test",
  is_public: true,
  created_at: new Date("2026-06-16T15:53:34.311Z"),
  updated_at: new Date("2026-06-16T15:53:34.309Z")
};

function createRepository() {
  const database = {
    insert: () => ({
      values: () => ({
        returning: async () => [createdPlaylistRow]
      })
    })
  };

  return new PlaylistsRepository(database as never);
}

describe("PlaylistsRepository", () => {
  it("returns a detail-shaped playlist after creation", async () => {
    const repository = createRepository();

    const playlist = await repository.create(1, {
      name: "playlist one",
      description: "test",
      isPublic: true
    });

    expect(playlist.tracks).toEqual([]);
    expect(Value.Check(t.Object({ playlist: PlaylistDetailSchema }), { playlist })).toBe(true);
  });
});
