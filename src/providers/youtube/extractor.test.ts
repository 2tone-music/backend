import { describe, expect, it } from "bun:test";
import { listAudioOptions, resolveBitrateKbps } from "./extractor";

const OPUS_251 = {
  format_id: "251",
  acodec: "opus",
  vcodec: "none",
  ext: "webm",
  tbr: 143.4,
  asr: 48000,
  filesize: 3_817_723
};
const OPUS_250 = { format_id: "250", acodec: "opus", vcodec: "none", ext: "webm", tbr: 69.9, asr: 48000 };
const AAC_140 = { format_id: "140", acodec: "mp4a.40.2", vcodec: "none", ext: "m4a", abr: 129.5, asr: 44100 };
const VIDEO_137 = { format_id: "137", acodec: "none", vcodec: "avc1.640028", ext: "mp4", tbr: 4400 };

describe("listAudioOptions", () => {
  it("keeps only audio formats and sorts them by bitrate descending", () => {
    const options = listAudioOptions({ duration: 213, formats: [OPUS_250, VIDEO_137, AAC_140, OPUS_251] });

    expect(options.map((option) => option.itag)).toEqual(["251", "140", "250"]);
    expect(options[1]?.codec).toBe("aac");
    expect(options[0]).toEqual({
      itag: "251",
      codec: "opus",
      container: "webm",
      bitrateKbps: 143,
      sampleRateHz: 48000,
      filesize: 3_817_723
    });
  });

  it("derives a bitrate from filesize and duration when abr/tbr are missing", () => {
    const options = listAudioOptions({
      duration: 200,
      formats: [{ format_id: "774", acodec: "opus", vcodec: "none", ext: "webm", filesize_approx: 6_400_000 }]
    });

    expect(options[0]?.bitrateKbps).toBe(256);
  });
});

describe("resolveBitrateKbps", () => {
  it("prefers the selected format's abr", () => {
    expect(resolveBitrateKbps({ format_id: "140", abr: 129.5 }, { duration: 213 }, [])).toBe(130);
  });

  it("falls back to the selected format's tbr when abr is missing", () => {
    expect(resolveBitrateKbps({ format_id: "251", tbr: 143.4 }, { duration: 213 }, [])).toBe(143);
  });

  it("falls back to the top-level info bitrate", () => {
    expect(resolveBitrateKbps({ format_id: "251" }, { duration: 213, tbr: 160 }, [])).toBe(160);
  });

  it("derives from filesize and duration when no bitrate is reported", () => {
    expect(resolveBitrateKbps({ format_id: "251", filesize: 3_817_723 }, { duration: 213 }, [])).toBe(143);
  });

  it("falls back to the matching enumerated option", () => {
    const options = listAudioOptions({ duration: 213, formats: [OPUS_251] });
    expect(resolveBitrateKbps({ format_id: "251" }, { duration: undefined }, options)).toBe(143);
  });

  it("returns undefined when nothing is available", () => {
    expect(resolveBitrateKbps({ format_id: "251" }, {}, [])).toBeUndefined();
  });
});
