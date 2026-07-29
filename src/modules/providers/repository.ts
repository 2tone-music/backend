import { and, eq } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import type * as schema from "../../db/schema";
import { provider_accounts, provider_tokens } from "../../db/schema";
import type { ProviderName } from "../../providers/types";

export type AccountStatus = "active" | "disabled";

export type ProviderAccountRecord = {
  id: number;
  provider: ProviderName;
  accountLabel: string;
  ownerUserId: number | null;
  proxyUrl: string | null;
  status: AccountStatus;
  isDefault: boolean;
  createdAt: string;
  updatedAt: string;
};

export type ProviderTokenRecord = {
  id: number;
  providerAccountId: number;
  clientId: string;
  clientSecret: string;
  accessToken: string;
  refreshToken: string | null;
  tokenType: string | null;
  scope: string | null;
  expiresAt: string | null;
  createdAt: string;
  updatedAt: string;
};

export type ProviderDatabase = PostgresJsDatabase<typeof schema>;

function toIso(value: Date) {
  return value.toISOString();
}

function parseOptionalDate(value: string | undefined) {
  return value ? new Date(value) : null;
}

function mapProviderAccountRecord(
  row: typeof provider_accounts.$inferSelect | undefined
): ProviderAccountRecord | null {
  if (!row) {
    return null;
  }

  return {
    id: row.id,
    provider: row.provider as ProviderName,
    accountLabel: row.account_label,
    ownerUserId: row.owner_user_id,
    proxyUrl: row.proxy_url,
    status: row.status as AccountStatus,
    isDefault: row.is_default,
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at)
  };
}

function mapProviderTokenRecord(
  row: typeof provider_tokens.$inferSelect | undefined
): ProviderTokenRecord | null {
  if (!row) {
    return null;
  }

  return {
    id: row.id,
    providerAccountId: row.provider_account_id,
    clientId: row.client_id,
    clientSecret: row.client_secret,
    accessToken: row.access_token,
    refreshToken: row.refresh_token,
    tokenType: row.token_type,
    scope: row.scope,
    expiresAt: row.expires_at ? toIso(row.expires_at) : null,
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at)
  };
}

export class ProviderRepository {
  constructor(private readonly db: ProviderDatabase) {}

  async getDefaultAccount(provider: ProviderName): Promise<ProviderAccountRecord | null> {
    const row = await this.db
      .select()
      .from(provider_accounts)
      .where(
        and(
          eq(provider_accounts.provider, provider),
          eq(provider_accounts.is_default, true),
          eq(provider_accounts.status, "active")
        )
      )
      .limit(1)
      .then((rows) => rows[0]);

    return mapProviderAccountRecord(row);
  }

  async listActiveAccounts(provider: ProviderName): Promise<ProviderAccountRecord[]> {
    const rows = await this.db
      .select()
      .from(provider_accounts)
      .where(
        and(
          eq(provider_accounts.provider, provider),
          eq(provider_accounts.status, "active")
        )
      );

    return rows
      .map((row) => mapProviderAccountRecord(row))
      .filter((row): row is ProviderAccountRecord => Boolean(row))
      .sort((left, right) => Number(right.isDefault) - Number(left.isDefault));
  }

  async getAccountById(accountId: number): Promise<ProviderAccountRecord | null> {
    const row = await this.db
      .select()
      .from(provider_accounts)
      .where(eq(provider_accounts.id, accountId))
      .limit(1)
      .then((rows) => rows[0]);

    return mapProviderAccountRecord(row);
  }

  async getTokenByAccountId(accountId: number): Promise<ProviderTokenRecord | null> {
    const row = await this.db
      .select()
      .from(provider_tokens)
      .where(eq(provider_tokens.provider_account_id, accountId))
      .limit(1)
      .then((rows) => rows[0]);

    return mapProviderTokenRecord(row);
  }

  async createAccount(input: {
    provider: ProviderName;
    accountLabel: string;
    ownerUserId?: number | null;
    proxyUrl?: string | null;
    status?: AccountStatus;
    isDefault?: boolean;
  }): Promise<Pick<ProviderAccountRecord, "id">> {
    return await this.db.transaction(async (tx) => {
      if (input.isDefault) {
        await tx.update(provider_accounts)
          .set({ is_default: false, updated_at: new Date() })
          .where(eq(provider_accounts.provider, input.provider));
      }

      const inserted = await tx.insert(provider_accounts).values({
        provider: input.provider,
        account_label: input.accountLabel,
        owner_user_id: input.ownerUserId ?? null,
        proxy_url: input.proxyUrl ?? null,
        status: input.status || "active",
        is_default: input.isDefault ?? false,
        created_at: new Date(),
        updated_at: new Date()
      }).returning({ id: provider_accounts.id });

      return inserted[0]!;
    });
  }

  async upsertToken(input: {
    providerAccountId: number;
    clientId: string;
    clientSecret: string;
    accessToken: string;
    refreshToken?: string;
    tokenType?: string;
    scope?: string;
    expiresAt?: string;
  }) {
    await this.db.transaction(async (tx) => {
      const existingToken = await tx
        .select()
        .from(provider_tokens)
        .where(eq(provider_tokens.provider_account_id, input.providerAccountId))
        .limit(1)
        .then((rows) => rows[0]);
      const now = new Date();

      if (existingToken) {
        await tx.update(provider_tokens)
          .set({
            client_id: input.clientId,
            client_secret: input.clientSecret,
            access_token: input.accessToken,
            refresh_token: input.refreshToken ?? null,
            token_type: input.tokenType ?? null,
            scope: input.scope ?? null,
            expires_at: parseOptionalDate(input.expiresAt),
            updated_at: now
          })
          .where(eq(provider_tokens.provider_account_id, input.providerAccountId));
        return;
      }

      await tx.insert(provider_tokens)
        .values({
          provider_account_id: input.providerAccountId,
          client_id: input.clientId,
          client_secret: input.clientSecret,
          access_token: input.accessToken,
          refresh_token: input.refreshToken ?? null,
          token_type: input.tokenType ?? null,
          scope: input.scope ?? null,
          expires_at: parseOptionalDate(input.expiresAt),
          created_at: now,
          updated_at: now
        });
    });
  }

  async setDefaultAccount(accountId: number) {
    await this.db.transaction(async (tx) => {
      const account = await tx
        .select()
        .from(provider_accounts)
        .where(eq(provider_accounts.id, accountId))
        .limit(1)
        .then((rows) => rows[0]);

      if (!account) {
        throw new Error("Account not found");
      }

      if (account.status !== "active") {
        throw new Error("Cannot set a disabled account as default");
      }

      await tx.update(provider_accounts)
        .set({ is_default: false, updated_at: new Date() })
        .where(eq(provider_accounts.provider, account.provider));
      await tx.update(provider_accounts)
        .set({ is_default: true, updated_at: new Date() })
        .where(eq(provider_accounts.id, accountId));
    });
  }

  async disableAccount(accountId: number) {
    await this.db.transaction(async (tx) => {
      const account = await tx
        .select()
        .from(provider_accounts)
        .where(eq(provider_accounts.id, accountId))
        .limit(1)
        .then((rows) => rows[0]);

      if (!account) {
        throw new Error("Account not found");
      }

      await tx.update(provider_accounts)
        .set({ status: "disabled", is_default: false, updated_at: new Date() })
        .where(eq(provider_accounts.id, accountId));
    });
  }
}
