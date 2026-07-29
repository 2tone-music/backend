import { describe, expect, it } from "bun:test";
import {
  base32Decode,
  base32Encode,
  buildOtpauthUri,
  generateRecoveryCodes,
  generateTotpSecret,
  hotp,
  normalizeRecoveryCode,
  totpAt,
  verifyTotp
} from "./totp";

const encoder = new TextEncoder();

describe("base32", () => {
  const vectors: Array<[string, string]> = [
    ["", ""],
    ["f", "MY"],
    ["fo", "MZXQ"],
    ["foo", "MZXW6"],
    ["foob", "MZXW6YQ"],
    ["fooba", "MZXW6YTB"],
    ["foobar", "MZXW6YTBOI"]
  ];

  it("encodes RFC 4648 vectors without padding", () => {
    for (const [input, expected] of vectors) {
      expect(base32Encode(encoder.encode(input))).toBe(expected);
    }
  });

  it("decodes back to the original bytes", () => {
    for (const [input, encoded] of vectors) {
      expect(new TextDecoder().decode(base32Decode(encoded))).toBe(input);
    }
  });

  it("tolerates lowercase, padding, and whitespace", () => {
    expect(new TextDecoder().decode(base32Decode("mzxw6ytboi======"))).toBe("foobar");
    expect(new TextDecoder().decode(base32Decode("MZXW 6YTB OI"))).toBe("foobar");
  });

  it("rejects invalid characters", () => {
    expect(() => base32Decode("MZXW1")).toThrow();
  });
});

describe("hotp", () => {
  it("matches RFC 4226 Appendix D vectors", () => {
    const key = encoder.encode("12345678901234567890");
    const expected = [
      "755224", "287082", "359152", "969429", "338314",
      "254676", "287922", "162583", "399871", "520489"
    ];
    for (let counter = 0; counter < expected.length; counter += 1) {
      expect(hotp(key, BigInt(counter))).toBe(expected[counter]!);
    }
  });
});

describe("totp", () => {
  const secret = base32Encode(encoder.encode("12345678901234567890"));

  it("matches RFC 6238 Appendix B SHA1 vectors", () => {
    const vectors: Array<[number, string]> = [
      [59, "94287082"],
      [1111111109, "07081804"],
      [1111111111, "14050471"],
      [1234567890, "89005924"],
      [2000000000, "69279037"],
      [20000000000, "65353130"]
    ];
    for (const [seconds, expected] of vectors) {
      expect(totpAt(secret, seconds * 1000, 30, 8)).toBe(expected);
    }
  });

  it("accepts codes within the ±1 step window", () => {
    const now = 1111111111 * 1000;
    const current = totpAt(secret, now);
    const previous = totpAt(secret, now - 30_000);
    const next = totpAt(secret, now + 30_000);
    const currentStep = Math.floor(now / 1000 / 30);

    expect(verifyTotp(secret, current, { timestampMs: now })).toEqual({ valid: true, matchedStep: currentStep });
    expect(verifyTotp(secret, previous, { timestampMs: now })).toEqual({ valid: true, matchedStep: currentStep - 1 });
    expect(verifyTotp(secret, next, { timestampMs: now })).toEqual({ valid: true, matchedStep: currentStep + 1 });
  });

  it("rejects codes outside the window", () => {
    const now = 1111111111 * 1000;
    const stale = totpAt(secret, now - 60_000);
    const future = totpAt(secret, now + 60_000);
    expect(verifyTotp(secret, stale, { timestampMs: now }).valid).toBe(false);
    expect(verifyTotp(secret, future, { timestampMs: now }).valid).toBe(false);
  });

  it("rejects malformed codes", () => {
    expect(verifyTotp(secret, "12345").valid).toBe(false);
    expect(verifyTotp(secret, "abcdef").valid).toBe(false);
    expect(verifyTotp(secret, "1234567").valid).toBe(false);
  });
});

describe("secrets and recovery codes", () => {
  it("generates 160-bit base32 secrets", () => {
    const secret = generateTotpSecret();
    expect(secret).toMatch(/^[A-Z2-7]{32}$/);
    expect(base32Decode(secret).length).toBe(20);
  });

  it("generates formatted recovery codes", () => {
    const codes = generateRecoveryCodes();
    expect(codes.length).toBe(10);
    for (const code of codes) {
      expect(code).toMatch(/^[A-Z2-7]{5}-[A-Z2-7]{5}$/);
    }
    expect(new Set(codes).size).toBe(codes.length);
  });

  it("normalizes recovery codes", () => {
    expect(normalizeRecoveryCode(" ab2c3-de4f5 ")).toBe("AB2C3DE4F5");
  });
});

describe("otpauth uri", () => {
  it("builds a scannable uri", () => {
    const uri = buildOtpauthUri({ issuer: "2tone", accountName: "some user", secret: "MZXW6YTBOI" });
    expect(uri).toBe("otpauth://totp/2tone:some%20user?secret=MZXW6YTBOI&issuer=2tone&algorithm=SHA1&digits=6&period=30");
  });
});
