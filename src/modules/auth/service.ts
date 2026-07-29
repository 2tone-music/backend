import { authConfig, discordConfig } from "../../config";
import { sendAuditWebhook } from "../../lib/audit";
import { logger } from "../../lib/logger";
import { MemoryRateLimiter } from "../../lib/rate-limit";
import { buildOtpauthUri, generateRecoveryCodes, generateTotpSecret, normalizeRecoveryCode, verifyTotp } from "../../lib/totp";
import type { AuthRepository, BanTargetType, BanTargetView, IdentityView, SessionView, UserRole, UserView } from "./repository";

type DiscordTokenResponse = {
  access_token: string;
  refresh_token?: string;
  token_type: string;
  expires_in?: number;
};

type DiscordUserResponse = {
  id: string;
  username: string;
  global_name?: string | null;
  discriminator?: string;
  avatar: string | null;
};

function sha256(value: string) {
  const hasher = new Bun.CryptoHasher("sha256");
  return hasher.update(value).digest("hex");
}

function randomToken(bytes = 32) {
  const buffer = new Uint8Array(bytes);
  return crypto.getRandomValues(buffer).toHex();
}

function futureDate(seconds: number) {
  return new Date(Date.now() + seconds * 1000);
}

function normalizeUsername(value: string) {
  return value.trim().toLowerCase();
}

function normalizeBanTarget(type: BanTargetType, value: string) {
  const trimmed = value.trim();
  return type === "username" ? normalizeUsername(trimmed) : trimmed;
}

function publicUser(user: UserView) {
  return {
    id: user.id,
    username: user.username,
    displayName: user.displayName,
    avatarUrl: user.avatarUrl,
    role: user.role,
    status: user.status,
    playbackHistoryEnabled: user.playbackHistoryEnabled,
    scrobbleEachRepeat: user.scrobbleEachRepeat,
    tidalQuality: user.tidalQuality,
    soundcloudQuality: user.soundcloudQuality,
    youtubeQuality: user.youtubeQuality
  };
}

type OauthState = {
  redirectPath?: string;
  createdAt: number;
  purpose?: "login" | "password_recovery";
  username?: string;
};

export type TotpErrorCode = "totp_required" | "totp_invalid" | "totp_rate_limited";

export class TotpError extends Error {
  constructor(message: string, readonly code: TotpErrorCode) {
    super(message);
    this.name = "TotpError";
  }
}

export class AuthService {
  private lastSeenWriteAt = new Map<string, number>();
  private oauthState = new Map<string, OauthState>();
  private passwordRecoverySessions = new Map<string, number>();
  private readonly totpAttemptLimiter = new MemoryRateLimiter(10, 5 * 60 * 1000);
  private userSessionsRevokedListeners: Array<(userId: number) => void> = [];

  constructor(private readonly repository: AuthRepository) {}

  onUserSessionsRevoked(listener: (userId: number) => void) {
    this.userSessionsRevokedListeners.push(listener);
  }

  private notifyUserSessionsRevoked(userId: number) {
    for (const listener of this.userSessionsRevokedListeners) {
      listener(userId);
    }
  }

  async registerWithPassword(input: {
    username: string;
    password: string;
    displayName?: string;
    ip?: string;
    userAgent?: string;
  }) {
    const username = normalizeUsername(input.username);
    this.validateUsername(username);
    this.validatePassword(input.password);
    await this.assertNotBanned({
      username,
      ip: input.ip
    });

    const existing = await this.repository.findUserByUsername(username);
    if (existing) {
      throw new Error("Username is already taken");
    }

    const passwordHash = await Bun.password.hash(input.password);
    const user = await this.repository.createPasswordUser({
      username,
      displayName: input.displayName?.trim() || username,
      passwordHash
    });
    const session = await this.issueSession(user, input.ip, input.userAgent);
    return {
      user: publicUser(user),
      ...session
    };
  }

  async loginWithPassword(input: {
    username: string;
    password: string;
    totpCode?: string;
    ip?: string;
    userAgent?: string;
  }) {
    const username = normalizeUsername(input.username);
    await this.assertNotBanned({
      username,
      ip: input.ip
    });

    const user = await this.repository.findUserByUsername(username);
    if (!user || !user.passwordHash) {
      throw new Error("Invalid username or password");
    }
    await this.assertUserNotBanned(user, input.ip);

    if (user.status !== "active") {
      throw new Error("User is disabled");
    }

    const valid = await Bun.password.verify(input.password, user.passwordHash);
    if (!valid) {
      throw new Error("Invalid username or password");
    }

    await this.enforceTotp(user, input.totpCode);

    const session = await this.issueSession(user, input.ip, input.userAgent);
    return {
      user: publicUser(user),
      ...session
    };
  }

  beginDiscordAuth(redirectPath?: string) {
    return this.createDiscordAuthState({
      redirectPath,
      purpose: "login"
    });
  }

  beginDiscordPasswordRecovery(input: { username: string; redirectPath?: string }) {
    const username = normalizeUsername(input.username);
    this.validateUsername(username);

    return this.createDiscordAuthState({
      redirectPath: input.redirectPath,
      purpose: "password_recovery",
      username
    });
  }

  private createDiscordAuthState(stateData: Omit<OauthState, "createdAt">) {
    const state = randomToken(16);
    this.oauthState.set(state, {
      ...stateData,
      createdAt: Date.now()
    });

    const url = new URL(`${discordConfig.apiBaseUrl}/oauth2/authorize`);
    url.searchParams.set("response_type", "code");
    url.searchParams.set("client_id", discordConfig.clientId);
    url.searchParams.set("redirect_uri", discordConfig.redirectUri);
    url.searchParams.set("scope", "identify");
    url.searchParams.set("state", state);

    return { url: url.toString(), state };
  }

  async completeDiscordAuth(input: { code: string; state: string; ip?: string; userAgent?: string }) {
    const stateData = this.oauthState.get(input.state);
    this.oauthState.delete(input.state);
    if (!stateData || Date.now() - stateData.createdAt > 10 * 60 * 1000) {
      throw new Error("Invalid or expired OAuth state");
    }

    const token = await this.exchangeCodeForToken(input.code);
    const discordUser = await this.fetchDiscordUser(token.access_token, token.token_type);
    const displayName = discordUser.global_name?.trim()
      || `${discordUser.username}${discordUser.discriminator && discordUser.discriminator !== "0" ? `#${discordUser.discriminator}` : ""}`;
    const avatarUrl = discordUser.avatar
      ? `https://cdn.discordapp.com/avatars/${discordUser.id}/${discordUser.avatar}.png`
      : null;
    await this.assertNotBanned({
      discordId: discordUser.id,
      ip: input.ip
    });

    if (stateData.purpose === "password_recovery") {
      const user = await this.repository.findUserByDiscordId(discordUser.id);
      if (!user || user.username !== stateData.username) {
        throw new Error("Discord account is not linked to that 2tone user");
      }
      await this.assertNotBanned({
        discordId: discordUser.id,
        username: user.username,
        ip: input.ip
      });

      if (user.status !== "active") {
        throw new Error("User is disabled");
      }

      const session = await this.issueSession(user, input.ip, input.userAgent);
      this.passwordRecoverySessions.set(sha256(session.sessionToken), Date.now() + 10 * 60 * 1000);

      return {
        allowed: true as const,
        user: publicUser(user),
        redirectPath: stateData.redirectPath,
        ...session
      };
    }

    const user = await this.repository.createOrUpdateDiscordUser({
      discordId: discordUser.id,
      discordUsername: displayName,
      discordAvatarUrl: avatarUrl,
      accessToken: token.access_token,
      refreshToken: token.refresh_token,
      tokenExpiresAt: token.expires_in ? futureDate(token.expires_in) : null
    });
    await this.assertNotBanned({
      discordId: discordUser.id,
      username: user.username,
      ip: input.ip,
      userId: user.id
    });

    if (user.status !== "active") {
      throw new Error("User is disabled");
    }

    const session = await this.issueSession(user, input.ip, input.userAgent);
    return {
      allowed: true as const,
      user: publicUser(user),
      redirectPath: stateData.redirectPath,
      ...session
    };
  }

  async resolveSession(token: string) {
    const tokenHash = sha256(token);
    const row = await this.repository.findSessionByTokenHash(tokenHash);
    if (!row || row.revokedAt || row.status !== "active" || new Date(row.expiresAt).getTime() < Date.now()) {
      return null;
    }

    try {
      await this.assertSessionUserNotBanned(row);
    } catch {
      return null;
    }

    this.touchLastSeen(row.id, tokenHash);
    return row;
  }

  async me(rawToken: string) {
    return this.resolveSession(rawToken);
  }

  async logout(rawToken: string) {
    const tokenHash = sha256(rawToken);
    await this.repository.revokeSessionByTokenHash(tokenHash, new Date());
    this.lastSeenWriteAt.delete(tokenHash);
  }

  async setPassword(rawToken: string, input: { currentPassword?: string; newPassword: string }) {
    const session = await this.resolveSession(rawToken);
    if (!session) {
      throw new Error("Invalid or expired token");
    }

    this.validatePassword(input.newPassword);
    const user = await this.repository.findUserById(session.userId);
    if (!user) {
      throw new Error("User not found");
    }

    const recoveryVerified = this.consumePasswordRecoverySession(rawToken);
    if (user.passwordHash && !recoveryVerified) {
      if (!input.currentPassword) {
        throw new Error("Current password is required");
      }

      const valid = await Bun.password.verify(input.currentPassword, user.passwordHash);
      if (!valid) {
        throw new Error("Current password is incorrect");
      }
    }

    const passwordHash = await Bun.password.hash(input.newPassword);
    const updated = await this.repository.setPasswordHash(user.id, passwordHash);
    if (!updated) {
      throw new Error("User not found");
    }

    return {
      user: publicUser(updated)
    };
  }

  async updatePlaybackQuality(userId: number, input: {
    tidalQuality?: string;
    soundcloudQuality?: string;
    youtubeQuality?: string;
  }) {
    const updated = await this.repository.updatePlaybackQuality(userId, input);
    if (!updated) {
      throw new Error("User not found");
    }

    return {
      tidalQuality: updated.tidalQuality,
      soundcloudQuality: updated.soundcloudQuality,
      youtubeQuality: updated.youtubeQuality
    };
  }

  async getAccount(rawToken: string) {
    const session = await this.resolveSession(rawToken);
    if (!session) {
      throw new Error("Invalid or expired token");
    }

    const user = await this.repository.findUserById(session.userId);
    if (!user) {
      throw new Error("User not found");
    }

    const identities = await this.repository.listUserIdentities(user.id);

    return {
      user: publicUser(user),
      account: await this.accountCapabilities(user, identities),
      identities: identities.map((identity) => this.publicIdentity(identity))
    };
  }

  async updateAccount(rawToken: string, input: {
    username?: string;
    displayName?: string;
    avatarUrl?: string | null;
  }) {
    const session = await this.resolveSession(rawToken);
    if (!session) {
      throw new Error("Invalid or expired token");
    }

    const values: {
      username?: string;
      displayName?: string;
      avatarUrl?: string | null;
    } = {};

    if (input.username !== undefined) {
      const username = normalizeUsername(input.username);
      this.validateUsername(username);
      await this.assertNotBanned({ username });
      const existing = await this.repository.findUserByUsername(username);
      if (existing && existing.id !== session.userId) {
        throw new Error("Username is already taken");
      }
      values.username = username;
    }

    if (input.displayName !== undefined) {
      const displayName = input.displayName.trim();
      if (displayName.length < 1 || displayName.length > 80) {
        throw new Error("Display name must be 1-80 characters");
      }
      values.displayName = displayName;
    }

    if (input.avatarUrl !== undefined) {
      values.avatarUrl = input.avatarUrl?.trim() || null;
    }

    if (Object.keys(values).length === 0) {
      return this.getAccount(rawToken);
    }

    const updated = await this.repository.updateUserProfile(session.userId, values);
    if (!updated) {
      throw new Error("User not found");
    }

    const identities = await this.repository.listUserIdentities(updated.id);
    return {
      user: publicUser(updated),
      account: await this.accountCapabilities(updated, identities),
      identities: identities.map((identity) => this.publicIdentity(identity))
    };
  }

  async getTotpStatus(rawToken: string) {
    const session = await this.resolveSession(rawToken);
    if (!session) {
      throw new Error("Invalid or expired token");
    }

    const totp = await this.repository.findTotpByUserId(session.userId);
    const enabled = Boolean(totp?.confirmedAt);
    return {
      enabled,
      pending: Boolean(totp && !totp.confirmedAt),
      recoveryCodesRemaining: enabled ? await this.repository.countUnusedRecoveryCodes(session.userId) : 0
    };
  }

  async beginTotpSetup(rawToken: string) {
    const session = await this.resolveSession(rawToken);
    if (!session) {
      throw new Error("Invalid or expired token");
    }

    const existing = await this.repository.findTotpByUserId(session.userId);
    if (existing?.confirmedAt) {
      throw new Error("Two-factor authentication is already enabled");
    }

    const secret = generateTotpSecret();
    await this.repository.upsertPendingTotp(session.userId, secret);
    return {
      secret,
      otpauthUri: buildOtpauthUri({
        issuer: authConfig.totpIssuer,
        accountName: session.username,
        secret
      })
    };
  }

  async confirmTotpSetup(rawToken: string, code: string) {
    const session = await this.resolveSession(rawToken);
    if (!session) {
      throw new Error("Invalid or expired token");
    }

    const totp = await this.repository.findTotpByUserId(session.userId);
    if (!totp) {
      throw new Error("Two-factor setup has not been started");
    }
    if (totp.confirmedAt) {
      throw new Error("Two-factor authentication is already enabled");
    }

    const matchedStep = this.verifyTotpCode(session.userId, totp.secret, code);
    await this.repository.confirmTotp(session.userId, new Date());
    await this.repository.markTotpStepUsed(session.userId, matchedStep);

    const recoveryCodes = generateRecoveryCodes(10);
    await this.repository.replaceRecoveryCodes(
      session.userId,
      recoveryCodes.map((recoveryCode) => sha256(normalizeRecoveryCode(recoveryCode)))
    );

    return {
      enabled: true as const,
      recoveryCodes
    };
  }

  async disableTotp(rawToken: string, input: { code: string; password?: string }) {
    const session = await this.resolveSession(rawToken);
    if (!session) {
      throw new Error("Invalid or expired token");
    }

    const user = await this.repository.findUserById(session.userId);
    if (!user) {
      throw new Error("User not found");
    }

    const totp = await this.repository.findTotpByUserId(user.id);
    if (!totp?.confirmedAt) {
      throw new Error("Two-factor authentication is not enabled");
    }

    if (user.passwordHash) {
      if (!input.password) {
        throw new Error("Current password is required");
      }
      const valid = await Bun.password.verify(input.password, user.passwordHash);
      if (!valid) {
        throw new Error("Current password is incorrect");
      }
    }

    await this.verifySecondFactor(user.id, totp.secret, input.code);
    await this.repository.deleteTotp(user.id);
    return { enabled: false as const };
  }

  async regenerateTotpRecoveryCodes(rawToken: string, code: string) {
    const session = await this.resolveSession(rawToken);
    if (!session) {
      throw new Error("Invalid or expired token");
    }

    const totp = await this.repository.findTotpByUserId(session.userId);
    if (!totp?.confirmedAt) {
      throw new Error("Two-factor authentication is not enabled");
    }

    const matchedStep = this.verifyTotpCode(session.userId, totp.secret, code);
    const accepted = await this.repository.markTotpStepUsed(session.userId, matchedStep);
    if (!accepted) {
      throw new TotpError("Invalid two-factor code", "totp_invalid");
    }

    const recoveryCodes = generateRecoveryCodes(10);
    await this.repository.replaceRecoveryCodes(
      session.userId,
      recoveryCodes.map((recoveryCode) => sha256(normalizeRecoveryCode(recoveryCode)))
    );

    return { recoveryCodes };
  }

  private async enforceTotp(user: UserView, totpCode?: string) {
    const totp = await this.repository.findTotpByUserId(user.id);
    if (!totp?.confirmedAt) return;

    if (!totpCode?.trim()) {
      throw new TotpError("Two-factor code is required", "totp_required");
    }

    await this.verifySecondFactor(user.id, totp.secret, totpCode);
  }

  private async verifySecondFactor(userId: number, secret: string, code: string) {
    const trimmed = code.trim();
    if (/^\d{6}$/.test(trimmed)) {
      const matchedStep = this.verifyTotpCode(userId, secret, trimmed);
      const accepted = await this.repository.markTotpStepUsed(userId, matchedStep);
      if (!accepted) {
        throw new TotpError("Invalid two-factor code", "totp_invalid");
      }
      return;
    }

    this.checkTotpRateLimit(userId);
    const consumed = await this.repository.consumeRecoveryCode(userId, sha256(normalizeRecoveryCode(trimmed)));
    if (!consumed) {
      throw new TotpError("Invalid two-factor code", "totp_invalid");
    }
  }

  private verifyTotpCode(userId: number, secret: string, code: string) {
    this.checkTotpRateLimit(userId);
    const result = verifyTotp(secret, code.trim());
    if (!result.valid || result.matchedStep === null) {
      throw new TotpError("Invalid two-factor code", "totp_invalid");
    }
    return result.matchedStep;
  }

  private checkTotpRateLimit(userId: number) {
    const result = this.totpAttemptLimiter.check(`totp:${userId}`);
    if (!result.allowed) {
      throw new TotpError("Too many two-factor attempts, try again later", "totp_rate_limited");
    }
  }

  async issueTemporarySessionForUser(userId: number, ttlSeconds = 600) {
    const user = await this.repository.findUserById(userId);
    if (!user) {
      throw new Error("User not found");
    }
    await this.assertUserNotBanned(user);

    return this.issueSession(user, "bot-download", "download-worker", ttlSeconds);
  }

  async getUserByDiscordId(discordId: string) {
    const user = await this.repository.findUserByDiscordId(discordId);
    if (!user) return null;
    await this.assertUserNotBanned(user, undefined, discordId);
    return user;
  }

  hasRole(session: SessionView, roles: UserRole[]) {
    return session.role === "admin" || roles.includes(session.role);
  }

  async adminCreateDiscordLinkedUser(actor: SessionView | UserView, input: {
    discordId: string;
    discordUsername: string;
    discordAvatarUrl?: string | null;
    username?: string;
    displayName?: string;
    role?: UserRole;
  }) {
    this.assertAdmin(actor);
    const role = this.normalizeRole(input.role ?? "user");
    await this.assertTargetIsNotBanned("discord_id", input.discordId);
    if (input.username) {
      const username = normalizeUsername(input.username);
      this.validateUsername(username);
      await this.assertTargetIsNotBanned("username", username);
      input.username = username;
    }

    const user = await this.repository.createDiscordLinkedUser({
      ...input,
      role
    });

    return {
      user: publicUser(user),
      discordId: input.discordId
    };
  }

  async adminSetRole(actor: SessionView | UserView, userId: number, role: UserRole) {
    this.assertAdmin(actor);
    const updated = await this.repository.updateUserRole(userId, this.normalizeRole(role));
    if (!updated) {
      throw new Error("User not found");
    }

    return {
      user: publicUser(updated)
    };
  }

  async adminSetRoleByDiscordId(actor: SessionView | UserView, discordId: string, role: UserRole) {
    this.assertAdmin(actor);
    const user = await this.repository.findUserByDiscordId(discordId);
    if (!user) {
      throw new Error("Discord account is not linked to a 2tone user");
    }

    return this.adminSetRole(actor, user.id, role);
  }

  async getLinkStatusByDiscordId(discordId: string) {
    const user = await this.repository.findUserByDiscordId(discordId);
    if (!user) {
      return { linked: false as const };
    }

    return {
      linked: true as const,
      role: user.role,
      status: user.status
    };
  }

  async adminGetUserByDiscordId(actor: SessionView | UserView, discordId: string) {
    this.assertAdmin(actor);
    const user = await this.repository.findUserByDiscordId(discordId);
    if (!user) {
      throw new Error("Discord account is not linked to a 2tone user");
    }

    return {
      user: publicUser(user),
      discordId
    };
  }

  async adminBanTarget(actor: SessionView | UserView, input: {
    type: BanTargetType;
    value: string;
    reason?: string | null;
    actorDiscordId?: string;
  }) {
    this.assertAdmin(actor);
    const type = this.normalizeBanTargetType(input.type);
    const value = normalizeBanTarget(type, input.value);
    if (!value) {
      throw new Error("Ban target value is required");
    }

    const ban = await this.repository.upsertBanTarget({
      type,
      value,
      reason: input.reason,
      bannedByUserId: "userId" in actor ? actor.userId : actor.id
    });

    const matchedUser = await this.applyBanSideEffects(type, value, input.reason ?? null);
    this.queueAuditWebhook({
      action: "ban.target.created",
      actorDiscordId: input.actorDiscordId,
      targetDiscordId: type === "discord_id" ? value : undefined,
      reason: input.reason ?? undefined,
      fields: {
        actorUserId: this.actorUserId(actor),
        targetType: type,
        targetValue: value
      }
    });
    return { ban, matchedUser };
  }

  async adminUnbanTarget(actor: SessionView | UserView, input: {
    type: BanTargetType;
    value: string;
    actorDiscordId?: string;
  }) {
    this.assertAdmin(actor);
    const type = this.normalizeBanTargetType(input.type);
    const ban = await this.repository.revokeActiveBan(type, normalizeBanTarget(type, input.value));
    if (!ban) {
      throw new Error("Active ban not found");
    }

    this.queueAuditWebhook({
      action: "ban.target.revoked",
      actorDiscordId: input.actorDiscordId,
      targetDiscordId: type === "discord_id" ? ban.targetValue : undefined,
      fields: {
        actorUserId: this.actorUserId(actor),
        targetType: ban.targetType,
        targetValue: ban.targetValue
      }
    });
    return { ban };
  }

  async adminBanDiscordUser(actor: SessionView | UserView, input: {
    discordId?: string | null;
    username?: string | null;
    ip?: string | null;
    reason?: string | null;
    actorDiscordId?: string;
  }) {
    this.assertAdmin(actor);
    const bans: BanTargetView[] = [];
    const warnings: string[] = [];

    if (input.discordId?.trim()) {
      const result = await this.adminBanTarget(actor, {
        type: "discord_id",
        value: input.discordId,
        reason: input.reason,
        actorDiscordId: input.actorDiscordId
      });
      bans.push(result.ban);
      if (result.matchedUser === false) {
        warnings.push(`No 2tone account is linked to Discord ID ${input.discordId.trim()}. The ban was recorded but nobody was signed out.`);
      }
    }

    if (input.username?.trim()) {
      const result = await this.adminBanTarget(actor, {
        type: "username",
        value: input.username,
        reason: input.reason,
        actorDiscordId: input.actorDiscordId
      });
      bans.push(result.ban);
      if (result.matchedUser === false) {
        warnings.push(`No account exists with username "${input.username.trim()}". The ban was recorded but nobody was signed out.`);
      }
    }

    if (input.ip?.trim()) {
      bans.push((await this.adminBanTarget(actor, {
        type: "ip",
        value: input.ip,
        reason: input.reason,
        actorDiscordId: input.actorDiscordId
      })).ban);
    }

    if (bans.length === 0) {
      throw new Error("Provide at least one ban target: Discord ID, username, or IP");
    }

    return { bans, warnings };
  }

  async adminBanUser(actor: SessionView | UserView, userId: number, input: {
    reason?: string | null;
    actorDiscordId?: string;
  }) {
    this.assertAdmin(actor);
    const user = await this.repository.findUserById(userId);
    if (!user) {
      throw new Error("User not found");
    }

    const bans: BanTargetView[] = [];
    bans.push((await this.adminBanTarget(actor, {
      type: "username",
      value: user.username,
      reason: input.reason,
      actorDiscordId: input.actorDiscordId
    })).ban);

    const discordIdentity = await this.getDiscordIdentityForUser(user.id);
    if (discordIdentity) {
      bans.push(await this.repository.upsertBanTarget({
        type: "discord_id",
        value: discordIdentity.providerUserId,
        reason: input.reason,
        bannedByUserId: "userId" in actor ? actor.userId : actor.id
      }));
      this.queueAuditWebhook({
        action: "ban.target.created",
        actorDiscordId: input.actorDiscordId,
        targetDiscordId: discordIdentity.providerUserId,
        reason: input.reason ?? undefined,
        fields: {
          actorUserId: this.actorUserId(actor),
          targetType: "discord_id",
          targetValue: discordIdentity.providerUserId,
          linkedUserId: user.id,
          linkedUsername: user.username
        }
      });
    }

    return {
      user: publicUser(user),
      bans
    };
  }

  private async issueSession(user: UserView, ip?: string, userAgent?: string, ttlSeconds = authConfig.sessionTtlSeconds) {
    const sessionToken = randomToken(32);
    const sessionHash = sha256(sessionToken);
    const createdAt = new Date();
    const expiresAt = futureDate(ttlSeconds);
    const sessionInsert = await this.repository.createSession({
      userId: user.id,
      sessionHash,
      createdAt,
      expiresAt,
      ipAddress: ip,
      userAgent
    });

    return {
      sessionToken,
      expiresAt: expiresAt.toISOString()
    };
  }

  private validateUsername(username: string) {
    if (!/^[a-z0-9_]{3,32}$/.test(username)) {
      throw new Error("Username must be 3-32 characters and contain only lowercase letters, numbers, and underscores");
    }
  }

  private validatePassword(password: string) {
    if (password.length < 10) {
      throw new Error("Password must be at least 10 characters");
    }
  }

  private async accountCapabilities(user: UserView, identities: IdentityView[]) {
    const hasDiscord = identities.some((identity) => identity.provider === "discord");
    const totp = await this.repository.findTotpByUserId(user.id);
    return {
      hasPassword: Boolean(user.passwordHash),
      canSetPassword: true,
      canChangePassword: Boolean(user.passwordHash),
      canRecoverPasswordWithDiscord: hasDiscord,
      totpEnabled: Boolean(totp?.confirmedAt),
      linkedProviders: identities.map((identity) => identity.provider)
    };
  }

  private publicIdentity(identity: IdentityView) {
    return {
      provider: identity.provider,
      providerUserId: identity.providerUserId,
      providerUsername: identity.providerUsername,
      providerAvatarUrl: identity.providerAvatarUrl,
      linkedAt: identity.linkedAt,
      lastLoginAt: identity.lastLoginAt
    };
  }

  private consumePasswordRecoverySession(rawToken: string) {
    const tokenHash = sha256(rawToken);
    const expiresAt = this.passwordRecoverySessions.get(tokenHash);
    if (!expiresAt) {
      return false;
    }

    this.passwordRecoverySessions.delete(tokenHash);
    return expiresAt >= Date.now();
  }

  private normalizeRole(role: UserRole) {
    if (!["user", "supporter", "verified", "admin"].includes(role)) {
      throw new Error("Invalid role");
    }

    return role;
  }

  private normalizeBanTargetType(type: BanTargetType) {
    if (!["discord_id", "username", "ip"].includes(type)) {
      throw new Error("Invalid ban target type");
    }

    return type;
  }

  private assertAdmin(actor: Pick<UserView | SessionView, "role" | "status">) {
    if (actor.status !== "active") {
      throw new Error("User is disabled");
    }

    if (actor.role !== "admin") {
      throw new Error("Admin role is required");
    }
  }

  private async exchangeCodeForToken(code: string) {
    const body = new URLSearchParams({
      client_id: discordConfig.clientId,
      client_secret: discordConfig.clientSecret,
      grant_type: "authorization_code",
      code,
      redirect_uri: discordConfig.redirectUri
    });

    const response = await fetch(`${discordConfig.apiBaseUrl}/oauth2/token`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body
    });

    if (!response.ok) {
      throw new Error(`Discord token exchange failed: ${response.status}`);
    }

    return await response.json() as DiscordTokenResponse;
  }

  private async fetchDiscordUser(accessToken: string, tokenType: string) {
    const response = await fetch(`${discordConfig.apiBaseUrl}/users/@me`, {
      headers: { authorization: `${tokenType} ${accessToken}` }
    });
    if (!response.ok) {
      throw new Error("Failed to fetch Discord user");
    }

    return await response.json() as DiscordUserResponse;
  }

  private async assertTargetIsNotBanned(type: BanTargetType, value: string) {
    const ban = await this.repository.findActiveBan(type, value);
    if (ban) {
      throw new Error("Target is banned");
    }
  }

  private async assertNotBanned(input: {
    discordId?: string;
    username?: string;
    ip?: string;
    userId?: number;
  }) {
    const ip = input.ip && input.ip !== "unknown" ? input.ip : undefined;
    const targets = [
      { type: "discord_id" as const, value: input.discordId },
      { type: "username" as const, value: input.username },
      { type: "ip" as const, value: ip }
    ];
    const bans = await this.repository.findActiveBans(targets);

    const identityBan = bans.find((ban) => ban.targetType === "discord_id" || ban.targetType === "username");
    if (identityBan && ip) {
      await this.repository.flagIp(ip, `Banned ${identityBan.targetType} ${identityBan.targetValue}`);
      logger.warn("Blocked banned identity from new IP", {
        ip,
        bannedTargetType: identityBan.targetType,
        bannedTargetValue: identityBan.targetValue,
        username: input.username,
        discordId: input.discordId
      });
      this.queueAuditWebhook({
        action: "auth.banned_identity_blocked",
        targetDiscordId: input.discordId ?? (identityBan.targetType === "discord_id" ? identityBan.targetValue : undefined),
        reason: identityBan.reason ?? undefined,
        fields: {
          ip,
          bannedTargetType: identityBan.targetType,
          bannedTargetValue: identityBan.targetValue,
          username: input.username,
          discordId: input.discordId
        }
      });
    }

    if (bans.length === 0) {
      if (ip) {
        const flagged = await this.repository.touchFlaggedIp(ip);
        if (flagged) {
          logger.warn("Auth attempt from flagged IP", {
            ip,
            hitCount: flagged.hitCount,
            username: input.username,
            discordId: input.discordId
          });
          this.queueAuditWebhook({
            action: "auth.flagged_ip_seen",
            targetDiscordId: input.discordId,
            reason: flagged.reason ?? undefined,
            fields: {
              ip,
              hitCount: flagged.hitCount,
              username: input.username,
              discordId: input.discordId
            }
          });
        }
      }
      return;
    }

    const ipBan = bans.find((ban) => ban.targetType === "ip");
    if (ipBan) {
      logger.warn("Blocked authentication from banned IP", {
        ip: ipBan.targetValue,
        username: input.username,
        discordId: input.discordId
      });
      this.queueAuditWebhook({
        action: "auth.banned_ip_blocked",
        targetDiscordId: input.discordId,
        reason: ipBan.reason ?? undefined,
        fields: {
          ip: ipBan.targetValue,
          username: input.username,
          discordId: input.discordId
        }
      });
    }

    if (input.userId) {
      await this.repository.revokeActiveSessionsForUser(input.userId, new Date());
      this.notifyUserSessionsRevoked(input.userId);
    }

    throw new Error("User is banned");
  }

  private async assertSessionUserNotBanned(session: SessionView) {
    const discordIdentity = await this.getDiscordIdentityForUser(session.userId);
    await this.assertNotBanned({
      discordId: discordIdentity?.providerUserId,
      username: session.username,
      userId: session.userId
    });
  }

  private async assertUserNotBanned(user: UserView, ip?: string, knownDiscordId?: string) {
    const discordIdentity = knownDiscordId
      ? null
      : await this.getDiscordIdentityForUser(user.id);
    await this.assertNotBanned({
      discordId: knownDiscordId ?? discordIdentity?.providerUserId,
      username: user.username,
      ip,
      userId: user.id
    });
  }

  private async applyBanSideEffects(type: BanTargetType, value: string, reason: string | null): Promise<boolean | null> {
    const now = new Date();
    if (type === "username") {
      const user = await this.repository.findUserByUsername(value);
      if (!user) return false;

      await this.repository.updateUserStatus(user.id, "disabled");
      await this.repository.revokeActiveSessionsForUser(user.id, now);
      this.notifyUserSessionsRevoked(user.id);
      const discordIdentity = await this.getDiscordIdentityForUser(user.id);
      if (discordIdentity) {
        queueMicrotask(() => {
          void this.banDiscordUserIfConfigured(discordIdentity.providerUserId, reason ?? "2tone ban");
        });
      }
      return true;
    }

    if (type === "discord_id") {
      const user = await this.repository.findUserByDiscordId(value);
      if (user) {
        await this.repository.updateUserStatus(user.id, "disabled");
        await this.repository.revokeActiveSessionsForUser(user.id, now);
        this.notifyUserSessionsRevoked(user.id);
      }
      queueMicrotask(() => {
        void this.banDiscordUserIfConfigured(value, reason ?? "2tone ban");
      });
      return Boolean(user);
    }

    await this.repository.revokeActiveSessionsForIp(value, now);
    return null;
  }

  private async getDiscordIdentityForUser(userId: number) {
    const identities = await this.repository.listUserIdentities(userId);
    return identities.find((identity) => identity.provider === "discord") ?? null;
  }

  private actorUserId(actor: SessionView | UserView) {
    return "userId" in actor ? actor.userId : actor.id;
  }

  private queueAuditWebhook(input: Parameters<typeof sendAuditWebhook>[0]) {
    queueMicrotask(() => {
      void sendAuditWebhook({
        source: "api",
        ...input
      });
    });
  }

  private async banDiscordUserIfConfigured(discordId: string, reason: string) {
    if (!discordConfig.botToken || !discordConfig.guildId) return;

    const response = await fetch(`${discordConfig.apiBaseUrl}/guilds/${encodeURIComponent(discordConfig.guildId)}/bans/${encodeURIComponent(discordId)}`, {
      method: "PUT",
      headers: {
        authorization: `Bot ${discordConfig.botToken}`,
        "content-type": "application/json",
        "x-audit-log-reason": encodeURIComponent(reason.slice(0, 512))
      },
      body: JSON.stringify({
        delete_message_seconds: 0
      })
    });

    if (!response.ok && response.status !== 204) {
      logger.warn("Discord guild ban failed", {
        discordId,
        status: response.status,
        detail: await response.text().catch(() => "")
      });
    }
  }

  private touchLastSeen(sessionId: number, cacheKey: string) {
    const now = Date.now();
    const last = this.lastSeenWriteAt.get(cacheKey) ?? 0;
    if (now - last < 60000) return;
    this.lastSeenWriteAt.set(cacheKey, now);
    queueMicrotask(() => {
      void this.repository.touchSessionLastSeen(sessionId, new Date());
    });
  }

}
