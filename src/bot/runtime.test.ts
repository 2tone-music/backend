import { describe, expect, it } from "bun:test";
import { MessageUpdater, SessionManager, formatDiscordTimestamp, renderMessage } from "./runtime";

describe("runtime timestamps", () => {
  it("formats ISO timestamps as Discord local timestamps", () => {
    expect(formatDiscordTimestamp("2026-05-30T12:00:00.000Z")).toBe("<t:1780142400:f>");
  });

  it("leaves invalid timestamps unchanged", () => {
    expect(formatDiscordTimestamp("not-a-date")).toBe("not-a-date");
  });
});

describe("runtime renderMessage", () => {
  it("renders download status with summary", () => {
    const view = renderMessage("download.status", {
      jobId: "job_1",
      status: "processing",
      done: 1,
      total: 3,
      failed: 0
    });
    expect(view.embeds?.length).toBe(1);
  });

  it("renders download expiry as a Discord timestamp", () => {
    const view = renderMessage("download.result", {
      jobId: "job_1",
      status: "ready",
      resultUrl: "https://example.com/result.zip",
      resultExpiresAt: "2026-05-30T12:00:00.000Z"
    });
    const embed = view.embeds?.[0].toJSON();
    expect(embed.fields?.[0].value).toContain("Expires: <t:1780142400:f>");
  });

  it("renders resolved download quality", () => {
    const view = renderMessage("download.result", {
      jobId: "job_1",
      status: "ready",
      resultUrl: "https://example.com/result.m4a",
      qualityText: "SoundCloud aac_160k (AAC)"
    });

    const embed = view.embeds?.[0].toJSON();
    expect(embed.fields?.[0].value).toContain("Quality: SoundCloud aac_160k (AAC)");
  });

  it("does not render expiry for Discord-uploaded files", () => {
    const view = renderMessage("download.result", {
      jobId: "job_1",
      status: "ready",
      uploadedToDiscord: true,
      resultUrl: "https://api.2tone.xyz/downloads/files/file_1",
      resultExpiresAt: "2026-05-30T12:00:00.000Z",
      qualityText: "TIDAL AAC"
    });

    const embed = view.embeds?.[0].toJSON();
    expect(embed.fields?.[0].value).toContain("Uploaded to Discord");
    expect(embed.fields?.[0].value).toContain("Quality: TIDAL AAC");
    expect(embed.fields?.[0].value).not.toContain("Expires:");
    expect(embed.fields?.[0].value).not.toContain("https://api.2tone.xyz");
  });
});

describe("runtime updater", () => {
  it("debounces identical renders", async () => {
    const sessions = new SessionManager();
    const updater = new MessageUpdater(sessions);
    let editCount = 0;

    await updater.updateMessage({
      key: "k",
      templateId: "download.progress",
      nextState: { jobId: "1", stage: "queued" },
      edit: async () => {
        editCount += 1;
      }
    });

    await updater.updateMessage({
      key: "k",
      templateId: "download.progress",
      nextState: { jobId: "1", stage: "queued" },
      edit: async () => {
        editCount += 1;
      }
    });

    expect(editCount).toBe(1);
  });
});
