export type DiscordConfig = {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  guildId: string;
  supporterRoleId?: string;
  verifiedRoleId?: string;
  adminRoleId?: string;
  botRoleId?: string;
  botToken: string;
  apiBaseUrl: string;
  suggestionVoteChannelId: string;
  suggestionAdminChannelId: string;
  suggestionPingRoleId: string;
  suggestionPollHours: number;
  suggestionThreshold: number;
};

function readPositiveNumberEnv(raw: string | undefined, fallback: number) {
  if (!raw || raw.trim() === "") return fallback;
  const value = Number(raw.trim());
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

export const discordConfig: DiscordConfig = {
  clientId: process.env.DISCORD_CLIENT_ID ?? "",
  clientSecret: process.env.DISCORD_CLIENT_SECRET ?? "",
  redirectUri: process.env.DISCORD_REDIRECT_URI ?? "",
  guildId: process.env.DISCORD_GUILD_ID ?? "",
  supporterRoleId: process.env.DISCORD_SUPPORTER_ROLE_ID?.trim() || undefined,
  verifiedRoleId: process.env.DISCORD_VERIFIED_ROLE_ID?.trim() || undefined,
  adminRoleId: process.env.DISCORD_ADMIN_ROLE_ID?.trim() || undefined,
  botRoleId: process.env.DISCORD_BOT_ROLE_ID?.trim() || "1509313687339667516",
  botToken: process.env.DISCORD_BOT_TOKEN ?? "",
  apiBaseUrl: process.env.DISCORD_API_BASE_URL ?? "https://discord.com/api/v10",
  suggestionVoteChannelId: process.env.DISCORD_SUGGESTION_VOTE_CHANNEL_ID?.trim() || "1515403639341187162",
  suggestionAdminChannelId: process.env.DISCORD_SUGGESTION_ADMIN_CHANNEL_ID?.trim() || "1515403810640498899",
  suggestionPingRoleId: process.env.DISCORD_SUGGESTION_PING_ROLE_ID?.trim() || "1509312103901696010",
  suggestionPollHours: readPositiveNumberEnv(process.env.DISCORD_SUGGESTION_POLL_HOURS, 24),
  suggestionThreshold: readPositiveNumberEnv(process.env.DISCORD_SUGGESTION_THRESHOLD, 2 / 3)
};
