import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

const BASE32_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

export function base32Encode(bytes: Uint8Array) {
  let bits = 0;
  let value = 0;
  let output = "";
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      output += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) {
    output += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  }
  return output;
}

export function base32Decode(input: string) {
  const normalized = input.toUpperCase().replace(/[\s=]/g, "");
  let bits = 0;
  let value = 0;
  const output: number[] = [];
  for (const char of normalized) {
    const index = BASE32_ALPHABET.indexOf(char);
    if (index === -1) {
      throw new Error("Invalid base32 character");
    }
    value = (value << 5) | index;
    bits += 5;
    if (bits >= 8) {
      output.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return new Uint8Array(output);
}

export function generateTotpSecret(byteLength = 20) {
  return base32Encode(randomBytes(byteLength));
}

export function hotp(key: Uint8Array, counter: bigint, digits = 6) {
  const counterBuffer = Buffer.alloc(8);
  counterBuffer.writeBigUInt64BE(counter);
  const digest = createHmac("sha1", key).update(counterBuffer).digest();
  const offset = digest[digest.length - 1]! & 0x0f;
  const binary =
    ((digest[offset]! & 0x7f) << 24) |
    (digest[offset + 1]! << 16) |
    (digest[offset + 2]! << 8) |
    digest[offset + 3]!;
  return (binary % 10 ** digits).toString().padStart(digits, "0");
}

export function totpAt(secretBase32: string, timestampMs: number, stepSeconds = 30, digits = 6) {
  const step = Math.floor(timestampMs / 1000 / stepSeconds);
  return hotp(base32Decode(secretBase32), BigInt(step), digits);
}

export function verifyTotp(secretBase32: string, code: string, options?: {
  timestampMs?: number;
  stepSeconds?: number;
  digits?: number;
  window?: number;
}): { valid: boolean; matchedStep: number | null } {
  const timestampMs = options?.timestampMs ?? Date.now();
  const stepSeconds = options?.stepSeconds ?? 30;
  const digits = options?.digits ?? 6;
  const window = options?.window ?? 1;

  if (!/^\d+$/.test(code) || code.length !== digits) {
    return { valid: false, matchedStep: null };
  }

  const key = base32Decode(secretBase32);
  const currentStep = Math.floor(timestampMs / 1000 / stepSeconds);
  const codeBuffer = Buffer.from(code, "utf8");
  let matchedStep: number | null = null;
  for (let offset = -window; offset <= window; offset += 1) {
    const step = currentStep + offset;
    if (step < 0) continue;
    const candidate = Buffer.from(hotp(key, BigInt(step), digits), "utf8");
    if (timingSafeEqual(candidate, codeBuffer) && matchedStep === null) {
      matchedStep = step;
    }
  }
  return { valid: matchedStep !== null, matchedStep };
}

export function buildOtpauthUri(input: {
  issuer: string;
  accountName: string;
  secret: string;
  digits?: number;
  periodSeconds?: number;
}) {
  const issuer = encodeURIComponent(input.issuer);
  const account = encodeURIComponent(input.accountName);
  const params = new URLSearchParams({
    secret: input.secret,
    issuer: input.issuer,
    algorithm: "SHA1",
    digits: String(input.digits ?? 6),
    period: String(input.periodSeconds ?? 30)
  });
  return `otpauth://totp/${issuer}:${account}?${params.toString()}`;
}

export function generateRecoveryCodes(count = 10) {
  const codes: string[] = [];
  for (let i = 0; i < count; i += 1) {
    const bytes = randomBytes(10);
    let code = "";
    for (let j = 0; j < 10; j += 1) {
      code += BASE32_ALPHABET[bytes[j]! % 32];
    }
    codes.push(`${code.slice(0, 5)}-${code.slice(5)}`);
  }
  return codes;
}

export function normalizeRecoveryCode(code: string) {
  return code.toUpperCase().replace(/[\s-]/g, "");
}
