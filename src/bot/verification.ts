import { EmbedBuilder, MessageFlags, PollLayoutType, SlashCommandBuilder } from "discord.js";
import { discordConfig } from "../config";

export type ManagedRole = "user" | "supporter" | "verified" | "admin";

export type VerificationDeps = {
  client: any;
  apiGet: (path: string, options?: { discordUserId?: string }) => Promise<any>;
  apiPatch: (path: string, body: unknown, options?: { discordUserId?: string }) => Promise<any>;
  syncDiscordRoles: (client: any, discordUserId: string, role: ManagedRole) => Promise<void>;
  safeDmUser: (client: any, userId: string, message: string) => Promise<void>;
};

const PROCESSED_EMOJI = "🏁";
const APPROVE_EMOJI = "✅";
const DENY_EMOJI = "❌";
const SUGGESTION_HEADER = "should get the verified role";
const PASS_REPLY_PREFIX = "Vote passed:";

const MAX_TIMEOUT_MS = 2_000_000_000;
const THREAD_CLOSE_DELAY_MS = 2 * 60 * 60 * 1000;

export function createSuggestCommand() {
  return new SlashCommandBuilder()
    .setName("suggest")
    .setDescription("Suggest another user for the verified (trusted) role via a community vote")
    .addUserOption((option: any) =>
      option
        .setName("user")
        .setDescription("The user to suggest for the verified role")
        .setRequired(true)
    )
    .addStringOption((option: any) =>
      option
        .setName("reason")
        .setDescription("Optional: plead your case to help the vote")
        .setRequired(false)
    );
}

function thresholdPercent() {
  return Math.round(discordConfig.suggestionThreshold * 100);
}

function memberHasVerifiedOrAdmin(member: any) {
  if (!member?.roles?.cache) return false;
  const ids = [discordConfig.verifiedRoleId, discordConfig.adminRoleId].filter(Boolean) as string[];
  return ids.some((id) => member.roles.cache.has(id));
}

function memberHasAdmin(member: any) {
  return Boolean(discordConfig.adminRoleId && member?.roles?.cache?.has(discordConfig.adminRoleId));
}

function clampQuestion(text: string) {
  return text.length <= 300 ? text : `${text.slice(0, 297)}...`;
}

function clampThreadName(text: string) {
  return text.length <= 100 ? text : `${text.slice(0, 97)}...`;
}

function parseSuggestionIds(message: any): { suggesterId: string; targetId: string } | null {
  const content = (message?.content ?? "").split("\n")[0] ?? "";
  if (!content.includes(SUGGESTION_HEADER)) return null;
  const mentions = [...content.matchAll(/<@!?(\d+)>/g)].map((m) => m[1]);
  if (mentions.length < 2) return null;
  return { suggesterId: mentions[0], targetId: mentions[1] };
}

function parseAdminReviewIds(message: any): { suggesterId: string; targetId: string } | null {
  const footer = message?.embeds?.[0]?.footer?.text ?? "";
  const target = footer.match(/target:(\d+)/)?.[1];
  const suggester = footer.match(/suggester:(\d+)/)?.[1];
  if (!target || !suggester) return null;
  return { suggesterId: suggester, targetId: target };
}

function reviewIsResolved(message: any) {
  return Boolean(message?.embeds?.[0]?.fields?.some((field: any) => field.name === "Resolution"));
}

function botHasReacted(message: any, emoji: string) {
  const reaction = message?.reactions?.cache?.find((r: any) => r.emoji?.name === emoji);
  return Boolean(reaction?.me);
}

async function getVerifiedVoterIds(guild: any): Promise<Set<string>> {
  const members = await guild.members.fetch();
  const ids = new Set<string>();
  for (const [, member] of members) {
    if (member.user?.bot) continue;
    if (discordConfig.botRoleId && member.roles?.cache?.has(discordConfig.botRoleId)) continue;
    if (memberHasVerifiedOrAdmin(member)) ids.add(member.id);
  }
  return ids;
}

async function getYesVoterIds(message: any): Promise<Set<string>> {
  const answers = message.poll?.answers;
  const yes = answers?.find?.((answer: any) => (answer.text ?? "").toLowerCase() === "yes");
  const ids = new Set<string>();
  if (!yes) return ids;

  let after: string | undefined;

  for (;;) {
    const voters = await yes.fetchVoters({ limit: 100, after }).catch(() => null);
    if (!voters || voters.size === 0) break;
    for (const [id] of voters) ids.add(id);
    if (voters.size < 100) break;
    after = voters.lastKey();
  }
  return ids;
}

async function findOpenSuggestionForTarget(channel: any, targetId: string) {
  const messages = await channel.messages.fetch({ limit: 50 }).catch(() => null);
  if (!messages) return null;
  for (const [, message] of messages) {
    if (!message.poll) continue;
    const ids = parseSuggestionIds(message);
    if (!ids || ids.targetId !== targetId) continue;
    if (botHasReacted(message, PROCESSED_EMOJI)) continue;
    const expires = message.poll.expiresTimestamp;
    if (expires && expires <= Date.now()) continue;
    return message;
  }
  return null;
}

function scheduleFinalize(message: any, deps: VerificationDeps) {
  const expires = message.poll?.expiresTimestamp;
  if (!expires) return;
  const delay = Math.min(Math.max(0, expires - Date.now()) + 5_000, MAX_TIMEOUT_MS);
  setTimeout(() => {
    void (async () => {
      try {
        const fresh = await message.channel.messages.fetch(message.id);
        await finalizeSuggestion(fresh, deps);
      } catch (error) {
        console.error("Verification finalize (scheduled) failed", {
          messageId: message.id,
          error: error instanceof Error ? error.message : String(error)
        });
      }
    })();
  }, delay);
}

async function closeSuggestionThread(message: any) {
  const thread = message?.thread;
  if (!thread || thread.archived) return;
  await thread.setLocked(true).catch(() => {});
  await thread.setArchived(true).catch(() => {});
}

function scheduleThreadClose(message: any, closeAt: number) {
  const delay = Math.min(Math.max(0, closeAt - Date.now()), MAX_TIMEOUT_MS);
  setTimeout(() => {
    void (async () => {
      const fresh = await message.channel.messages.fetch(message.id).catch(() => null);
      if (fresh) await closeSuggestionThread(fresh);
    })();
  }, delay);
}

export async function handleSuggestCommand(interaction: any, deps: VerificationDeps) {
  const target = interaction.options.getUser("user", true);
  const reason = interaction.options.getString("reason")?.trim() || undefined;

  if (!interaction.guild) {
    await interaction.reply({ content: "Use this command inside the server.", flags: MessageFlags.Ephemeral });
    return;
  }

  const invokerMember = await interaction.guild.members.fetch(interaction.user.id).catch(() => null);
  if (!memberHasVerifiedOrAdmin(invokerMember)) {
    await interaction.reply({
      content: "Only members with the verified role can suggest new verified users.",
      flags: MessageFlags.Ephemeral
    });
    return;
  }

  if (target.id === interaction.user.id) {
    await interaction.reply({ content: "You can't suggest yourself.", flags: MessageFlags.Ephemeral });
    return;
  }

  if (target.bot) {
    await interaction.reply({ content: "You can't suggest a bot.", flags: MessageFlags.Ephemeral });
    return;
  }

  const targetMember = await interaction.guild.members.fetch(target.id).catch(() => null);
  if (targetMember && memberHasVerifiedOrAdmin(targetMember)) {
    await interaction.reply({ content: `${target.username} already has the verified role.`, flags: MessageFlags.Ephemeral });
    return;
  }

  const channel = await deps.client.channels.fetch(discordConfig.suggestionVoteChannelId).catch(() => null);
  if (!channel || typeof channel.send !== "function") {
    await interaction.reply({ content: "The suggestion vote channel is not configured correctly.", flags: MessageFlags.Ephemeral });
    return;
  }

  let link: { linked: boolean; role?: string; status?: string };
  try {
    link = await deps.apiGet(`/auth/bot/users/by-discord/${encodeURIComponent(target.id)}/link-status`);
  } catch (error) {
    await interaction.reply({
      content: `Couldn't check the user's 2tone account: ${error instanceof Error ? error.message : String(error)}`,
      flags: MessageFlags.Ephemeral
    });
    return;
  }

  if (!link.linked) {
    await interaction.reply({
      content: `${target.username} hasn't linked a 2tone account yet. Ask them to link their Discord account on 2tone first, then suggest them again.`,
      flags: MessageFlags.Ephemeral
    });
    return;
  }

  if (link.role === "verified" || link.role === "admin") {
    await interaction.reply({ content: `${target.username} is already verified on 2tone.`, flags: MessageFlags.Ephemeral });
    return;
  }

  const existing = await findOpenSuggestionForTarget(channel, target.id);
  if (existing) {
    await interaction.reply({
      content: `There's already an open suggestion poll for ${target.username}: ${existing.url}`,
      flags: MessageFlags.Ephemeral
    });
    return;
  }

  const reasonLine = reason ? `\nReason: ${reason}` : "";
  try {
    const message = await channel.send({
      content:
        `<@${interaction.user.id}> suggests <@${target.id}> ${SUGGESTION_HEADER}.${reasonLine}\n` +
        `-# Verified members: vote below. Needs ≥${thresholdPercent()}% of all verified members to vote yes.\n` +
        `<@&${discordConfig.suggestionPingRoleId}>`,
      poll: {
        question: { text: clampQuestion(`Should ${target.username} get the verified role?`) },
        answers: [{ text: "Yes" }, { text: "No" }],
        duration: discordConfig.suggestionPollHours,
        allowMultiselect: false,
        layoutType: PollLayoutType.Default
      },
      allowedMentions: { roles: [discordConfig.suggestionPingRoleId] }
    });
    await message.startThread({
      name: clampThreadName(`Discuss: verify ${target.username}`),
      autoArchiveDuration: 10080
    }).catch((error: unknown) => {
      console.error("Failed to start suggestion thread", {
        messageId: message.id,
        error: error instanceof Error ? error.message : String(error)
      });
    });
    scheduleFinalize(message, deps);
    await interaction.reply({
      content: `Suggestion poll for ${target.username} created in <#${channel.id}>.`,
      flags: MessageFlags.Ephemeral
    });
  } catch (error) {
    console.error("Failed to create suggestion poll", {
      targetId: target.id,
      suggesterId: interaction.user.id,
      error: error instanceof Error ? error.message : String(error)
    });
    await interaction.reply({ content: "Failed to create the suggestion poll.", flags: MessageFlags.Ephemeral });
  }
}

async function postAdminReview(deps: VerificationDeps, info: {
  targetId: string;
  suggesterId: string;
  yes: number;
  total: number;
  percent: number;
}) {
  const channel = await deps.client.channels.fetch(discordConfig.suggestionAdminChannelId).catch(() => null);
  if (!channel || typeof channel.send !== "function") {
    console.error("Suggestion admin channel is not configured correctly", {
      channelId: discordConfig.suggestionAdminChannelId
    });
    return;
  }

  const embed = new EmbedBuilder()
    .setTitle("Verified role — admin approval needed")
    .setDescription(
      `<@${info.targetId}> passed the community vote.\n` +
      `Suggested by <@${info.suggesterId}>.\n` +
      `Vote: ${info.yes}/${info.total} verified members (${info.percent}%).\n\n` +
      `React ${APPROVE_EMOJI} to grant the verified role, ${DENY_EMOJI} to deny.`
    )
    .setFooter({ text: `target:${info.targetId} suggester:${info.suggesterId}` });

  const message = await channel.send({ embeds: [embed], allowedMentions: { parse: [] } });
  await message.react(APPROVE_EMOJI).catch(() => {});
  await message.react(DENY_EMOJI).catch(() => {});
}

export async function finalizeSuggestion(message: any, deps: VerificationDeps) {
  if (!message?.poll) return;
  if (botHasReacted(message, PROCESSED_EMOJI)) return;
  const ids = parseSuggestionIds(message);
  if (!ids) return;
  if (!message.guild) return;

  await message.react(PROCESSED_EMOJI).catch(() => {});

  const trusted = await getVerifiedVoterIds(message.guild);
  const yesVoters = await getYesVoterIds(message);
  let yes = 0;
  for (const id of yesVoters) {
    if (trusted.has(id)) yes += 1;
  }
  const total = trusted.size;
  const percent = total > 0 ? Math.round((yes / total) * 100) : 0;
  const passed = total > 0 && yes / total >= discordConfig.suggestionThreshold;

  if (passed) {
    await postAdminReview(deps, { targetId: ids.targetId, suggesterId: ids.suggesterId, yes, total, percent });
    await message.reply(
      `${PASS_REPLY_PREFIX} ${yes}/${total} verified members (${percent}%). Forwarded to admins for final approval.`
    ).catch(() => {});
    scheduleThreadClose(message, Date.now() + THREAD_CLOSE_DELAY_MS);
    await deps.safeDmUser(
      deps.client,
      ids.suggesterId,
      `Your verified-role suggestion for <@${ids.targetId}> passed the community vote (${yes}/${total}). It's now awaiting admin approval.`
    ).catch(() => {});
  } else {
    await message.reply(
      `Vote did not pass: ${yes}/${total} verified members voted yes (needs ≥${thresholdPercent()}%).`
    ).catch(() => {});
    await deps.safeDmUser(
      deps.client,
      ids.suggesterId,
      `Your verified-role suggestion for <@${ids.targetId}> did not pass the community vote (${yes}/${total}).`
    ).catch(() => {});
  }
}

async function resolveReview(message: any, statusLine: string) {
  const base = message.embeds?.[0];
  if (base) {
    const embed = EmbedBuilder.from(base).addFields({ name: "Resolution", value: statusLine });
    await message.edit({ embeds: [embed] }).catch(() => {});
  }
  await message.reactions.removeAll().catch(() => {});
}

export async function handleApprovalReaction(reaction: any, user: any, deps: VerificationDeps) {
  if (user.bot) return;

  if (reaction.partial) {
    try {
      await reaction.fetch();
    } catch {
      return;
    }
  }

  const message = reaction.message;
  if (message.partial) {
    try {
      await message.fetch();
    } catch {
      return;
    }
  }

  if (message.channelId !== discordConfig.suggestionAdminChannelId) return;
  if (message.author?.id !== deps.client.user?.id) return;

  const emoji = reaction.emoji?.name;
  if (emoji !== APPROVE_EMOJI && emoji !== DENY_EMOJI) return;

  const ids = parseAdminReviewIds(message);
  if (!ids) return;
  if (reviewIsResolved(message)) return;
  if (!message.guild) return;

  const member = await message.guild.members.fetch(user.id).catch(() => null);
  if (!member || !memberHasAdmin(member)) {
    await reaction.users.remove(user.id).catch(() => {});
    return;
  }

  if (emoji === DENY_EMOJI) {
    await resolveReview(message, `Denied by <@${user.id}>.`);
    await deps.safeDmUser(
      deps.client,
      ids.suggesterId,
      `Your verified-role suggestion for <@${ids.targetId}> was denied by an admin.`
    ).catch(() => {});
    return;
  }

  try {
    await deps.apiPatch(
      `/auth/bot/admin/users/by-discord/${encodeURIComponent(ids.targetId)}/role`,
      { role: "verified" },
      { discordUserId: user.id }
    );
    await deps.syncDiscordRoles(deps.client, ids.targetId, "verified");
  } catch (error) {
    await message.reply(
      `Failed to apply the verified role: ${error instanceof Error ? error.message : String(error)}`
    ).catch(() => {});
    return;
  }

  await resolveReview(message, `Approved by <@${user.id}> — <@${ids.targetId}> is now verified.`);
  await deps.safeDmUser(
    deps.client,
    ids.targetId,
    "You've been granted the verified (trusted) role on 2tone. You now have access to hi-res streaming."
  ).catch(() => {});
  await deps.safeDmUser(
    deps.client,
    ids.suggesterId,
    `Your verified-role suggestion for <@${ids.targetId}> was approved.`
  ).catch(() => {});
}

async function recoverThreadClose(message: any, messages: any, deps: VerificationDeps) {
  const thread = message.thread;
  if (!thread || thread.archived) return;

  let passReply: any = null;
  for (const [, m] of messages) {
    if (m.author?.id !== deps.client.user?.id) continue;
    if (m.reference?.messageId !== message.id) continue;
    if (!(m.content ?? "").startsWith(PASS_REPLY_PREFIX)) continue;
    passReply = m;
    break;
  }
  if (!passReply) return;
  const closeAt = passReply.createdTimestamp + THREAD_CLOSE_DELAY_MS;
  if (closeAt <= Date.now()) await closeSuggestionThread(message);
  else scheduleThreadClose(message, closeAt);
}

export async function recoverOpenSuggestions(deps: VerificationDeps) {
  const channel = await deps.client.channels.fetch(discordConfig.suggestionVoteChannelId).catch(() => null);
  if (!channel || typeof channel.messages?.fetch !== "function") return;

  const messages = await channel.messages.fetch({ limit: 50 }).catch(() => null);
  if (!messages) return;

  for (const [, message] of messages) {
    if (message.author?.id !== deps.client.user?.id) continue;
    if (!message.poll) continue;
    if (!parseSuggestionIds(message)) continue;
    if (botHasReacted(message, PROCESSED_EMOJI)) {
      await recoverThreadClose(message, messages, deps);
      continue;
    }

    const expires = message.poll.expiresTimestamp;
    if (!expires || expires <= Date.now()) {
      await finalizeSuggestion(message, deps).catch((error) => {
        console.error("Verification recovery finalize failed", {
          messageId: message.id,
          error: error instanceof Error ? error.message : String(error)
        });
      });
    } else {
      scheduleFinalize(message, deps);
    }
  }
}
