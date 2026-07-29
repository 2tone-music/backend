import { and, eq, isNull, lt, or, sql } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import type * as schema from "../../db/schema";
import { ban_targets, flagged_ips, sessions, totp_recovery_codes, user_identities, user_totp, users } from "../../db/schema";

export type UserRole = "user" | "supporter" | "verified" | "admin";
export type UserStatus = "active" | "disabled";
export type IdentityProvider = "discord" | "lastfm";
export type BanTargetType = "discord_id" | "username" | "ip";

export type BanTargetView = {
  id: number;
  targetType: BanTargetType;
  targetValue: string;
  reason: string | null;
  bannedByUserId: number | null;
  createdAt: string;
  revokedAt: string | null;
};

export type IdentityView = {
  provider: IdentityProvider;
  providerUserId: string;
  providerUsername: string | null;
  providerAvatarUrl: string | null;
  linkedAt: string;
  lastLoginAt: string | null;
};

export type UserView = {
  id: number;
  username: string;
  displayName: string;
  avatarUrl: string | null;
  passwordHash: string | null;
  role: UserRole;
  status: UserStatus;
  playbackHistoryEnabled: boolean;
  scrobbleEachRepeat: boolean;
  tidalQuality: string | null;
  soundcloudQuality: string | null;
  youtubeQuality: string | null;
};

export type TotpView = {
  userId: number;
  secret: string;
  confirmedAt: string | null;
  lastUsedStep: number | null;
};

export type SessionView = {
  id: number;
  userId: number;
  username: string;
  displayName: string;
  avatarUrl: string | null;
  role: UserRole;
  status: UserStatus;
  playbackHistoryEnabled: boolean;
  scrobbleEachRepeat: boolean;
  tidalQuality: string | null;
  soundcloudQuality: string | null;
  youtubeQuality: string | null;
  expiresAt: string;
  revokedAt: string | null;
};

export type AuthDatabase = PostgresJsDatabase<typeof schema>;

function userSelection() {
  return {
    id: users.id,
    username: users.username,
    displayName: users.display_name,
    avatarUrl: users.avatar_url,
    passwordHash: users.password_hash,
    role: users.role,
    status: users.status,
    playbackHistoryEnabled: users.playback_history_enabled,
    scrobbleEachRepeat: users.scrobble_each_repeat,
    tidalQuality: users.tidal_quality,
    soundcloudQuality: users.soundcloud_quality,
    youtubeQuality: users.youtube_quality
  };
}

function mapUser(row: ReturnType<typeof userSelection> extends infer _Selection ? {
  id: number;
  username: string;
  displayName: string;
  avatarUrl: string | null;
  passwordHash: string | null;
  role: UserRole;
  status: UserStatus;
  playbackHistoryEnabled: boolean;
  scrobbleEachRepeat: boolean;
  tidalQuality: string | null;
  soundcloudQuality: string | null;
  youtubeQuality: string | null;
} | undefined : never): UserView | null {
  if (!row) return null;
  return row;
}

function normalizeBanTarget(type: BanTargetType, value: string) {
  const trimmed = value.trim();
  return type === "username" ? trimmed.toLowerCase() : trimmed;
}

function mapBanTarget(row: {
  id: number;
  targetType: string;
  targetValue: string;
  reason: string | null;
  bannedByUserId: number | null;
  createdAt: Date;
  revokedAt: Date | null;
} | undefined): BanTargetView | null {
  if (!row) return null;
  return {
    id: row.id,
    targetType: row.targetType as BanTargetType,
    targetValue: row.targetValue,
    reason: row.reason,
    bannedByUserId: row.bannedByUserId,
    createdAt: row.createdAt.toISOString(),
    revokedAt: row.revokedAt?.toISOString() ?? null
  };
}

export class AuthRepository {
  constructor(private readonly db: AuthDatabase) {}

  async countUsers() {
    const row = await this.db.select({ count: sql<number>`count(*)::int` }).from(users).then((rows) => rows[0]);
    return row?.count ?? 0;
  }

  async findUserById(userId: number): Promise<UserView | null> {
    const row = await this.db.select(userSelection()).from(users).where(eq(users.id, userId)).limit(1).then((rows) => rows[0]);
    return mapUser(row);
  }

  async findUserByUsername(username: string): Promise<UserView | null> {
    const row = await this.db.select(userSelection()).from(users).where(eq(users.username, username)).limit(1).then((rows) => rows[0]);
    return mapUser(row);
  }

  async findUserByDiscordId(discordId: string): Promise<UserView | null> {
    const row = await this.db
      .select(userSelection())
      .from(user_identities)
      .innerJoin(users, eq(user_identities.user_id, users.id))
      .where(and(
        eq(user_identities.provider, "discord"),
        eq(user_identities.provider_user_id, discordId)
      ))
      .limit(1)
      .then((rows) => rows[0]);

    return mapUser(row);
  }

  async listUserIdentities(userId: number): Promise<IdentityView[]> {
    const rows = await this.db
      .select({
        provider: user_identities.provider,
        providerUserId: user_identities.provider_user_id,
        providerUsername: user_identities.provider_username,
        providerAvatarUrl: user_identities.provider_avatar_url,
        linkedAt: user_identities.created_at,
        lastLoginAt: user_identities.last_login_at
      })
      .from(user_identities)
      .where(eq(user_identities.user_id, userId));

    return rows.map((row) => ({
      provider: row.provider,
      providerUserId: row.providerUserId,
      providerUsername: row.providerUsername,
      providerAvatarUrl: row.providerAvatarUrl,
      linkedAt: row.linkedAt.toISOString(),
      lastLoginAt: row.lastLoginAt?.toISOString() ?? null
    }));
  }

  async updateUserProfile(userId: number, input: {
    username?: string;
    displayName?: string;
    avatarUrl?: string | null;
  }): Promise<UserView | null> {
    const values: Partial<typeof users.$inferInsert> = {
      updated_at: new Date()
    };

    if (input.username !== undefined) {
      values.username = input.username;
    }
    if (input.displayName !== undefined) {
      values.display_name = input.displayName;
    }
    if (input.avatarUrl !== undefined) {
      values.avatar_url = input.avatarUrl;
    }

    const [row] = await this.db.update(users)
      .set(values)
      .where(eq(users.id, userId))
      .returning(userSelection());

    return mapUser(row);
  }

  async updatePlaybackQuality(userId: number, input: {
    tidalQuality?: string;
    soundcloudQuality?: string;
    youtubeQuality?: string;
  }): Promise<UserView | null> {
    const values: Partial<typeof users.$inferInsert> = {
      updated_at: new Date()
    };

    if (input.tidalQuality !== undefined) {
      values.tidal_quality = input.tidalQuality;
    }
    if (input.soundcloudQuality !== undefined) {
      values.soundcloud_quality = input.soundcloudQuality;
    }
    if (input.youtubeQuality !== undefined) {
      values.youtube_quality = input.youtubeQuality;
    }

    const [row] = await this.db.update(users)
      .set(values)
      .where(eq(users.id, userId))
      .returning(userSelection());

    return mapUser(row);
  }

  async createPasswordUser(input: {
    username: string;
    displayName: string;
    passwordHash: string;
    avatarUrl?: string | null;
  }): Promise<UserView> {
    const role: UserRole = await this.countUsers() === 0 ? "admin" : "user";
    const inserted = await this.db.insert(users).values({
      username: input.username,
      display_name: input.displayName,
      password_hash: input.passwordHash,
      avatar_url: input.avatarUrl ?? null,
      role,
      status: "active",
      created_at: new Date(),
      updated_at: new Date()
    }).returning(userSelection());

    return inserted[0]!;
  }

  async createDiscordLinkedUser(input: {
    discordId: string;
    discordUsername: string;
    discordAvatarUrl?: string | null;
    username?: string;
    displayName?: string;
    role?: UserRole;
  }): Promise<UserView> {
    return await this.db.transaction(async (tx) => {
      const existing = await tx
        .select(userSelection())
        .from(user_identities)
        .innerJoin(users, eq(user_identities.user_id, users.id))
        .where(and(
          eq(user_identities.provider, "discord"),
          eq(user_identities.provider_user_id, input.discordId)
        ))
        .limit(1)
        .then((rows) => rows[0]);

      if (existing) {
        if (input.role && input.role !== existing.role) {
          const [updated] = await tx.update(users)
            .set({ role: input.role, updated_at: new Date() })
            .where(eq(users.id, existing.id))
            .returning(userSelection());
          return updated!;
        }

        return existing;
      }

      const username = input.username?.trim()
        ? input.username.trim().toLowerCase()
        : await this.generateUniqueUsername(input.displayName ?? input.discordUsername, input.discordId);
      const insertedUsers = await tx.insert(users).values({
        username,
        display_name: input.displayName?.trim() || input.discordUsername,
        avatar_url: input.discordAvatarUrl ?? null,
        password_hash: null,
        role: input.role ?? "user",
        status: "active",
        created_at: new Date(),
        updated_at: new Date()
      }).returning(userSelection());
      const user = insertedUsers[0]!;

      await tx.insert(user_identities).values({
        user_id: user.id,
        provider: "discord",
        provider_user_id: input.discordId,
        provider_username: input.discordUsername,
        provider_avatar_url: input.discordAvatarUrl ?? null,
        created_at: new Date(),
        updated_at: new Date()
      });

      return user;
    });
  }

  async updateUserRole(userId: number, role: UserRole): Promise<UserView | null> {
    const [row] = await this.db.update(users)
      .set({ role, updated_at: new Date() })
      .where(eq(users.id, userId))
      .returning(userSelection());

    return mapUser(row);
  }

  async updateUserStatus(userId: number, status: UserStatus): Promise<UserView | null> {
    const [row] = await this.db.update(users)
      .set({ status, updated_at: new Date() })
      .where(eq(users.id, userId))
      .returning(userSelection());

    return mapUser(row);
  }

  async setPasswordHash(userId: number, passwordHash: string): Promise<UserView | null> {
    const [row] = await this.db.update(users)
      .set({ password_hash: passwordHash, updated_at: new Date() })
      .where(eq(users.id, userId))
      .returning(userSelection());

    return mapUser(row);
  }

  async createOrUpdateDiscordUser(input: {
    discordId: string;
    discordUsername: string;
    discordAvatarUrl: string | null;
    accessToken?: string;
    refreshToken?: string;
    tokenExpiresAt?: Date | null;
  }): Promise<UserView> {
    return await this.db.transaction(async (tx) => {
      const existing = await tx
        .select(userSelection())
        .from(user_identities)
        .innerJoin(users, eq(user_identities.user_id, users.id))
        .where(and(
          eq(user_identities.provider, "discord"),
          eq(user_identities.provider_user_id, input.discordId)
        ))
        .limit(1)
        .then((rows) => rows[0]);

      if (existing) {
        await tx.update(user_identities)
          .set({
            provider_username: input.discordUsername,
            provider_avatar_url: input.discordAvatarUrl,
            access_token: input.accessToken ?? null,
            refresh_token: input.refreshToken ?? null,
            token_expires_at: input.tokenExpiresAt ?? null,
            updated_at: new Date(),
            last_login_at: new Date()
          })
          .where(and(
            eq(user_identities.provider, "discord"),
            eq(user_identities.provider_user_id, input.discordId)
          ));
        await tx.update(users)
          .set({
            avatar_url: input.discordAvatarUrl ?? existing.avatarUrl,
            last_login_at: new Date(),
            updated_at: new Date()
          })
          .where(eq(users.id, existing.id));
        return existing;
      }

      const role: UserRole = await this.countUsers() === 0 ? "admin" : "user";
      const username = await this.generateUniqueUsername(input.discordUsername, input.discordId);
      const insertedUsers = await tx.insert(users).values({
        username,
        display_name: input.discordUsername,
        avatar_url: input.discordAvatarUrl,
        password_hash: null,
        role,
        status: "active",
        created_at: new Date(),
        updated_at: new Date(),
        last_login_at: new Date()
      }).returning(userSelection());
      const user = insertedUsers[0]!;

      await tx.insert(user_identities).values({
        user_id: user.id,
        provider: "discord",
        provider_user_id: input.discordId,
        provider_username: input.discordUsername,
        provider_avatar_url: input.discordAvatarUrl,
        access_token: input.accessToken ?? null,
        refresh_token: input.refreshToken ?? null,
        token_expires_at: input.tokenExpiresAt ?? null,
        created_at: new Date(),
        updated_at: new Date(),
        last_login_at: new Date()
      });

      return user;
    });
  }

  async createSession(input: {
    userId: number;
    sessionHash: string;
    createdAt: Date;
    expiresAt: Date;
    ipAddress?: string;
    userAgent?: string;
  }) {
    const inserted = await this.db.insert(sessions).values({
      user_id: input.userId,
      token_hash: input.sessionHash,
      created_at: input.createdAt,
      expires_at: input.expiresAt,
      revoked_at: null,
      last_seen_at: input.createdAt,
      ip_address: input.ipAddress ?? null,
      user_agent: input.userAgent ?? null
    }).returning({ id: sessions.id });
    return inserted[0]!;
  }

  async findSessionByTokenHash(tokenHash: string): Promise<SessionView | null> {
    const row = await this.db
      .select({
        id: sessions.id,
        userId: sessions.user_id,
        username: users.username,
        displayName: users.display_name,
        avatarUrl: users.avatar_url,
        role: users.role,
        status: users.status,
        playbackHistoryEnabled: users.playback_history_enabled,
        scrobbleEachRepeat: users.scrobble_each_repeat,
        tidalQuality: users.tidal_quality,
        soundcloudQuality: users.soundcloud_quality,
        youtubeQuality: users.youtube_quality,
        expiresAt: sessions.expires_at,
        revokedAt: sessions.revoked_at
      })
      .from(sessions)
      .innerJoin(users, eq(sessions.user_id, users.id))
      .where(eq(sessions.token_hash, tokenHash))
      .limit(1)
      .then((rows) => rows[0]);

    if (!row) return null;
    return {
      ...row,
      expiresAt: row.expiresAt.toISOString(),
      revokedAt: row.revokedAt?.toISOString() ?? null
    };
  }

  async revokeSessionByTokenHash(tokenHash: string, revokedAt: Date) {
    await this.db.update(sessions).set({ revoked_at: revokedAt }).where(eq(sessions.token_hash, tokenHash));
  }

  async touchSessionLastSeen(sessionId: number, seenAt: Date) {
    await this.db.update(sessions).set({ last_seen_at: seenAt }).where(eq(sessions.id, sessionId));
  }

  async findActiveBan(type: BanTargetType, value: string): Promise<BanTargetView | null> {
    const row = await this.db
      .select({
        id: ban_targets.id,
        targetType: ban_targets.target_type,
        targetValue: ban_targets.target_value,
        reason: ban_targets.reason,
        bannedByUserId: ban_targets.banned_by_user_id,
        createdAt: ban_targets.created_at,
        revokedAt: ban_targets.revoked_at
      })
      .from(ban_targets)
      .where(and(
        eq(ban_targets.target_type, type),
        eq(ban_targets.target_value, normalizeBanTarget(type, value)),
        isNull(ban_targets.revoked_at)
      ))
      .limit(1)
      .then((rows) => rows[0]);

    return mapBanTarget(row);
  }

  async findActiveBans(targets: Array<{ type: BanTargetType; value: string | null | undefined }>): Promise<BanTargetView[]> {
    const normalized = targets
      .map((target) => target.value?.trim() ? {
        type: target.type,
        value: normalizeBanTarget(target.type, target.value)
      } : null)
      .filter((target): target is { type: BanTargetType; value: string } => Boolean(target));

    if (normalized.length === 0) return [];

    const rows = await this.db
      .select({
        id: ban_targets.id,
        targetType: ban_targets.target_type,
        targetValue: ban_targets.target_value,
        reason: ban_targets.reason,
        bannedByUserId: ban_targets.banned_by_user_id,
        createdAt: ban_targets.created_at,
        revokedAt: ban_targets.revoked_at
      })
      .from(ban_targets)
      .where(and(
        isNull(ban_targets.revoked_at),
        or(...normalized.map((target) => and(
          eq(ban_targets.target_type, target.type),
          eq(ban_targets.target_value, target.value)
        )))
      ));

    return rows.map((row) => mapBanTarget(row)!);
  }

  async flagIp(ipAddress: string, reason: string | null) {
    await this.db.insert(flagged_ips)
      .values({ ip_address: ipAddress, reason })
      .onConflictDoUpdate({
        target: flagged_ips.ip_address,
        set: {
          hit_count: sql`${flagged_ips.hit_count} + 1`,
          last_seen_at: new Date()
        }
      });
  }

  async touchFlaggedIp(ipAddress: string): Promise<{ hitCount: number; reason: string | null } | null> {
    const [row] = await this.db.update(flagged_ips)
      .set({
        hit_count: sql`${flagged_ips.hit_count} + 1`,
        last_seen_at: new Date()
      })
      .where(eq(flagged_ips.ip_address, ipAddress))
      .returning({
        hitCount: flagged_ips.hit_count,
        reason: flagged_ips.reason
      });

    return row ?? null;
  }

  async upsertBanTarget(input: {
    type: BanTargetType;
    value: string;
    reason?: string | null;
    bannedByUserId?: number | null;
  }): Promise<BanTargetView> {
    const now = new Date();
    const targetValue = normalizeBanTarget(input.type, input.value);
    const [row] = await this.db.insert(ban_targets)
      .values({
        target_type: input.type,
        target_value: targetValue,
        reason: input.reason?.trim() || null,
        banned_by_user_id: input.bannedByUserId ?? null,
        created_at: now,
        revoked_at: null
      })
      .onConflictDoUpdate({
        target: [ban_targets.target_type, ban_targets.target_value],
        set: {
          reason: input.reason?.trim() || null,
          banned_by_user_id: input.bannedByUserId ?? null,
          created_at: now,
          revoked_at: null
        }
      })
      .returning({
        id: ban_targets.id,
        targetType: ban_targets.target_type,
        targetValue: ban_targets.target_value,
        reason: ban_targets.reason,
        bannedByUserId: ban_targets.banned_by_user_id,
        createdAt: ban_targets.created_at,
        revokedAt: ban_targets.revoked_at
      });

    return mapBanTarget(row)!;
  }

  async revokeActiveBan(type: BanTargetType, value: string): Promise<BanTargetView | null> {
    const [row] = await this.db.update(ban_targets)
      .set({ revoked_at: new Date() })
      .where(and(
        eq(ban_targets.target_type, type),
        eq(ban_targets.target_value, normalizeBanTarget(type, value)),
        isNull(ban_targets.revoked_at)
      ))
      .returning({
        id: ban_targets.id,
        targetType: ban_targets.target_type,
        targetValue: ban_targets.target_value,
        reason: ban_targets.reason,
        bannedByUserId: ban_targets.banned_by_user_id,
        createdAt: ban_targets.created_at,
        revokedAt: ban_targets.revoked_at
      });

    return mapBanTarget(row);
  }

  async revokeActiveSessionsForUser(userId: number, revokedAt: Date) {
    await this.db.update(sessions)
      .set({ revoked_at: revokedAt })
      .where(and(
        eq(sessions.user_id, userId),
        isNull(sessions.revoked_at)
      ));
  }

  async revokeActiveSessionsForIp(ipAddress: string, revokedAt: Date) {
    await this.db.update(sessions)
      .set({ revoked_at: revokedAt })
      .where(and(
        eq(sessions.ip_address, ipAddress),
        isNull(sessions.revoked_at)
      ));
  }

  async findTotpByUserId(userId: number): Promise<TotpView | null> {
    const row = await this.db
      .select({
        userId: user_totp.user_id,
        secret: user_totp.secret,
        confirmedAt: user_totp.confirmed_at,
        lastUsedStep: user_totp.last_used_step
      })
      .from(user_totp)
      .where(eq(user_totp.user_id, userId))
      .limit(1)
      .then((rows) => rows[0]);

    if (!row) return null;
    return {
      ...row,
      confirmedAt: row.confirmedAt?.toISOString() ?? null
    };
  }

  async upsertPendingTotp(userId: number, secret: string) {
    const now = new Date();
    await this.db.insert(user_totp)
      .values({
        user_id: userId,
        secret,
        confirmed_at: null,
        last_used_step: null,
        created_at: now,
        updated_at: now
      })
      .onConflictDoUpdate({
        target: user_totp.user_id,
        set: {
          secret,
          confirmed_at: null,
          last_used_step: null,
          updated_at: now
        }
      });
  }

  async confirmTotp(userId: number, confirmedAt: Date) {
    const rows = await this.db.update(user_totp)
      .set({ confirmed_at: confirmedAt, updated_at: confirmedAt })
      .where(and(
        eq(user_totp.user_id, userId),
        isNull(user_totp.confirmed_at)
      ))
      .returning({ id: user_totp.id });
    return rows.length > 0;
  }

  async markTotpStepUsed(userId: number, step: number) {
    const rows = await this.db.update(user_totp)
      .set({ last_used_step: step, updated_at: new Date() })
      .where(and(
        eq(user_totp.user_id, userId),
        or(
          isNull(user_totp.last_used_step),
          lt(user_totp.last_used_step, step)
        )
      ))
      .returning({ id: user_totp.id });
    return rows.length > 0;
  }

  async deleteTotp(userId: number) {
    await this.db.transaction(async (tx) => {
      await tx.delete(totp_recovery_codes).where(eq(totp_recovery_codes.user_id, userId));
      await tx.delete(user_totp).where(eq(user_totp.user_id, userId));
    });
  }

  async replaceRecoveryCodes(userId: number, codeHashes: string[]) {
    await this.db.transaction(async (tx) => {
      await tx.delete(totp_recovery_codes).where(eq(totp_recovery_codes.user_id, userId));
      if (codeHashes.length > 0) {
        await tx.insert(totp_recovery_codes).values(codeHashes.map((codeHash) => ({
          user_id: userId,
          code_hash: codeHash
        })));
      }
    });
  }

  async consumeRecoveryCode(userId: number, codeHash: string) {
    const rows = await this.db.update(totp_recovery_codes)
      .set({ used_at: new Date() })
      .where(and(
        eq(totp_recovery_codes.user_id, userId),
        eq(totp_recovery_codes.code_hash, codeHash),
        isNull(totp_recovery_codes.used_at)
      ))
      .returning({ id: totp_recovery_codes.id });
    return rows.length > 0;
  }

  async countUnusedRecoveryCodes(userId: number) {
    const row = await this.db
      .select({ count: sql<number>`count(*)::int` })
      .from(totp_recovery_codes)
      .where(and(
        eq(totp_recovery_codes.user_id, userId),
        isNull(totp_recovery_codes.used_at)
      ))
      .then((rows) => rows[0]);
    return row?.count ?? 0;
  }

  private async generateUniqueUsername(displayName: string, discordId: string) {
    const base = displayName
      .toLowerCase()
      .replace(/[^a-z0-9_]/g, "_")
      .replace(/_+/g, "_")
      .replace(/^_+|_+$/g, "")
      .slice(0, 24) || "user";
    const candidates = [
      base,
      `${base}_${discordId.slice(-4)}`,
      `${base}_${discordId.slice(-6)}`
    ];

    for (const candidate of candidates) {
      if (!await this.findUserByUsername(candidate) && !await this.findActiveBan("username", candidate)) {
        return candidate;
      }
    }

    for (let suffix = 2; suffix < 1000; suffix += 1) {
      const candidate = `${base.slice(0, 28)}_${suffix}`;
      if (!await this.findUserByUsername(candidate) && !await this.findActiveBan("username", candidate)) {
        return candidate;
      }
    }

    throw new Error("Unable to generate unique username");
  }
}
