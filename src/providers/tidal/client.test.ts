import { describe, expect, it } from "bun:test";
import { TidalClient } from "./client";
import type { TidalHttpClient } from "./http";

describe("TidalClient", () => {
  it("fetches related tracks from the similarTracks relationship endpoint", async () => {
    const requests: Array<{ path: string; query?: Record<string, unknown> }> = [];
    const http = {
      get: async <TResponse>(path: string, query?: Record<string, unknown>) => {
        requests.push({ path, query });
        return {
          data: [{
            id: "456",
            type: "tracks"
          }],
          included: [{
            id: "456",
            type: "tracks",
            attributes: {
              title: "Similar Track",
              duration: 123,
              explicit: false
            },
            relationships: {
              artists: {
                data: [{
                  id: "789",
                  type: "artists"
                }]
              }
            }
          }, {
            id: "789",
            type: "artists",
            attributes: {
              name: "Related Artist"
            }
          }],
          links: {
            next: "https://openapi.tidal.com/v2/tracks/123/relationships/similarTracks?page%5Bcursor%5D=next-cursor"
          }
        } as TResponse;
      }
    } as TidalHttpClient;

    const client = new TidalClient(http);
    const result = await client.getTrackRelated("123", { cursor: "cursor-1" });

    expect(requests).toEqual([{
      path: "tracks/123/relationships/similarTracks",
      query: {
        countryCode: expect.any(String),
        include: ["similarTracks"],
        "page[cursor]": "cursor-1"
      }
    }]);
    expect(result.page?.nextCursor).toBe("next-cursor");
    expect(result.data[0]).toMatchObject({
      ref: {
        provider: "tidal",
        id: "456"
      },
      title: "Similar Track",
      durationMs: 123000,
      artists: [{
        name: "Related Artist"
      }]
    });
  });
});
