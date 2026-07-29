import { db, postgresClient } from "../src/db/db";
import { ProviderRepository } from "../src/modules/providers/repository";
import { TidalAuthService } from "../src/providers/tidal";

function parseArgs(argv: string[]) {
  let accountId: number | null = null;
  let rawOnly = false;
  let forceRefresh = false;

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];

    if (arg === "--raw") {
      rawOnly = true;
      continue;
    }

    if (arg === "--refresh") {
      forceRefresh = true;
      continue;
    }

    if (arg === "--account-id") {
      const next = argv[index + 1];
      if (!next) {
        throw new Error("Missing value for --account-id");
      }

      const parsed = Number.parseInt(next, 10);
      if (!Number.isFinite(parsed) || parsed <= 0) {
        throw new Error(`Invalid account id: ${next}`);
      }

      accountId = parsed;
      index += 1;
      continue;
    }

    throw new Error(`Unknown argument: ${arg}`);
  }

  return { accountId, rawOnly, forceRefresh };
}

async function main() {
  const { accountId, rawOnly, forceRefresh } = parseArgs(process.argv.slice(2));
  const repo = new ProviderRepository(db);
  const tidalAuth = new TidalAuthService(repo);

  const access = accountId
    ? await tidalAuth.getAccountAccessById(accountId, forceRefresh)
    : await tidalAuth.getAccountAccess(forceRefresh);

  if (rawOnly) {
    console.log(access.accessToken);
    return;
  }

  console.log(`Account: ${access.accountId} (${access.accountLabel})`);
  console.log(`Proxy: ${access.proxyUrl ?? "none"}`);
  console.log("");
  console.log(`Bearer ${access.accessToken}`);
}

main()
  .catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  })
  .finally(() => {
    void postgresClient.end();
  });
