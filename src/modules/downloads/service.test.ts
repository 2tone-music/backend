import { describe, expect, it } from "bun:test";
import { formatResolvedQuality, inferDownloadProvider, parseDownloadQuality } from "./service";

describe("download provider inference", () => {
  it("infers SoundCloud URLs", () => {
    expect(inferDownloadProvider("https://soundcloud.com/scaapes/xxx_ultimate_destruction_2008_xxxmp3")).toBe("soundcloud");
    expect(inferDownloadProvider("https://api-v2.soundcloud.com/tracks?ids=2116580226")).toBe("soundcloud");
  });

  it("infers YouTube Music URLs", () => {
    expect(inferDownloadProvider("https://music.youtube.com/watch?v=dQw4w9WgXcQ")).toBe("youtube");
  });

  it("keeps TIDAL as the fallback for ambiguous inputs", () => {
    expect(inferDownloadProvider("2116580226")).toBe("tidal");
    expect(inferDownloadProvider("https://tidal.com/browse/track/123")).toBe("tidal");
  });

  it("does not infer regular YouTube URLs as YouTube Music", () => {
    expect(inferDownloadProvider("https://www.youtube.com/watch?v=dQw4w9WgXcQ")).toBe("tidal");
    expect(inferDownloadProvider("https://youtube.com/shorts/dQw4w9WgXcQ")).toBe("tidal");
    expect(inferDownloadProvider("https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ")).toBe("tidal");
    expect(inferDownloadProvider("https://youtu.be/dQw4w9WgXcQ")).toBe("tidal");
    expect(inferDownloadProvider("https://yt.be/dQw4w9WgXcQ")).toBe("tidal");
  });

  it("honors explicit provider selection", () => {
    expect(inferDownloadProvider("2116580226", "soundcloud")).toBe("soundcloud");
  });
});

describe("parseDownloadQuality", () => {
  it("strips the provider prefix and maps the generic tier", () => {
    expect(parseDownloadQuality("td:lossless")).toEqual({ quality: "LOSSLESS" });
    expect(parseDownloadQuality("td:hires")).toEqual({ quality: "HIRES" });
    expect(parseDownloadQuality("sc:high")).toEqual({ quality: "HIGH" });
  });

  it("extracts the YouTube format and defaults its tier to HIGH", () => {
    expect(parseDownloadQuality("ytm:opus")).toEqual({ quality: "HIGH", format: "opus" });
    expect(parseDownloadQuality("ytm:m4a")).toEqual({ quality: "HIGH", format: "m4a" });
  });

  it("still accepts legacy unprefixed values", () => {
    expect(parseDownloadQuality("lossless")).toEqual({ quality: "LOSSLESS" });
    expect(parseDownloadQuality(undefined)).toEqual({ quality: "HIGH" });
  });
});

describe("download resolved quality labels", () => {
  it("shows SoundCloud fallback quality when lossless was requested", () => {
    expect(formatResolvedQuality("soundcloud", "LOSSLESS", "aac", ["aac_160k"])).toBe("SoundCloud aac_160k (AAC) (Lossless unavailable)");
  });

  it("shows TIDAL lossless fallback when HiRes was requested", () => {
    expect(formatResolvedQuality("tidal", "HIRES", "flac", ["FLAC"])).toBe("TIDAL FLAC Lossless (HiRes unavailable)");
  });

  it("keeps TIDAL HiRes only when HiRes was actually returned", () => {
    expect(formatResolvedQuality("tidal", "HIRES", "flac", ["FLAC_HIRES"])).toBe("TIDAL FLAC HiRes");
  });
});
