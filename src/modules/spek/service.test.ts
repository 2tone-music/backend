import { describe, expect, it } from "bun:test";
import { buildSpekColumns, getQualityProfile, isDisallowedVideoStream, isEffectivelyEmptyGrayBuffer, normalizeRenderOptions, spekSoxPalette } from "./service";

describe("spek render option normalization", () => {
  it("uses Spek-compatible defaults", () => {
    const options = normalizeRenderOptions({ nyquistHz: 22050 });
    expect(options.gain).toBe(0);
    expect(options.dynamicRangeDb).toBe(120);
    expect(options.startHz).toBe(0);
    expect(options.stopHz).toBe(22000);
    expect(options.showLegend).toBe(true);
  });

  it("uses the input nyquist for the Spek frequency range", () => {
    const options = normalizeRenderOptions({
      nyquistHz: 24000
    });
    expect(options.stopHz).toBe(24000);
    expect(options.startHz).toBe(0);
  });

  it("uses deterministic quality profiles", () => {
    const standard = getQualityProfile("standard");
    const high = getQualityProfile("high");
    expect(standard.width).toBe(960);
    expect(standard.height).toBe(540);
    expect(high.width).toBe(1200);
    expect(high.height).toBe(675);
  });
});

describe("spek algorithm port", () => {
  it("uses the upstream SoX palette shape", () => {
    expect(spekSoxPalette(0)).toEqual([0, 0, 0]);
    expect(spekSoxPalette(0.73)).toEqual([255, 156, 0]);
    expect(spekSoxPalette(1)).toEqual([255, 255, 255]);
  });

  it("builds fixed 1025-band Spek columns", () => {
    const samples = new Float32Array(44100);
    for (let i = 0; i < samples.length; i++) {
      samples[i] = Math.sin(2 * Math.PI * 1000 * i / 44100);
    }
    const columns = buildSpekColumns(samples, 44100, 1, 8);
    expect(columns).toHaveLength(8);
    expect(columns[0]).toHaveLength(1025);
  });
});

describe("empty frame detection", () => {
  it("flags near-black buffers as empty", () => {
    const black = new Uint8Array(1000).fill(0);
    expect(isEffectivelyEmptyGrayBuffer(black)).toBe(true);
  });

  it("keeps non-empty buffers visible", () => {
    const values = new Uint8Array(1000).fill(0);
    for (let i = 0; i < 60; i++) values[i] = 120;
    expect(isEffectivelyEmptyGrayBuffer(values)).toBe(false);
  });
});

describe("spek probe stream validation", () => {
  it("allows static image streams used as cover art", () => {
    expect(isDisallowedVideoStream({ codec_type: "video", codec_name: "png" })).toBe(false);
    expect(isDisallowedVideoStream({ codec_type: "video", codec_name: "mjpeg" })).toBe(false);
  });

  it("rejects real video streams", () => {
    expect(isDisallowedVideoStream({ codec_type: "video", codec_name: "theora" })).toBe(true);
    expect(isDisallowedVideoStream({ codec_type: "video", codec_name: "vp9" })).toBe(true);
  });
});
