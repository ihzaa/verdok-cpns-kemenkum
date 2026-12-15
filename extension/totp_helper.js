/**
 * Verdok CPNS Kemenkum 2026 Co-Pilot — Local RFC 6238 TOTP Helper (Zero External Dependencies)
 *
 * Works in Chrome MV3 Service Worker, Side Panel, Content Scripts, and Node.js (Web Crypto API).
 * Supports both raw Base32 secrets (e.g. "JBSWY3DPEHPK3PXP") and full "otpauth://totp/..." URIs.
 */
(function (root) {
  const BASE32_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  const BASE32_LOOKUP = Object.create(null);
  for (let i = 0; i < BASE32_ALPHABET.length; i += 1) {
    BASE32_LOOKUP[BASE32_ALPHABET[i]] = i;
  }

  function normalizeAlgorithm(raw) {
    const alg = String(raw || "SHA1").toUpperCase().replace(/[^A-Z0-9]/g, "");
    if (alg === "SHA256") return "SHA-256";
    if (alg === "SHA512") return "SHA-512";
    return "SHA-1";
  }

  function extractTotpParams(rawInput) {
    const raw = String(rawInput || "").trim();
    if (!raw) {
      return { ok: false, error: "Secret OTP / QR Code masih kosong." };
    }

    let secret = raw;
    let digits = 6;
    let period = 30;
    let algorithm = "SHA-1";
    let issuer = "";
    let account = "";

    if (/^otpauth:\/\//i.test(raw)) {
      let parsed;
      try {
        parsed = new URL(raw);
      } catch {
        return { ok: false, error: "Format URI otpauth:// tidak valid." };
      }
      const kind = String(parsed.hostname || parsed.host || "").toLowerCase();
      if (kind && kind !== "totp") {
        return { ok: false, error: `Tipe OTP "${kind}" tidak didukung (harus totp).` };
      }
      secret = String(parsed.searchParams.get("secret") || "").trim();
      const d = Number(parsed.searchParams.get("digits"));
      if (Number.isInteger(d) && d >= 6 && d <= 8) digits = d;
      const p = Number(parsed.searchParams.get("period"));
      if (Number.isInteger(p) && p >= 5 && p <= 300) period = p;
      algorithm = normalizeAlgorithm(parsed.searchParams.get("algorithm"));
      issuer = String(parsed.searchParams.get("issuer") || "").trim();

      let label = "";
      try {
        label = decodeURIComponent(String(parsed.pathname || "").replace(/^\/+/, ""));
      } catch {
        label = String(parsed.pathname || "").replace(/^\/+/, "");
      }
      if (label.includes(":")) {
        const idx = label.indexOf(":");
        if (!issuer) issuer = label.slice(0, idx).trim();
        account = label.slice(idx + 1).trim();
      } else {
        account = label.trim();
      }
    }

    const cleaned = secret.replace(/[\s-]+/g, "").toUpperCase();
    const unpadded = cleaned.replace(/=+$/g, "");
    if (!unpadded) {
      return { ok: false, error: "Parameter secret tidak ditemukan pada input OTP." };
    }
    if (!/^[A-Z2-7]+$/.test(unpadded)) {
      return { ok: false, error: "Secret OTP bukan format Base32 yang valid (hanya A-Z dan 2-7)." };
    }
    if (unpadded.length < 8) {
      return { ok: false, error: "Secret OTP terlalu pendek (minimal 8 karakter Base32)." };
    }

    return {
      ok: true,
      secret: unpadded,
      digits,
      period,
      algorithm,
      issuer,
      account,
    };
  }

  function base32Decode(rawBase32) {
    const cleaned = String(rawBase32 || "")
      .replace(/[\s-]+/g, "")
      .replace(/=+$/g, "")
      .toUpperCase();
    if (!cleaned || !/^[A-Z2-7]+$/.test(cleaned)) {
      throw new Error("Base32 secret tidak valid.");
    }
    let bits = 0;
    let value = 0;
    const out = [];
    for (let i = 0; i < cleaned.length; i += 1) {
      const idx = BASE32_LOOKUP[cleaned[i]];
      if (idx === undefined) throw new Error(`Karakter Base32 tidak valid: ${cleaned[i]}`);
      value = (value << 5) | idx;
      bits += 5;
      if (bits >= 8) {
        out.push((value >>> (bits - 8)) & 0xff);
        bits -= 8;
      }
    }
    return new Uint8Array(out);
  }

  function counterToBytes(counter) {
    const buf = new Uint8Array(8);
    let c = Math.floor(Number(counter) || 0);
    for (let i = 7; i >= 0; i -= 1) {
      buf[i] = c & 0xff;
      c = Math.floor(c / 256);
    }
    return buf;
  }

  async function hmacSign(algorithm, keyBytes, msgBytes) {
    const subtle = root?.crypto?.subtle;
    if (!subtle || typeof subtle.importKey !== "function" || typeof subtle.sign !== "function") {
      throw new Error("Web Crypto API (crypto.subtle) tidak tersedia.");
    }
    const cryptoKey = await subtle.importKey(
      "raw",
      keyBytes,
      { name: "HMAC", hash: { name: algorithm } },
      false,
      ["sign"]
    );
    const sig = await subtle.sign("HMAC", cryptoKey, msgBytes);
    return new Uint8Array(sig);
  }

  async function generateTotp(rawInput, nowMs = Date.now()) {
    const parsed = extractTotpParams(rawInput);
    if (!parsed.ok) {
      return { ok: false, error: parsed.error };
    }
    try {
      const keyBytes = base32Decode(parsed.secret);
      const epochSec = Math.floor(Number(nowMs) / 1000);
      const counter = Math.floor(epochSec / parsed.period);
      const remainingSec = parsed.period - (epochSec % parsed.period);
      const digest = await hmacSign(parsed.algorithm, keyBytes, counterToBytes(counter));
      const offset = digest[digest.length - 1] & 0x0f;
      const binCode =
        ((digest[offset] & 0x7f) << 24) |
        ((digest[offset + 1] & 0xff) << 16) |
        ((digest[offset + 2] & 0xff) << 8) |
        (digest[offset + 3] & 0xff);
      const mod = 10 ** parsed.digits;
      const code = String(binCode % mod).padStart(parsed.digits, "0");
      return {
        ok: true,
        code,
        remainingSec,
        period: parsed.period,
        counter,
        digits: parsed.digits,
        algorithm: parsed.algorithm,
        issuer: parsed.issuer,
        account: parsed.account,
      };
    } catch (err) {
      return { ok: false, error: String(err?.message || err || "Gagal generate TOTP.") };
    }
  }

  async function generateTotpSafe(rawInput, opts = {}) {
    const minRemainingSec = Number.isFinite(Number(opts.minRemainingSec))
      ? Math.max(0, Math.min(15, Number(opts.minRemainingSec)))
      : 3;
    const nowFn = typeof opts.nowFn === "function" ? opts.nowFn : () => Date.now();
    const sleepFn =
      typeof opts.sleepFn === "function"
        ? opts.sleepFn
        : (ms) => new Promise((resolve) => setTimeout(resolve, ms));

    const first = await generateTotp(rawInput, nowFn());
    if (!first.ok) return first;
    if (first.remainingSec <= minRemainingSec) {
      const waitMs = Math.max(250, Math.round((first.remainingSec + 0.4) * 1000));
      await sleepFn(waitMs);
      const refreshed = await generateTotp(rawInput, nowFn());
      if (refreshed.ok) {
        return { ...refreshed, waitedMs: waitMs };
      }
      return refreshed;
    }
    return { ...first, waitedMs: 0 };
  }

  const api = {
    extractTotpParams,
    base32Decode,
    generateTotp,
    generateTotpSafe,
  };

  if (root) {
    root.VerdokTotp = api;
  }
  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }
})(typeof globalThis !== "undefined" ? globalThis : this);
