import { createInterface } from "node:readline/promises";
import { stdin as input, stdout as output } from "node:process";
import { db, postgresClient } from "../src/db/db";
import { ProviderRepository } from "../src/modules/providers/repository";

const rl = createInterface({ input, output });
const supportedProviders = new Set(["tidal", "soundcloud"]);

async function ask(question: string) {
  return (await rl.question(question)).trim();
}

async function main() {
  const repo = new ProviderRepository(db);

  const providerInput = await ask("Enter provider name (tidal/soundcloud): ");
  const provider = providerInput.toLowerCase();

  if (!supportedProviders.has(provider)) {
    throw new Error(`Unsupported provider: ${providerInput}`);
  }

  const accountLabel = await ask("Enter account label: ");
  const ownerUserIdInput = await ask("Enter owner user ID (or leave blank): ");
  const proxyUrlInput = await ask("Enter proxy URL for this account (or leave blank): ");
  const isDefaultRaw = await ask("Set as default account? (y/N): ");

  const clientId = await ask("Enter client ID: ");
  const clientSecret = await ask("Enter client secret: ");
  const accessToken = await ask("Enter access token: ");
  const refreshToken = await ask("Enter refresh token (or leave blank): ");
  const expiresAtInput = await ask("Enter token expiration date (YYYY-MM-DD HH:mm:ss in ISO format) or leave blank: ");
  const ownerUserId = ownerUserIdInput ? Number(ownerUserIdInput) : null;
  const proxyUrl = proxyUrlInput || null;

  if (ownerUserIdInput && Number.isNaN(ownerUserId)) {
    throw new Error(`Invalid owner user ID: ${ownerUserIdInput}`);
  }

  if (proxyUrl) {
    try {
      new URL(proxyUrl);
    } catch {
      throw new Error(`Invalid proxy URL: ${proxyUrlInput}`);
    }
  }

  const expiresAt = expiresAtInput || undefined;

  if (expiresAt && Number.isNaN(Date.parse(expiresAt))) {
    throw new Error(`Invalid expiration date: ${expiresAtInput}`);
  }

  const account = await repo.createAccount({
    provider: provider as "tidal" | "soundcloud",
    accountLabel,
    ownerUserId,
    proxyUrl,
    isDefault: isDefaultRaw.toLowerCase() === "y"
  });

  await repo.upsertToken({
    providerAccountId: account.id,
    clientId,
    clientSecret,
    accessToken,
    refreshToken: refreshToken || undefined,
    expiresAt
  });

  console.log(`Created ${provider} account ${account.id} (${accountLabel}) successfully.`);
}

main()
  .catch((err) => {
    console.error("Error adding account:", err);
    process.exitCode = 1;
  })
  .finally(() => {
    rl.close();
    void postgresClient.end();
  });
