import { auditConfig } from "../config";

export async function sendAuditWebhook(input: {
  action: string;
  actorDiscordId?: string;
  targetDiscordId?: string;
  source?: string;
  guildId?: string;
  channelId?: string;
  reason?: string;
  fields?: Record<string, unknown>;
}) {
  if (!auditConfig.webhookUrl) {
    return;
  }

  const lines = [
    `**Action:** ${input.action}`,
    `**Actor:** ${input.actorDiscordId ? `<@${input.actorDiscordId}>` : "unknown"}`,
    `**Target:** ${input.targetDiscordId ? `<@${input.targetDiscordId}>` : "n/a"}`,
    `**Source:** ${input.source ?? "unknown"}`,
    `**Guild:** ${input.guildId ?? "n/a"}`,
    `**Channel:** ${input.channelId ?? "n/a"}`,
    `**Reason:** ${input.reason ?? "n/a"}`
  ];
  if (input.fields && Object.keys(input.fields).length > 0) {
    lines.push("**Fields:**");
    for (const [key, value] of Object.entries(input.fields)) {
      lines.push(`- ${key}: ${value === undefined || value === null || value === "" ? "n/a" : String(value)}`);
    }
  }

  try {
    await fetch(auditConfig.webhookUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        content: lines.join("\n")
      })
    });
  } catch (error) {
    console.error("Failed to send audit webhook", error);
  }
}
