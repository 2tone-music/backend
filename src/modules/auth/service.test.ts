import { afterEach, describe, expect, it } from "bun:test";
import { totpAt } from "../../lib/totp";
import { AuthService, TotpError } from "./service";
import type { AuthRepository, BanTargetType, BanTargetView, IdentityView, UserRole, UserView } from "./repository";

const originalFetch = globalThis.fetch;

type SessionRecord = {
  id: number;
  userId: number;
  tokenHash: string;
  expiresAt: Date;
  revokedAt: Date | null;
};

function user(overrides: Partial<UserView> = {}): UserView {
  return {
    id: 1,
    username: "listener",
    displayName: "Listener",
    avatarUrl: null,
    passwordHash: null,
    role: "user",
    status: "active",
    playbackHistoryEnabled: false,
    scrobbleEachRepeat: false,
    tidalQuality: null,
    soundcloudQuality: null,
    youtubeQuality: null,
    ...overrides
  };
}

class FakeAuthRepository {
  users = new Map<number, UserView>();
  identities = new Map<number, IdentityView[]>();
  sessions = new Map<string, SessionRecord>();
  discordUsers = new Map<string, number>();
  bans = new Map<string, BanTargetView>();
  revokedUserIds: number[] = [];
  revokedIps: string[] = [];
  nextSessionId = 1;
  nextBanId = 1;

  constructor(initialUser: UserView, identities: IdentityView[] = []) {
    this.users.set(initialUser.id, initialUser);
    this.identities.set(initialUser.id, identities);
    for (const identity of identities) {
      if (identity.provider === "discord") {
        this.discordUsers.set(identity.providerUserId, initialUser.id);
      }
    }
  }

  async findUserById(userId: number) {
    return this.users.get(userId) ?? null;
  }

  async findUserByUsername(username: string) {
    return [...this.users.values()].find((item) => item.username === username) ?? null;
  }

  async findUserByDiscordId(discordId: string) {
    const userId = this.discordUsers.get(discordId);
    return userId ? this.findUserById(userId) : null;
  }

  banKey(type: BanTargetType, value: string) {
    const normalized = type === "username" ? value.trim().toLowerCase() : value.trim();
    return `${type}:${normalized}`;
  }

  async findActiveBan(type: BanTargetType, value: string) {
    const ban = this.bans.get(this.banKey(type, value));
    return ban && !ban.revokedAt ? ban : null;
  }

  async findActiveBans(targets: Array<{ type: BanTargetType; value: string | null | undefined }>) {
    const bans = [];
    for (const target of targets) {
      if (!target.value?.trim()) continue;
      const ban = await this.findActiveBan(target.type, target.value);
      if (ban) bans.push(ban);
    }
    return bans;
  }

  async upsertBanTarget(input: { type: BanTargetType; value: string; reason?: string | null; bannedByUserId?: number | null }) {
    const key = this.banKey(input.type, input.value);
    const ban: BanTargetView = {
      id: this.bans.get(key)?.id ?? this.nextBanId++,
      targetType: input.type,
      targetValue: input.type === "username" ? input.value.trim().toLowerCase() : input.value.trim(),
      reason: input.reason?.trim() || null,
      bannedByUserId: input.bannedByUserId ?? null,
      createdAt: new Date().toISOString(),
      revokedAt: null
    };
    this.bans.set(key, ban);
    return ban;
  }

  async revokeActiveBan(type: BanTargetType, value: string) {
    const key = this.banKey(type, value);
    const existing = this.bans.get(key);
    if (!existing || existing.revokedAt) return null;
    const revoked = { ...existing, revokedAt: new Date().toISOString() };
    this.bans.set(key, revoked);
    return revoked;
  }

  async listUserIdentities(userId: number) {
    return this.identities.get(userId) ?? [];
  }

  async updateUserProfile(userId: number, input: { username?: string; displayName?: string; avatarUrl?: string | null }) {
    const existing = this.users.get(userId);
    if (!existing) return null;
    const updated = {
      ...existing,
      username: input.username ?? existing.username,
      displayName: input.displayName ?? existing.displayName,
      avatarUrl: input.avatarUrl === undefined ? existing.avatarUrl : input.avatarUrl
    };
    this.users.set(userId, updated);
    return updated;
  }

  async setPasswordHash(userId: number, passwordHash: string) {
    const existing = this.users.get(userId);
    if (!existing) return null;
    const updated = { ...existing, passwordHash };
    this.users.set(userId, updated);
    return updated;
  }

  async updateUserStatus(userId: number, status: "active" | "disabled") {
    const existing = this.users.get(userId);
    if (!existing) return null;
    const updated = { ...existing, status };
    this.users.set(userId, updated);
    return updated;
  }

  async createSession(input: { userId: number; sessionHash: string; expiresAt: Date }) {
    this.sessions.set(input.sessionHash, {
      id: this.nextSessionId,
      userId: input.userId,
      tokenHash: input.sessionHash,
      expiresAt: input.expiresAt,
      revokedAt: null
    });
    return { id: this.nextSessionId++ };
  }

  async findSessionByTokenHash(tokenHash: string) {
    const session = this.sessions.get(tokenHash);
    if (!session) return null;
    const foundUser = this.users.get(session.userId)!;
    return {
      id: session.id,
      userId: foundUser.id,
      username: foundUser.username,
      displayName: foundUser.displayName,
      avatarUrl: foundUser.avatarUrl,
      role: foundUser.role as UserRole,
      status: foundUser.status,
      playbackHistoryEnabled: foundUser.playbackHistoryEnabled,
      scrobbleEachRepeat: foundUser.scrobbleEachRepeat,
      expiresAt: session.expiresAt.toISOString(),
      revokedAt: session.revokedAt?.toISOString() ?? null
    };
  }

  async revokeSessionByTokenHash() {}
  async touchSessionLastSeen() {}
  async revokeActiveSessionsForUser(userId: number) {
    this.revokedUserIds.push(userId);
  }

  async revokeActiveSessionsForIp(ipAddress: string) {
    this.revokedIps.push(ipAddress);
  }

  totpRecords = new Map<number, { secret: string; confirmedAt: Date | null; lastUsedStep: number | null }>();
  recoveryCodes = new Map<number, Map<string, Date | null>>();

  async findTotpByUserId(userId: number) {
    const record = this.totpRecords.get(userId);
    if (!record) return null;
    return {
      userId,
      secret: record.secret,
      confirmedAt: record.confirmedAt?.toISOString() ?? null,
      lastUsedStep: record.lastUsedStep
    };
  }

  async upsertPendingTotp(userId: number, secret: string) {
    this.totpRecords.set(userId, { secret, confirmedAt: null, lastUsedStep: null });
  }

  async confirmTotp(userId: number, confirmedAt: Date) {
    const record = this.totpRecords.get(userId);
    if (!record || record.confirmedAt) return false;
    record.confirmedAt = confirmedAt;
    return true;
  }

  async markTotpStepUsed(userId: number, step: number) {
    const record = this.totpRecords.get(userId);
    if (!record || (record.lastUsedStep !== null && record.lastUsedStep >= step)) return false;
    record.lastUsedStep = step;
    return true;
  }

  async deleteTotp(userId: number) {
    this.totpRecords.delete(userId);
    this.recoveryCodes.delete(userId);
  }

  async replaceRecoveryCodes(userId: number, codeHashes: string[]) {
    this.recoveryCodes.set(userId, new Map(codeHashes.map((hash) => [hash, null])));
  }

  async consumeRecoveryCode(userId: number, codeHash: string) {
    const codes = this.recoveryCodes.get(userId);
    if (!codes || codes.get(codeHash) !== null) return false;
    codes.set(codeHash, new Date());
    return true;
  }

  async countUnusedRecoveryCodes(userId: number) {
    const codes = this.recoveryCodes.get(userId);
    if (!codes) return 0;
    return [...codes.values()].filter((usedAt) => usedAt === null).length;
  }
}

function discordIdentity(): IdentityView {
  return {
    provider: "discord",
    providerUserId: "discord-1",
    providerUsername: "Listener",
    providerAvatarUrl: null,
    linkedAt: "2026-06-05T12:00:00.000Z",
    lastLoginAt: null
  };
}

async function withFetchMock<T>(handler: () => Promise<T>) {
  globalThis.fetch = Object.assign(async (input: URL | RequestInfo) => {
    const url = String(input);
    if (url.endsWith("/oauth2/token")) {
      return Response.json({
        access_token: "discord-access",
        token_type: "Bearer"
      });
    }

    if (url.endsWith("/users/@me")) {
      return Response.json({
        id: "discord-1",
        username: "listener",
        global_name: "Listener",
        discriminator: "0",
        avatar: null
      });
    }

    return new Response(null, { status: 404 });
  }, {
    preconnect: originalFetch.preconnect
  });

  try {
    return await handler();
  } finally {
    globalThis.fetch = originalFetch;
  }
}

describe("AuthService account niceties", () => {
  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it("returns account capabilities and linked identities", async () => {
    const repository = new FakeAuthRepository(user(), [discordIdentity()]);
    const service = new AuthService(repository as unknown as AuthRepository);
    const session = await service.issueTemporarySessionForUser(1, 60);

    const account = await service.getAccount(session.sessionToken);

    expect(account.account).toEqual({
      hasPassword: false,
      canSetPassword: true,
      canChangePassword: false,
      canRecoverPasswordWithDiscord: true,
      totpEnabled: false,
      linkedProviders: ["discord"]
    });
    expect(account.identities[0]?.provider).toBe("discord");
  });

  it("updates username and display name with validation", async () => {
    const repository = new FakeAuthRepository(user());
    const service = new AuthService(repository as unknown as AuthRepository);
    const session = await service.issueTemporarySessionForUser(1, 60);

    const account = await service.updateAccount(session.sessionToken, {
      username: "New_Name",
      displayName: "New Listener"
    });

    expect(account.user.username).toBe("new_name");
    expect(account.user.displayName).toBe("New Listener");
  });

  it("allows a Discord-recovered session to reset an existing password once", async () => {
    const passwordHash = await Bun.password.hash("old-password-123");
    const repository = new FakeAuthRepository(user({ passwordHash }), [discordIdentity()]);
    const service = new AuthService(repository as unknown as AuthRepository);

    const recovery = service.beginDiscordPasswordRecovery({
      username: "listener"
    });

    const result = await withFetchMock(() => service.completeDiscordAuth({
      code: "oauth-code",
      state: recovery.state
    }));

    await service.setPassword(result.sessionToken, {
      newPassword: "new-password-123"
    });

    await expect(service.setPassword(result.sessionToken, {
      newPassword: "new-password-456"
    })).rejects.toThrow("Current password is required");
  });

  it("blocks a banned username and logs without banning the login IP", async () => {
    const passwordHash = await Bun.password.hash("password-12345");
    const repository = new FakeAuthRepository(user({ passwordHash }));
    const service = new AuthService(repository as unknown as AuthRepository);
    await service.adminBanTarget(user({ role: "admin" }), {
      type: "username",
      value: "listener",
      reason: "test ban"
    });

    await expect(service.loginWithPassword({
      username: "listener",
      password: "password-12345",
      ip: "203.0.113.10"
    })).rejects.toThrow("User is banned");

    expect(await repository.findActiveBan("ip", "203.0.113.10")).toBeNull();
  });

  it("blocks direct IP bans before password verification", async () => {
    const repository = new FakeAuthRepository(user());
    const service = new AuthService(repository as unknown as AuthRepository);
    await service.adminBanTarget(user({ role: "admin" }), {
      type: "ip",
      value: "198.51.100.5"
    });

    await expect(service.loginWithPassword({
      username: "listener",
      password: "wrong",
      ip: "198.51.100.5"
    })).rejects.toThrow("User is banned");
    expect(await repository.findActiveBan("username", "listener")).toBeNull();
    expect(repository.revokedIps).toEqual(["198.51.100.5"]);
  });

  it("revokes a user's sessions when an admin bans their username", async () => {
    const repository = new FakeAuthRepository(user());
    const service = new AuthService(repository as unknown as AuthRepository);

    await service.adminBanTarget(user({ role: "admin" }), {
      type: "username",
      value: "listener"
    });

    expect(repository.revokedUserIds).toEqual([1]);
    expect((await repository.findUserById(1))?.status).toBe("disabled");
  });

  it("admin user bans record username and linked Discord bans", async () => {
    const repository = new FakeAuthRepository(user(), [discordIdentity()]);
    const service = new AuthService(repository as unknown as AuthRepository);

    const result = await service.adminBanUser(user({ role: "admin" }), 1, {
      reason: "test ban"
    });

    expect(result.bans.map((ban) => `${ban.targetType}:${ban.targetValue}`)).toEqual([
      "username:listener",
      "discord_id:discord-1"
    ]);
    expect(repository.revokedUserIds).toEqual([1]);
    expect((await repository.findUserById(1))?.status).toBe("disabled");
  });

  it("blocks password login when the linked Discord id is banned", async () => {
    const passwordHash = await Bun.password.hash("password-12345");
    const repository = new FakeAuthRepository(user({ passwordHash }), [discordIdentity()]);
    const service = new AuthService(repository as unknown as AuthRepository);
    await service.adminBanTarget(user({ role: "admin" }), {
      type: "discord_id",
      value: "discord-1"
    });

    await expect(service.loginWithPassword({
      username: "listener",
      password: "password-12345",
      ip: "203.0.113.11"
    })).rejects.toThrow("User is banned");

    expect(await repository.findActiveBan("ip", "203.0.113.11")).toBeNull();
  });

  it("invalidates existing sessions when a user becomes banned", async () => {
    const repository = new FakeAuthRepository(user());
    const service = new AuthService(repository as unknown as AuthRepository);
    const session = await service.issueTemporarySessionForUser(1, 60);

    await service.adminBanTarget(user({ role: "admin" }), {
      type: "username",
      value: "listener"
    });

    await expect(service.me(session.sessionToken)).resolves.toBeNull();
  });
});

describe("AuthService TOTP", () => {
  async function makeService() {
    const passwordHash = await Bun.password.hash("password-12345");
    const repository = new FakeAuthRepository(user({ passwordHash }));
    const service = new AuthService(repository as unknown as AuthRepository);
    return { repository, service };
  }

  async function enroll(service: AuthService) {
    const session = await service.issueTemporarySessionForUser(1, 60);
    const setup = await service.beginTotpSetup(session.sessionToken);
    const confirmed = await service.confirmTotpSetup(session.sessionToken, totpAt(setup.secret, Date.now()));
    return { sessionToken: session.sessionToken, secret: setup.secret, recoveryCodes: confirmed.recoveryCodes };
  }

  function login(service: AuthService, totpCode?: string) {
    return service.loginWithPassword({
      username: "listener",
      password: "password-12345",
      totpCode
    });
  }

  async function expectTotpError(promise: Promise<unknown>, code: string) {
    const error = await promise.then(() => null, (caught) => caught);
    expect(error).toBeInstanceOf(TotpError);
    expect((error as TotpError).code).toBe(code as TotpError["code"]);
  }

  it("does not require a code when TOTP is not enrolled", async () => {
    const { service } = await makeService();
    const result = await login(service);
    expect(result.sessionToken).toBeString();
  });

  it("does not enforce a pending, unconfirmed enrollment", async () => {
    const { service } = await makeService();
    const session = await service.issueTemporarySessionForUser(1, 60);
    await service.beginTotpSetup(session.sessionToken);
    const result = await login(service);
    expect(result.sessionToken).toBeString();
  });

  it("requires a code at login once enabled", async () => {
    const { service } = await makeService();
    await enroll(service);
    await expectTotpError(login(service), "totp_required");
  });

  it("rejects a wrong code", async () => {
    const { service } = await makeService();
    await enroll(service);
    await expectTotpError(login(service, "000000"), "totp_invalid");
  });

  it("accepts a valid code and rejects its replay", async () => {
    const { service } = await makeService();
    const { secret } = await enroll(service);

    const code = totpAt(secret, Date.now() + 30_000);
    const result = await login(service, code);
    expect(result.sessionToken).toBeString();

    await expectTotpError(login(service, code), "totp_invalid");
  });

  it("accepts a recovery code only once", async () => {
    const { service } = await makeService();
    const { recoveryCodes } = await enroll(service);
    expect(recoveryCodes.length).toBe(10);

    const result = await login(service, recoveryCodes[0]!);
    expect(result.sessionToken).toBeString();

    await expectTotpError(login(service, recoveryCodes[0]!), "totp_invalid");
  });

  it("reports status and account capability", async () => {
    const { service } = await makeService();
    const { sessionToken, recoveryCodes } = await enroll(service);

    const status = await service.getTotpStatus(sessionToken);
    expect(status).toEqual({
      enabled: true,
      pending: false,
      recoveryCodesRemaining: recoveryCodes.length
    });

    const account = await service.getAccount(sessionToken);
    expect(account.account.totpEnabled).toBe(true);
  });

  it("rejects setup when already enabled", async () => {
    const { service } = await makeService();
    const { sessionToken } = await enroll(service);
    await expect(service.beginTotpSetup(sessionToken)).rejects.toThrow("already enabled");
  });

  it("requires the password to disable when one is set", async () => {
    const { service } = await makeService();
    const { sessionToken, secret } = await enroll(service);
    const code = totpAt(secret, Date.now() + 30_000);

    await expect(service.disableTotp(sessionToken, { code })).rejects.toThrow("Current password is required");
    await expect(service.disableTotp(sessionToken, { code, password: "wrong-password" })).rejects.toThrow("Current password is incorrect");

    await service.disableTotp(sessionToken, { code, password: "password-12345" });
    const result = await login(service);
    expect(result.sessionToken).toBeString();
  });

  it("regenerates recovery codes and invalidates the old ones", async () => {
    const { service } = await makeService();
    const { sessionToken, secret, recoveryCodes } = await enroll(service);

    const regenerated = await service.regenerateTotpRecoveryCodes(sessionToken, totpAt(secret, Date.now() + 30_000));
    expect(regenerated.recoveryCodes.length).toBe(10);

    await expectTotpError(login(service, recoveryCodes[0]!), "totp_invalid");
    const result = await login(service, regenerated.recoveryCodes[0]!);
    expect(result.sessionToken).toBeString();
  });

  it("rate limits repeated code attempts", async () => {
    const { service } = await makeService();
    await enroll(service);

    for (let attempt = 0; attempt < 9; attempt += 1) {
      await expectTotpError(login(service, "000000"), "totp_invalid");
    }
    await expectTotpError(login(service, "000000"), "totp_rate_limited");
  });
});
