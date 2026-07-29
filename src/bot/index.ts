import {
  Client,
  EmbedBuilder,
  Events,
  GatewayIntentBits,
  MessageFlags,
  Partials,
  REST,
  Routes,
  SlashCommandBuilder
} from "discord.js";
import { discordConfig, runtimeConfig, securityConfig } from "../config";
import {
  MessageUpdater,
  SessionManager,
  formatDiscordTimestamp,
  formatFailedItemsText,
  renderMessage
} from "./runtime";
import {
  createSuggestCommand,
  handleApprovalReaction,
  handleSuggestCommand,
  recoverOpenSuggestions,
  type VerificationDeps
} from "./verification";

const apiBase = process.env.BOT_API_BASE_URL?.trim() || runtimeConfig.publicBaseUrl || `http://localhost:${runtimeConfig.port}`;
function readBoolEnv(raw: string | undefined, fallback: boolean) {
  if (!raw || raw.trim() === "") return fallback;
  const value = raw.trim().toLowerCase();
  if (["1", "true", "yes", "on"].includes(value)) return true;
  if (["0", "false", "no", "off"].includes(value)) return false;
  return fallback;
}

const downloadEphemeral = readBoolEnv(process.env.BOT_DOWNLOAD_EPHEMERAL, true);
const backgroundJobWatchers = new Set<string>();
const runtimeSessions = new SessionManager();
const messageUpdater = new MessageUpdater(runtimeSessions);

function internalHeaders(discordUserId?: string) {
  const headers: Record<string, string> = {
    "x-internal-bot-secret": securityConfig.internalBotSecret
  };
  if (discordUserId) {
    headers["x-2tone-discord-user-id"] = discordUserId;
  }
  return headers;
}

async function apiGet(path: string, options?: { discordUserId?: string }) {
  const response = await fetch(`${apiBase}${path}`, { headers: internalHeaders(options?.discordUserId) });
  if (!response.ok) {
    const text = await response.text();
    throw new Error(`GET ${path} failed: ${response.status} ${text}`);
  }
  return response.json();
}

async function apiPost(path: string, body: unknown, options?: { discordUserId?: string }) {
  const response = await fetch(`${apiBase}${path}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...internalHeaders(options?.discordUserId)
    },
    body: JSON.stringify(body)
  });
  if (!response.ok) {
    const text = await response.text();
    throw new Error(`POST ${path} failed: ${response.status} ${text}`);
  }
  return response.json();
}

async function apiPatch(path: string, body: unknown, options?: { discordUserId?: string }) {
  const response = await fetch(`${apiBase}${path}`, {
    method: "PATCH",
    headers: {
      "content-type": "application/json",
      ...internalHeaders(options?.discordUserId)
    },
    body: JSON.stringify(body)
  });
  if (!response.ok) {
    const text = await response.text();
    throw new Error(`PATCH ${path} failed: ${response.status} ${text}`);
  }
  return response.json();
}

async function apiDelete(path: string, options?: { discordUserId?: string; body?: unknown }) {
  const response = await fetch(`${apiBase}${path}`, {
    method: "DELETE",
    headers: {
      ...(options?.body === undefined ? {} : { "content-type": "application/json" }),
      ...internalHeaders(options?.discordUserId)
    },
    body: options?.body === undefined ? undefined : JSON.stringify(options.body)
  });
  if (!response.ok && response.status !== 404) {
    const text = await response.text();
    throw new Error(`DELETE ${path} failed: ${response.status} ${text}`);
  }
  if (response.status === 404 || response.status === 204) return null;
  return response.json();
}

type ManagedRole = "user" | "supporter" | "verified" | "admin";

function discordRoleIdFor(role: ManagedRole) {
  if (role === "supporter") return discordConfig.supporterRoleId;
  if (role === "verified") return discordConfig.verifiedRoleId;
  if (role === "admin") return discordConfig.adminRoleId;
  return undefined;
}

function managedDiscordRoleIds() {
  return [
    discordConfig.supporterRoleId,
    discordConfig.verifiedRoleId,
    discordConfig.adminRoleId
  ].filter((id): id is string => Boolean(id));
}

async function syncDiscordRoles(client: any, discordUserId: string, role: ManagedRole) {
  if (!discordConfig.guildId) {
    throw new Error("DISCORD_GUILD_ID is required for role sync");
  }

  const guild = await client.guilds.fetch(discordConfig.guildId);
  const member = await guild.members.fetch(discordUserId);
  const managedRoleIds = managedDiscordRoleIds();
  const targetRoleId = discordRoleIdFor(role);
  if (role !== "user" && !targetRoleId) {
    throw new Error(`Missing Discord role id for ${role}`);
  }

  const toRemove = managedRoleIds.filter((roleId) => member.roles.cache.has(roleId) && roleId !== targetRoleId);
  if (toRemove.length > 0) {
    await member.roles.remove(toRemove, "2tone DB role sync");
  }

  if (targetRoleId && !member.roles.cache.has(targetRoleId)) {
    await member.roles.add(targetRoleId, "2tone DB role sync");
  }
}

async function apiPostBinary(path: string, body: ArrayBuffer, headers: Record<string, string>, options?: { discordUserId?: string }) {
  const response = await fetch(`${apiBase}${path}`, {
    method: "POST",
    headers: {
      ...headers,
      ...internalHeaders(options?.discordUserId)
    },
    body
  });
  if (!response.ok) {
    const text = await response.text();
    throw new Error(`POST ${path} failed: ${response.status} ${text}`);
  }

  return {
    bytes: new Uint8Array(await response.arrayBuffer()),
    headers: response.headers
  };
}

function formatAudioMeta(headers: Headers, mode: "none" | "basic" | "full") {
  if (mode === "none") return "";
  const codec = headers.get("x-audio-codec");
  const codecLong = headers.get("x-audio-codec-long");
  const codecProfile = headers.get("x-audio-codec-profile");
  const codecTag = headers.get("x-audio-codec-tag");
  const sampleFmt = headers.get("x-audio-sample-format");
  const rate = headers.get("x-audio-sample-rate-hz");
  const bits = headers.get("x-audio-bits-per-sample");
  const bitsSource = headers.get("x-audio-bit-depth-source");
  const streamBitrate = headers.get("x-audio-stream-bitrate-kbps");
  const bitrate = headers.get("x-audio-bitrate-kbps");
  const channels = headers.get("x-audio-channels");
  const layout = headers.get("x-audio-channel-layout");
  const formatName = headers.get("x-audio-format-name");
  const formatLong = headers.get("x-audio-format-long");
  const fileSize = headers.get("x-audio-file-size-bytes");
  const durationContainer = headers.get("x-audio-container-duration-seconds");
  const duration = headers.get("x-audio-duration-seconds");

  const basic = [
    codec ? `Codec: ${codec}${codecProfile ? ` (${codecProfile})` : ""}` : null,
    bits ? `Bits: ${bits}` : null,
    rate ? `Sample rate: ${(Number.parseInt(rate, 10) / 1000).toFixed(1)} kHz` : null,
    channels ? `Channels: ${channels}${layout ? ` (${layout})` : ""}` : null,
    duration ? `Duration: ${duration}s` : null,
    formatName ? `Format: ${formatName}${formatLong ? ` (${formatLong})` : ""}` : null
  ].filter(Boolean) as string[];

  if (mode === "basic") {
    return basic.length ? `\n${basic.join(" | ")}` : "";
  }

  const full = [
    ...basic,
    codecLong && codecLong.toLowerCase() !== (codec ?? "").toLowerCase()
      ? `Codec long: ${codecLong}`
      : null,
    (streamBitrate ?? bitrate) ? `Bitrate: ${streamBitrate ?? bitrate} kbps` : null,
    sampleFmt ? `Sample fmt: ${sampleFmt}` : null,
    bitsSource ? `Bit source: ${bitsSource}` : null,
    durationContainer ? `Container duration: ${durationContainer}s` : null,
    codecTag ? `Codec tag: ${codecTag}` : null,
    fileSize ? `File size: ${fileSize} bytes` : null
  ].filter(Boolean) as string[];

  return full.length ? `\n${full.join(" | ")}` : "";
}

function formatSpekTitleFromFileName(fileName: string) {
  const withoutExt = fileName.replace(/\.[^.]+$/, "");
  return withoutExt
    .replace(/[_]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function formatSpekTitle(headers: Headers, fileName: string) {
  const artist = headers.get("x-audio-artist") ?? headers.get("x-audio-album-artist");
  const title = headers.get("x-audio-title");
  if (artist && title) {
    return `${artist} - ${title}`;
  }
  if (title) {
    return title;
  }
  return formatSpekTitleFromFileName(fileName);
}

function isSpekAttachmentContentType(contentType: string, fileName: string) {
  if (contentType.startsWith("audio/")) return true;
  return contentType === "application/ogg" && fileName.toLowerCase().endsWith(".ogg");
}

async function safeDmUser(client: any, userId: string, message: string) {
  try {
    const user = await client.users.fetch(userId);
    await user.send(message);
  } catch (error) {
    console.error(`Failed to DM user ${userId}`, error);
  }
}

async function ensureLinkedAccount(interaction: any) {
  try {
    await apiGet("/auth/bot/me", { discordUserId: interaction.user.id });
    return true;
  } catch {
    await interaction.reply({
      content: "Link your Discord account to a 2tone account before using this command.",
      flags: MessageFlags.Ephemeral
    });
    return false;
  }
}

function maybeEphemeral() {
  return downloadEphemeral ? { flags: MessageFlags.Ephemeral } : {};
}

function visibilityForInteraction(interaction: any) {
  const selected = interaction.options?.getString?.("visibility");
  if (selected === "ephemeral") return { flags: MessageFlags.Ephemeral };
  if (selected === "public") return {};
  return maybeEphemeral();
}

function isEphemeralSelection(interaction: any) {
  const selected = interaction.options?.getString?.("visibility");
  if (selected === "ephemeral") return true;
  if (selected === "public") return false;
  return downloadEphemeral;
}

function clampMessage(message: string, max = 1900) {
  if (message.length <= max) return message;
  return `${message.slice(0, max)}\n...truncated`;
}

function discordUploadLimitBytes(interaction: any) {
  const tier = Number(interaction.guild?.premiumTier ?? 0);
  if (tier >= 3) return 100 * 1024 * 1024;
  if (tier >= 2) return 50 * 1024 * 1024;
  return 8 * 1024 * 1024;
}

function inferDownloadProviderFromSource(source: string) {
  try {
    const url = new URL(source.trim());
    const hostname = url.hostname.toLowerCase().replace(/^www\./, "");
    if (hostname === "soundcloud.com" || hostname === "api.soundcloud.com" || hostname === "api-v2.soundcloud.com") {
      return "soundcloud";
    }
    if (hostname === "tidal.com" || hostname.endsWith(".tidal.com")) {
      return "tidal";
    }
    if (
      hostname === "music.youtube.com"
      || hostname === "youtube.com"
      || hostname === "m.youtube.com"
      || hostname === "youtu.be"
    ) {
      return "youtube";
    }
  } catch {
    return "tidal";
  }

  return "tidal";
}

function formatResolvedQualityText(job: {
  qualityLabel?: string;
  items?: Array<{ qualityLabel?: string; resolvedCodec?: string; containerExt?: string; status?: string }>;
}) {
  const direct = job.qualityLabel?.trim();
  if (direct) {
    return direct;
  }

  const labels = (job.items ?? [])
    .filter((item) => !item.status || item.status === "ready")
    .map((item) => item.qualityLabel?.trim() || item.resolvedCodec?.trim().toUpperCase() || item.containerExt?.trim())
    .filter((label): label is string => Boolean(label));

  if (labels.length === 0) {
    return undefined;
  }

  const counts = new Map<string, number>();
  for (const label of labels) {
    counts.set(label, (counts.get(label) ?? 0) + 1);
  }

  return [...counts.entries()]
    .map(([label, count]) => count > 1 ? `${label} x${count}` : label)
    .join(", ");
}

async function safeEditReply(interaction: any, message: string) {
  await interaction.editReply(clampMessage(message));
}

function runtimeKeyFromInteractionReply(reply: { channelId?: string; id?: string }, userId: string) {
  if (reply.channelId && reply.id) return `${reply.channelId}:${reply.id}`;
  return `ephemeral:${userId}`;
}

async function updateDownloadRuntimeMessage(params: {
  key: string;
  templateId: "download.progress" | "download.result";
  state: any;
  edit: (payload: { content?: string; embeds?: any[]; components?: any[]; files?: any[] }) => Promise<void>;
}) {
  await messageUpdater.updateMessage({
    key: params.key,
    templateId: params.templateId,
    nextState: params.state,
    edit: async (render) => {
      await params.edit({
        content: render.content,
        embeds: render.embeds,
        components: render.components,
        files: render.files
      });
    },
    sendFallback: async (message) => {
      console.warn("Download runtime fallback", { key: params.key, message });
    }
  });
}

async function tryEditOrSendCompletionMessage(params: {
  client: any;
  channelId: string;
  messageId: string;
  payload: { content?: string; embeds?: any[]; components?: any[] };
}) {
  try {
    const channel = await params.client.channels.fetch(params.channelId);
    const textChannel = channel && "messages" in channel ? channel : null;
    if (!textChannel) {
      return false;
    }

    try {
      const original = await textChannel.messages.fetch(params.messageId);
      await original.edit(params.payload);
      return true;
    } catch {

      await textChannel.send(params.payload);
      return true;
    }
  } catch {
    return false;
  }
}

function backgroundDownloadPollDelayMs(attempt: number) {
  if (attempt < 60) return 2_000;
  if (attempt < 180) return 5_000;
  return 15_000;
}

async function watchDownloadJobUntilDone(params: {
  client: any;
  discordUserId: string;
  jobId: string;
  source: string;
  quality: string;
  mention?: string;
  channelId?: string;
  messageId?: string;
}) {
  const watcherKey = `${params.discordUserId}:${params.jobId}`;
  if (backgroundJobWatchers.has(watcherKey)) return;
  backgroundJobWatchers.add(watcherKey);

  try {

    for (let i = 0; i < 720; i++) {
      if (i > 0) {
        await new Promise((resolve) => setTimeout(resolve, backgroundDownloadPollDelayMs(i)));
      }
      try {
        const state = await apiGet(`/downloads/bot/jobs/${params.jobId}`, { discordUserId: params.discordUserId }) as {
          job: {
            kind?: string;
            status: string;
            resultUrl?: string;
            collectionUrl?: string;
            zipUrl?: string;
            resultExpiresAt?: string;
            qualityLabel?: string;
            error?: string;
            items?: Array<{ trackId?: string; title?: string; error?: string; qualityLabel?: string; resolvedCodec?: string; containerExt?: string; status?: string }>;
          };
        };

        if (state.job.status === "ready") {
          const expires = state.job.resultExpiresAt ? `\nExpires: ${formatDiscordTimestamp(state.job.resultExpiresAt)}` : "";
          const failedSummary = formatFailedItemsText(state.job.items ?? []);
          const qualityText = formatResolvedQualityText(state.job);
          const readyView = renderMessage("download.result", {
            mention: params.mention,
            jobId: params.jobId,
            status: "ready",
            resultUrl: state.job.resultUrl,
            collectionUrl: state.job.collectionUrl,
            zipUrl: state.job.zipUrl,
            resultExpiresAt: state.job.resultExpiresAt,
            qualityText,
            failedItemsText: failedSummary || undefined
          });
          if (params.channelId && params.messageId) {
            const updated = await tryEditOrSendCompletionMessage({
              client: params.client,
              channelId: params.channelId,
              messageId: params.messageId,
              payload: {
                content: readyView.content,
                embeds: readyView.embeds,
                components: readyView.components
              }
            });
            if (!updated) {
              console.warn("Background completion message update skipped (no channel access)", {
                jobId: params.jobId
              });
            }
          }
          const links = [
            state.job.zipUrl
              ? `Zip: ${state.job.zipUrl}`
              : state.job.collectionUrl && state.job.resultUrl === state.job.collectionUrl
                ? undefined
                : state.job.resultUrl,
            state.job.collectionUrl ? `Files: ${state.job.collectionUrl}` : undefined
          ].filter(Boolean).join("\n");
          await safeDmUser(params.client, params.discordUserId, `Your download job ${params.jobId} is ready:\n${links}${expires}${qualityText ? `\nQuality: ${qualityText}` : ""}${failedSummary ? `\n${failedSummary}` : ""}`);
          return;
        }

        if (state.job.status === "failed") {
          console.error("Background download watcher saw failure", {
            jobId: params.jobId,
            discordUserId: params.discordUserId,
            source: params.source,
            quality: params.quality,
            error: state.job.error ?? "Unknown error"
          });
          await safeDmUser(params.client, params.discordUserId, `Your download job ${params.jobId} failed. Check with /download_status.`);
          return;
        }
      } catch (error) {
        console.error("Background download watcher poll failed", {
          jobId: params.jobId,
          discordUserId: params.discordUserId,
          error: error instanceof Error ? error.message : String(error)
        });
      }
    }
  } finally {
    backgroundJobWatchers.delete(watcherKey);
  }
}

async function registerCommands(token: string, clientId: string) {
  const commands = ([
    new SlashCommandBuilder()
      .setName("status")
      .setDescription("Check your linked 2tone account status"),
    new SlashCommandBuilder()
      .setName("account")
      .setDescription("Manage 2tone accounts")
      .addSubcommand((subcommand: any) =>
        subcommand
          .setName("create")
          .setDescription("Admin: create or link a 2tone account for a Discord user")
          .addUserOption((option: any) =>
            option
              .setName("user")
              .setDescription("Discord user")
              .setRequired(true)
          )
          .addStringOption((option: any) =>
            option
              .setName("role")
              .setDescription("2tone role")
              .setRequired(false)
              .addChoices(
                { name: "user", value: "user" },
                { name: "supporter", value: "supporter" },
                { name: "verified", value: "verified" },
                { name: "admin", value: "admin" }
              )
          )
          .addStringOption((option: any) =>
            option
              .setName("username")
              .setDescription("Optional 2tone username")
              .setRequired(false)
          )
          .addStringOption((option: any) =>
            option
              .setName("display_name")
              .setDescription("Optional display name")
              .setRequired(false)
          )
      ),
    new SlashCommandBuilder()
      .setName("role")
      .setDescription("Manage 2tone roles")
      .addSubcommand((subcommand: any) =>
        subcommand
          .setName("set")
          .setDescription("Admin: set a linked user's 2tone role and sync Discord")
          .addUserOption((option: any) =>
            option
              .setName("user")
              .setDescription("Discord user")
              .setRequired(true)
          )
          .addStringOption((option: any) =>
            option
              .setName("role")
              .setDescription("2tone role")
              .setRequired(true)
              .addChoices(
                { name: "user", value: "user" },
                { name: "supporter", value: "supporter" },
                { name: "verified", value: "verified" },
                { name: "admin", value: "admin" }
              )
          )
      )
      .addSubcommand((subcommand: any) =>
        subcommand
          .setName("sync")
          .setDescription("Admin: sync a linked user's Discord role from the 2tone DB role")
          .addUserOption((option: any) =>
            option
              .setName("user")
              .setDescription("Discord user")
              .setRequired(true)
          )
      ),
    new SlashCommandBuilder()
      .setName("ban")
      .setDescription("Admin: ban a user from 2tone and Discord")
      .addUserOption((option: any) =>
        option
          .setName("user")
          .setDescription("Discord user, if they are visible to the bot")
          .setRequired(false)
      )
      .addStringOption((option: any) =>
        option
          .setName("discord_id")
          .setDescription("Discord user ID to ban, even if they are not in the server")
          .setRequired(false)
      )
      .addStringOption((option: any) =>
        option
          .setName("username")
          .setDescription("Optional 2tone username to ban")
          .setRequired(false)
      )
      .addStringOption((option: any) =>
        option
          .setName("ip")
          .setDescription("Optional IP address to ban")
          .setRequired(false)
      )
      .addStringOption((option: any) =>
        option
          .setName("reason")
          .setDescription("Optional ban reason")
          .setRequired(false)
      ),
    new SlashCommandBuilder()
      .setName("unban")
      .setDescription("Admin: unban a user from 2tone")
      .addUserOption((option: any) =>
        option
          .setName("user")
          .setDescription("Discord user, if they are visible to the bot")
          .setRequired(false)
      )
      .addStringOption((option: any) =>
        option
          .setName("discord_id")
          .setDescription("Discord user ID to unban, even if they are not in the server")
          .setRequired(false)
      )
      .addStringOption((option: any) =>
        option
          .setName("username")
          .setDescription("Optional 2tone username to unban")
          .setRequired(false)
      )
      .addStringOption((option: any) =>
        option
          .setName("ip")
          .setDescription("Optional IP address to unban")
          .setRequired(false)
      ),
    createSuggestCommand(),
    new SlashCommandBuilder()
      .setName("download")
      .setDescription("Request a download task")
      .addStringOption((option: any) => option.setName("url").setDescription("Source URL").setRequired(true))
      .addStringOption((option: any) =>
        option
          .setName("quality")
          .setDescription("Requested quality (prefixed by provider)")
          .setRequired(false)
          .addChoices(
            { name: "TD · Hi-Res FLAC", value: "td:hires" },
            { name: "TD · Lossless FLAC", value: "td:lossless" },
            { name: "TD · High AAC", value: "td:high" },
            { name: "TD · Low AAC", value: "td:low" },
            { name: "SC · Original / Lossless", value: "sc:lossless" },
            { name: "SC · High AAC", value: "sc:high" },
            { name: "YTM · Opus (best)", value: "ytm:opus" },
            { name: "YTM · AAC (m4a)", value: "ytm:m4a" }
          )
      )
      .addStringOption((option: any) =>
        option
          .setName("provider")
          .setDescription("Provider for ambiguous inputs")
          .setRequired(false)
          .addChoices(
            { name: "tidal", value: "tidal" },
            { name: "soundcloud", value: "soundcloud" },
            { name: "youtube music", value: "youtube" }
          )
      )
      .addStringOption((option: any) =>
        option
          .setName("visibility")
          .setDescription("Who should see job updates")
          .setRequired(false)
          .addChoices(
            { name: "ephemeral", value: "ephemeral" },
            { name: "public", value: "public" }
          )
      ),
    new SlashCommandBuilder()
      .setName("download_status")
      .setDescription("Check download job status")
      .addStringOption((option: any) =>
        option
          .setName("job_id")
          .setDescription("Download job id")
          .setRequired(true)
      ),
    new SlashCommandBuilder()
      .setName("spek")
      .setDescription("Generate a spectrogram image for an uploaded audio file")
      .addAttachmentOption((option: any) =>
        option
          .setName("file")
          .setDescription("Audio file attachment")
          .setRequired(true)
      )
      .addStringOption((option: any) =>
        option
          .setName("visibility")
          .setDescription("Who should see the spectrogram")
          .setRequired(false)
          .addChoices(
            { name: "ephemeral", value: "ephemeral" },
            { name: "public", value: "public" }
          )
      )
      .addStringOption((option: any) =>
        option
          .setName("details")
          .setDescription("How much audio metadata to show")
          .setRequired(false)
          .addChoices(
            { name: "none", value: "none" },
            { name: "basic", value: "basic" },
            { name: "full", value: "full" }
          )
      )
  ] as any[]).map((command) => {
    if (typeof command.setIntegrationTypes === "function") {
      command.setIntegrationTypes(0, 1);
    }
    if (typeof command.setContexts === "function") {
      command.setContexts(0, 1, 2);
    }
    return command.toJSON();
  });

  const rest = new REST({ version: "10" }).setToken(token);
  await rest.put(Routes.applicationCommands(clientId), { body: commands });
}

async function run() {
  if (!discordConfig.botToken || !discordConfig.clientId) {
    throw new Error("Missing DISCORD_BOT_TOKEN or DISCORD_CLIENT_ID");
  }

  const client = new Client({
    intents: [
      GatewayIntentBits.Guilds,
      GatewayIntentBits.GuildMembers,
      GatewayIntentBits.GuildMessages,
      GatewayIntentBits.GuildMessageReactions
    ],
    partials: [Partials.Message, Partials.Reaction, Partials.User]
  });

  const verificationDeps: VerificationDeps = {
    client,
    apiGet,
    apiPatch,
    syncDiscordRoles,
    safeDmUser
  };

  client.once(Events.ClientReady, async (readyClient: any) => {
    await registerCommands(discordConfig.botToken, discordConfig.clientId);
    console.log(`Bot ready as ${readyClient.user.tag}`);
    console.log(`BOT_DOWNLOAD_EPHEMERAL=${process.env.BOT_DOWNLOAD_EPHEMERAL ?? "(unset)"} -> ${downloadEphemeral}`);
    await recoverOpenSuggestions(verificationDeps).catch((error) => {
      console.error("Verification recovery on startup failed", error);
    });
  });

  client.on(Events.MessageReactionAdd, async (reaction: any, user: any) => {
    await handleApprovalReaction(reaction, user, verificationDeps).catch((error) => {
      console.error("Verification approval reaction failed", error);
    });
  });

  client.on(Events.InteractionCreate, async (interaction: any) => {
    if (interaction.isButton()) {
      await interaction.reply({ content: "This button is no longer active.", flags: MessageFlags.Ephemeral });
      return;
    }

    if (!interaction.isChatInputCommand()) return;

    if (interaction.commandName === "suggest") {
      await handleSuggestCommand(interaction, verificationDeps);
      return;
    }

    if (interaction.commandName === "status") {
      try {
        const result = await apiGet("/auth/bot/me", { discordUserId: interaction.user.id }) as {
          user: { username: string; displayName: string; role: string; status: string };
        };
        await interaction.reply({
          content: `Linked to ${result.user.displayName} (@${result.user.username}), role: ${result.user.role}.`,
          flags: MessageFlags.Ephemeral
        });
      } catch {
        await interaction.reply({
          content: "No active 2tone account is linked to your Discord account.",
          flags: MessageFlags.Ephemeral
        });
      }
      return;
    }

    if (interaction.commandName === "account") {
      const subcommand = interaction.options.getSubcommand();
      if (subcommand === "create") {
        const target = interaction.options.getUser("user", true);
        const role = (interaction.options.getString("role") ?? "user") as ManagedRole;
        const username = interaction.options.getString("username") ?? undefined;
        const displayName = interaction.options.getString("display_name") ?? target.globalName ?? target.username;

        try {
          const result = await apiPost("/auth/bot/admin/users", {
            discordId: target.id,
            discordUsername: target.globalName ?? target.username,
            discordAvatarUrl: target.displayAvatarURL?.() ?? null,
            username,
            displayName,
            role
          }, { discordUserId: interaction.user.id }) as {
            user: { id: number; username: string; displayName: string; role: ManagedRole };
          };
          await syncDiscordRoles(client, target.id, result.user.role);
          await interaction.reply({
            content: `Created/linked ${target.tag ?? target.username} to @${result.user.username} with role ${result.user.role}. Discord roles synced.`,
            flags: MessageFlags.Ephemeral
          });
        } catch (error) {
          await interaction.reply({
            content: `Account create failed: ${error instanceof Error ? error.message : String(error)}`,
            flags: MessageFlags.Ephemeral
          });
        }
        return;
      }
    }

    if (interaction.commandName === "role") {
      const subcommand = interaction.options.getSubcommand();
      const target = interaction.options.getUser("user", true);

      if (subcommand === "set") {
        const role = interaction.options.getString("role", true) as ManagedRole;
        try {
          const result = await apiPatch(`/auth/bot/admin/users/by-discord/${encodeURIComponent(target.id)}/role`, {
            role
          }, { discordUserId: interaction.user.id }) as {
            user: { username: string; displayName: string; role: ManagedRole };
          };
          await syncDiscordRoles(client, target.id, result.user.role);
          await interaction.reply({
            content: `Set ${target.tag ?? target.username} to ${result.user.role} for @${result.user.username}. Discord roles synced.`,
            flags: MessageFlags.Ephemeral
          });
        } catch (error) {
          await interaction.reply({
            content: `Role set failed: ${error instanceof Error ? error.message : String(error)}`,
            flags: MessageFlags.Ephemeral
          });
        }
        return;
      }

      if (subcommand === "sync") {
        try {
          const result = await apiGet(`/auth/bot/admin/users/by-discord/${encodeURIComponent(target.id)}`, { discordUserId: interaction.user.id }) as {
            user: { username: string; displayName: string; role: ManagedRole };
          };
          await syncDiscordRoles(client, target.id, result.user.role);
          await interaction.reply({
            content: `Synced ${target.tag ?? target.username} from DB role ${result.user.role}.`,
            flags: MessageFlags.Ephemeral
          });
        } catch (error) {
          await interaction.reply({
            content: `Role sync failed: ${error instanceof Error ? error.message : String(error)}`,
            flags: MessageFlags.Ephemeral
          });
        }
        return;
      }
    }

    if (interaction.commandName === "ban") {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      const target = interaction.options.getUser("user", false);
      const rawDiscordId = interaction.options.getString("discord_id")?.trim();
      const discordId = target?.id ?? rawDiscordId;
      const username = interaction.options.getString("username") ?? undefined;
      const ip = interaction.options.getString("ip") ?? undefined;
      const reason = interaction.options.getString("reason") ?? undefined;

      if (!discordId && !username && !ip) {
        await interaction.editReply("Ban failed: provide a Discord user, raw Discord ID, username, or IP address.");
        return;
      }

      if (discordId && !/^\d{17,20}$/.test(discordId)) {
        await interaction.editReply("Ban failed: Discord ID must be a numeric snowflake.");
        return;
      }

      try {
        const result = await apiPost("/auth/bot/admin/bans/discord", {
          discordId,
          username,
          ip,
          reason
        }, { discordUserId: interaction.user.id }) as {
          bans: Array<{ targetType: string; targetValue: string }>;
          warnings?: string[];
        };
        const targets = result.bans.map((ban) => `${ban.targetType}:${ban.targetValue}`).join(", ");
        const label = target ? (target.tag ?? target.username) : (discordId ?? username ?? ip);
        const warningLines = result.warnings?.length ? `\n${result.warnings.map((w) => `⚠️ ${w}`).join("\n")}` : "";
        await interaction.editReply(`Banned ${label}. Targets: ${targets}.${warningLines}`);
      } catch (error) {
        await interaction.editReply(`Ban failed: ${error instanceof Error ? error.message : String(error)}`);
      }
      return;
    }

    if (interaction.commandName === "unban") {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      const target = interaction.options.getUser("user", false);
      const rawDiscordId = interaction.options.getString("discord_id")?.trim();
      const discordId = target?.id ?? rawDiscordId;
      const username = interaction.options.getString("username")?.trim();
      const ip = interaction.options.getString("ip")?.trim();
      const targets = [
        discordId ? { type: "discord_id", value: discordId } : undefined,
        username ? { type: "username", value: username } : undefined,
        ip ? { type: "ip", value: ip } : undefined
      ].filter((value): value is { type: string; value: string } => Boolean(value));

      if (targets.length === 0) {
        await interaction.editReply("Unban failed: provide a Discord user, raw Discord ID, username, or IP address.");
        return;
      }

      if (discordId && !/^\d{17,20}$/.test(discordId)) {
        await interaction.editReply("Unban failed: Discord ID must be a numeric snowflake.");
        return;
      }

      const revoked: string[] = [];
      const failed: string[] = [];
      for (const unbanTarget of targets) {
        try {
          const result = await apiDelete("/auth/bot/admin/bans", {
            discordUserId: interaction.user.id,
            body: unbanTarget
          }) as { ban: { targetType: string; targetValue: string } } | null;
          revoked.push(result?.ban ? `${result.ban.targetType}:${result.ban.targetValue}` : `${unbanTarget.type}:${unbanTarget.value}`);
        } catch (error) {
          failed.push(`${unbanTarget.type}:${unbanTarget.value} (${error instanceof Error ? error.message : String(error)})`);
        }
      }

      const label = target ? (target.tag ?? target.username) : discordId;
      const parts = [
        revoked.length > 0 ? `Unbanned ${label ?? "target"}. Targets: ${revoked.join(", ")}.` : undefined,
        failed.length > 0 ? `Failed: ${failed.join(", ")}.` : undefined
      ].filter(Boolean);
      await interaction.editReply(parts.join(" "));
      return;
    }

    if (interaction.commandName === "download") {
      const allowed = await ensureLinkedAccount(interaction);
      if (!allowed) return;

      const url = interaction.options.getString("url", true);
      const quality = interaction.options.getString("quality") ?? "standard";
      const provider = interaction.options.getString("provider") ?? inferDownloadProviderFromSource(url);
      const ephemeralSelected = isEphemeralSelection(interaction);
      const mentionToken = ephemeralSelected ? undefined : `<@${interaction.user.id}>`;
      const queuedView = renderMessage("download.progress", {
        mention: mentionToken,
        jobId: "pending",
        stage: "queued"
      });
      await interaction.reply({
        content: queuedView.content,
        embeds: queuedView.embeds,
        ...visibilityForInteraction(interaction)
      });
      const initialReply = await interaction.fetchReply();
      const runtimeKey = runtimeKeyFromInteractionReply(initialReply, interaction.user.id);

      let jobId: string;
      try {
        const created = await apiPost("/downloads/bot/jobs", {
          source: url,
          quality,
          provider
        }, { discordUserId: interaction.user.id }) as { job: { id: string } };
        jobId = created.job.id;
      } catch (error) {
        console.error("Download create job failed", {
          discordUserId: interaction.user?.id,
          source: url,
          quality,
          error: error instanceof Error ? error.message : String(error)
        });
        await safeEditReply(interaction, "Failed to create download job. Check server logs.");
        return;
      }

      for (let i = 0; i < 30; i++) {
        await new Promise((resolve) => setTimeout(resolve, 1500));
        try {
          const state = await apiGet(`/downloads/bot/jobs/${jobId}`, { discordUserId: interaction.user.id }) as {
            job: {
              kind?: string;
              status: string;
              totalTracks?: number;
              completedTracks?: number;
              failedTracks?: number;
              resultUrl?: string;
              collectionUrl?: string;
              zipUrl?: string;
              resultFileId?: string;
              resultFileName?: string;
              resultBytes?: number;
              resultExpiresAt?: string;
              qualityLabel?: string;
              error?: string;
              items?: Array<{ trackId?: string; title?: string; error?: string; qualityLabel?: string; resolvedCodec?: string; containerExt?: string; status?: string }>;
            };
          };

          if (state.job.status === "queued") {
            await updateDownloadRuntimeMessage({
              key: runtimeKey,
              templateId: "download.progress",
              state: { mention: mentionToken, jobId, stage: "queued" },
              edit: async (payload) => interaction.editReply(payload)
            });
            continue;
          }

          if (state.job.status === "processing") {
            const total = state.job.totalTracks ?? 1;
            const done = state.job.completedTracks ?? 0;
            const failed = state.job.failedTracks ?? 0;
            await updateDownloadRuntimeMessage({
              key: runtimeKey,
              templateId: "download.progress",
              state: { mention: mentionToken, jobId, stage: "processing", done, total, failed },
              edit: async (payload) => interaction.editReply(payload)
            });
            continue;
          }

          if (state.job.status === "ready") {
            const failedSummary = formatFailedItemsText(state.job.items ?? []);
            const qualityText = formatResolvedQualityText(state.job);
            const maxDiscordBytes = discordUploadLimitBytes(interaction);
            await updateDownloadRuntimeMessage({
              key: runtimeKey,
              templateId: "download.result",
              state: {
                mention: mentionToken,
                jobId,
                status: "ready",
                resultUrl: state.job.resultUrl,
                collectionUrl: state.job.collectionUrl,
                zipUrl: state.job.zipUrl,
                resultExpiresAt: state.job.resultExpiresAt,
                qualityText,
                failedItemsText: failedSummary || undefined
              },
              edit: async (payload) => interaction.editReply(payload)
            });

            if ((state.job.resultBytes ?? 0) > maxDiscordBytes || (state.job.kind === "album")) {
              const expires = state.job.resultExpiresAt ? `\nExpires: ${formatDiscordTimestamp(state.job.resultExpiresAt)}` : "";
              const links = [
                state.job.zipUrl
                  ? `Zip: ${state.job.zipUrl}`
                  : state.job.collectionUrl && state.job.resultUrl === state.job.collectionUrl
                    ? undefined
                    : state.job.resultUrl,
                state.job.collectionUrl ? `Files: ${state.job.collectionUrl}` : undefined
              ].filter(Boolean).join("\n");
              await safeDmUser(client, interaction.user.id, `Your download job ${jobId} is ready:\n${links}${expires}${qualityText ? `\nQuality: ${qualityText}` : ""}${failedSummary ? `\n${failedSummary}` : ""}`);
              return;
            }

            if (state.job.resultUrl && state.job.resultFileId && state.job.resultFileName && (state.job.resultBytes ?? 0) > 0 && state.job.resultBytes! <= maxDiscordBytes) {
              try {
                const response = await fetch(state.job.resultUrl);
                if (!response.ok) {
                  throw new Error(`Fetch failed ${response.status}`);
                }
                const fileBuffer = Buffer.from(await response.arrayBuffer());
                await interaction.editReply({
                  ...renderMessage("download.result", {
                    mention: mentionToken,
                    jobId,
                    status: "ready",
                    uploadedToDiscord: true,
                    qualityText,
                    failedItemsText: failedSummary || undefined
                  }),
                  files: [{ attachment: fileBuffer, name: state.job.resultFileName }]
                });
                try {
                  await apiDelete(`/downloads/bot/files/${encodeURIComponent(state.job.resultFileId)}`, { discordUserId: interaction.user.id });
                } catch (error) {
                  console.error("Stored download cleanup after Discord upload failed", {
                    jobId,
                    fileId: state.job.resultFileId,
                    discordUserId: interaction.user?.id,
                    error: error instanceof Error ? error.message : String(error)
                  });
                }
                return;
              } catch (error) {
                console.error("Direct Discord upload failed, keeping link result", {
                  jobId,
                  discordUserId: interaction.user?.id,
                  error: error instanceof Error ? error.message : String(error)
                });
              }
            }
            return;
          }

          if (state.job.status === "failed") {
            console.error("Download job failed", {
              jobId,
              discordUserId: interaction.user?.id,
              source: url,
              quality,
              error: state.job.error ?? "Unknown error"
            });
            await updateDownloadRuntimeMessage({
              key: runtimeKey,
              templateId: "download.result",
              state: {
                mention: mentionToken,
                jobId,
                status: "failed",
                error: "Check server logs."
              },
              edit: async (payload) => interaction.editReply(payload)
            });
            return;
          }
        } catch (error) {
          console.error("Download status check failed", {
            jobId,
            discordUserId: interaction.user?.id,
            source: url,
            quality,
            error: error instanceof Error ? error.message : String(error)
          });
          await safeEditReply(interaction, `Job ${jobId}: status check failed. Check server logs.`);
          return;
        }
      }

      await updateDownloadRuntimeMessage({
        key: runtimeKey,
        templateId: "download.progress",
        state: { mention: mentionToken, jobId, stage: "still_processing" },
        edit: async (payload) => interaction.editReply(payload)
      });
      void watchDownloadJobUntilDone({
        client,
        discordUserId: interaction.user.id,
        jobId,
        source: url,
        quality,
        mention: mentionToken,
        channelId: ephemeralSelected ? undefined : initialReply.channelId,
        messageId: ephemeralSelected ? undefined : initialReply.id
      });
      return;
    }

    if (interaction.commandName === "download_status") {
      const allowed = await ensureLinkedAccount(interaction);
      if (!allowed) return;
      const jobId = interaction.options.getString("job_id", true);
      try {
        const state = await apiGet(`/downloads/bot/jobs/${encodeURIComponent(jobId)}`, { discordUserId: interaction.user.id }) as {
          job: {
            kind?: string;
            status: string;
            totalTracks?: number;
            completedTracks?: number;
            failedTracks?: number;
            resultUrl?: string;
            collectionUrl?: string;
            zipUrl?: string;
            resultExpiresAt?: string;
            qualityLabel?: string;
            error?: string;
            items?: Array<{ trackId?: string; title?: string; error?: string; qualityLabel?: string; resolvedCodec?: string; containerExt?: string; status?: string }>;
          };
        };
        const total = state.job.totalTracks ?? 1;
        const done = state.job.completedTracks ?? 0;
        const failed = state.job.failedTracks ?? 0;
        const failedSummary = formatFailedItemsText(state.job.items ?? []);
        const qualityText = formatResolvedQualityText(state.job);
        const statusView = renderMessage("download.status", {
          jobId,
          status: state.job.status,
          done,
          total,
          failed,
          resultUrl: state.job.resultUrl,
          collectionUrl: state.job.collectionUrl,
          zipUrl: state.job.zipUrl,
          resultExpiresAt: state.job.resultExpiresAt,
          qualityText,
          error: state.job.error,
          failedItemsText: failedSummary || undefined
        });
        await interaction.reply({
          content: statusView.content,
          embeds: statusView.embeds,
          components: statusView.components,
          flags: MessageFlags.Ephemeral
        });
      } catch (error) {
        await interaction.reply({
          content: "Failed to fetch job status.",
          flags: MessageFlags.Ephemeral
        });
      }
      return;
    }

    if (interaction.commandName === "spek") {
      const allowed = await ensureLinkedAccount(interaction);
      if (!allowed) return;

      const attachment = interaction.options.getAttachment("file", true);
      const details = (interaction.options.getString("details") ?? "basic") as "none" | "basic" | "full";
      const contentType = (attachment.contentType ?? "").toLowerCase();
      if (!isSpekAttachmentContentType(contentType, attachment.name ?? "")) {
        await interaction.reply({
          content: "Only audio files are accepted.",
          ...visibilityForInteraction(interaction)
        });
        return;
      }
      if ((attachment.size ?? 0) > 50 * 1024 * 1024) {
        await interaction.reply({
          content: "File too large. Max size is 50MB.",
          ...visibilityForInteraction(interaction)
        });
        return;
      }

      await interaction.reply({
        content: `${isEphemeralSelection(interaction) ? "" : `<@${interaction.user.id}> `}Generating spectrogram...`,
        ...visibilityForInteraction(interaction)
      });

      try {
        const source = await fetch(attachment.url);
        if (!source.ok) {
          throw new Error(`Failed to fetch attachment (${source.status})`);
        }

        const input = await source.arrayBuffer();
        const render = await apiPostBinary("/spek/bot/render", input, {
          "content-type": attachment.contentType ?? "application/octet-stream",
          "x-file-name": attachment.name ?? "upload"
        }, { discordUserId: interaction.user.id });
        const metaLine = formatAudioMeta(render.headers, details);
        const title = formatSpekTitle(render.headers, attachment.name ?? "Uploaded Audio");
        const metaText = metaLine.startsWith("\n") ? metaLine.slice(1) : metaLine;
        const embed = new EmbedBuilder()
          .setTitle(title)
          .setDescription(metaText || "No metadata details");

        await interaction.editReply({
          content: isEphemeralSelection(interaction) ? undefined : `<@${interaction.user.id}>`,
          embeds: [embed],
          files: [{ attachment: Buffer.from(render.bytes), name: "spek.png" }]
        });
      } catch (error) {
        console.error("Spek render failed", {
          discordUserId: interaction.user?.id,
          fileName: attachment.name,
          error: error instanceof Error ? error.message : String(error)
        });
        await safeEditReply(interaction, "Failed to generate spectrogram. Make sure the upload is a valid audio file.");
      }
      return;
    }

  });

  setInterval(() => {
    runtimeSessions.sweep();
  }, 60_000);

  await client.login(discordConfig.botToken);
}

run().catch((error) => {
  console.error(error);
  process.exit(1);
});
