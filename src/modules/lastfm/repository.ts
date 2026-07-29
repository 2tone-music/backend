import { and, eq } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import type * as schema from "../../db/schema";
import { user_identities, users } from "../../db/schema";

export type LastfmIdentity = {
  lastfmUserId: string;
  username: string | null;
  avatarUrl: string | null;
  sessionKey: string | null;
  linkedAt: string;
};

export type LastfmDatabase = PostgresJsDatabase<typeof schema>;

export class LastfmRepository {
  constructor(private readonly db: LastfmDatabase) {}

  async upsertLastfmIdentity(userId: number, input: {
    lastfmUserId: string;
    username: string | null;
    avatarUrl: string | null;
    sessionKey: string;
  }) {
    const now = new Date();
    await this.db.insert(user_identities)
      .values({
        user_id: userId,
        provider: "lastfm",
        provider_user_id: input.lastfmUserId,
        provider_username: input.username,
        provider_avatar_url: input.avatarUrl,
        access_token: input.sessionKey,
        created_at: now,
        updated_at: now,
        last_login_at: now
      })
      .onConflictDoUpdate({
        target: [user_identities.user_id, user_identities.provider],
        set: {
          provider_user_id: input.lastfmUserId,
          provider_username: input.username,
          provider_avatar_url: input.avatarUrl,
          access_token: input.sessionKey,
          updated_at: now,
          last_login_at: now
        }
      });
  }

  async deleteLastfmIdentity(userId: number) {
    await this.db.delete(user_identities)
      .where(and(
        eq(user_identities.user_id, userId),
        eq(user_identities.provider, "lastfm")
      ));
  }

  async setScrobbleEachRepeat(userId: number, enabled: boolean) {
    const [row] = await this.db.update(users)
      .set({
        scrobble_each_repeat: enabled,
        updated_at: new Date()
      })
      .where(eq(users.id, userId))
      .returning({ scrobbleEachRepeat: users.scrobble_each_repeat });

    return row?.scrobbleEachRepeat ?? false;
  }

  async getLastfmIdentity(userId: number): Promise<LastfmIdentity | null> {
    const row = await this.db
      .select({
        lastfmUserId: user_identities.provider_user_id,
        username: user_identities.provider_username,
        avatarUrl: user_identities.provider_avatar_url,
        sessionKey: user_identities.access_token,
        linkedAt: user_identities.created_at
      })
      .from(user_identities)
      .where(and(
        eq(user_identities.user_id, userId),
        eq(user_identities.provider, "lastfm")
      ))
      .limit(1)
      .then((rows) => rows[0]);

    if (!row) return null;
    return {
      ...row,
      linkedAt: row.linkedAt.toISOString()
    };
  }
}
