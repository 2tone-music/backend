import { describe, expect, it } from "bun:test";
import { formatAttachmentContentDisposition } from "./routes";

describe("download route headers", () => {
  it("formats Unicode attachment filenames with an ASCII fallback", () => {
    const header = formatAttachmentContentDisposition("✧☽ 𝒹 𝓇 𝑒 𝒶 𝓂 𝒾 𝓃 𝑔 ☾✧ 𝟜.mp3");

    expect(() => new Headers({ "content-disposition": header })).not.toThrow();
    expect(header).toContain('filename="d r e a m i n g 4.mp3"');
    expect(header).toContain("filename*=UTF-8''");
    expect(header).toContain("%E2%9C%A7");
  });

  it("removes unsafe characters from the fallback filename", () => {
    const header = formatAttachmentContentDisposition('a "quote" \\ slash.flac');

    expect(() => new Headers({ "content-disposition": header })).not.toThrow();
    expect(header).toContain('filename="a quote slash.flac"');
    expect(header).toContain("filename*=UTF-8''a%20%22quote%22%20%5C%20slash.flac");
  });
});
