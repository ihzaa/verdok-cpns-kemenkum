/**
 * Headless SSO MyASN (Keycloak OIDC + PKCE + TOTP) login helper for SSC-ASN 2026.
 *
 * Replicates the exact login flow used by verifikasi-sscasn.bkn.go.id & extension/sso_relogin.js:
 *   1. GET  https://sso-siasn.bkn.go.id/auth/realms/public-siasn/protocol/openid-connect/auth
 *   2. POST form#kc-form-login (username, password)
 *   3. POST form#kc-otp-login-form (TOTP via extension/totp_helper.js) if required
 *   4. Extract ?code=... / #code=... from redirect back to verifikasi-sscasn.bkn.go.id
 *   5. POST .../protocol/openid-connect/token -> Keycloak access_token
 *   6. POST https://api-rekrutmen.bkn.go.id/verifikasi/api/auth/login-sso
 *      Header: Authorization: Bearer <keycloakAccessToken>
 *      Body:   { token: keycloakAccessToken }
 *      (fallback ke /auth/login-key jika 404)
 *      -> SSC-ASN API { accessToken, tokenType, userPrincipal }
 *
 * Security / safety:
 *   - Never bypasses CAPTCHAs (throws immediately if any captcha element is detected).
 *   - Never logs passwords, TOTP secrets, OTP codes, or raw JWT tokens.
 *   - Zero external dependencies; reuses extension/totp_helper.js directly.
 */

import crypto from "node:crypto";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const totpHelper = require("../extension/totp_helper.js");

const KEYCLOAK_BASE = "https://sso-siasn.bkn.go.id/auth";
const KEYCLOAK_REALM = "public-siasn";
const KEYCLOAK_CLIENT_ID = "verifikasi-sscasn";
const REDIRECT_URI = "https://verifikasi-sscasn.bkn.go.id/auth/login";
const VERIF_API_BASE = "https://api-rekrutmen.bkn.go.id/verifikasi/api";
const DEFAULT_UA =
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36";

const CAPTCHA_RE =
  /(?:g-recaptcha|h-captcha|cf-turnstile|iframe[^>]+src=["'][^"']*(?:recaptcha|hcaptcha|turnstile)|input[^>]+name=["'][^"']*captcha|img[^>]+src=["'][^"']*captcha)/i;

function decodeHtmlEntities(str) {
  return String(str || "")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_, h) => String.fromCharCode(parseInt(h, 16)));
}

function stripTags(html) {
  return decodeHtmlEntities(String(html || "").replace(/<[^>]*>/g, " "))
    .replace(/\s+/g, " ")
    .trim();
}

function extractKeycloakError(html) {
  const patterns = [
    /<span[^>]*class=["'][^"']*kc-feedback-text[^"']*["'][^>]*>([\s\S]*?)<\/span>/i,
    /<span[^>]*id=["']input-error(?:-(?:username|password|otp))?["'][^>]*>([\s\S]*?)<\/span>/i,
    /<div[^>]*class=["'][^"']*(?:alert-error|pf-(?:v5-)?c-alert[^>]*pf-m-danger)[^"']*["'][^>]*>([\s\S]*?)<\/div>/i,
  ];
  for (const re of patterns) {
    const m = String(html || "").match(re);
    if (m && m[1]) {
      const txt = stripTags(m[1]);
      if (txt && txt.length >= 3) return txt.slice(0, 220);
    }
  }
  return "";
}

function extractForm(html, idPattern) {
  const re = new RegExp(`<form[^>]*id=["'](${idPattern})["'][^>]*>([\\s\\S]*?)<\\/form>`, "i");
  const m = String(html || "").match(re);
  if (!m) return null;
  const openTag = m[0].slice(0, m[0].indexOf(">") + 1);
  const actionMatch = openTag.match(/\baction=["']([^"']+)["']/i);
  if (!actionMatch) return null;
  const action = decodeHtmlEntities(actionMatch[1]);
  const body = m[2];
  const hiddenFields = {};
  const inputRe = /<input\b[^>]*>/gi;
  let im;
  while ((im = inputRe.exec(body)) !== null) {
    const tag = im[0];
    const type = (tag.match(/\btype=["']([^"']+)["']/i)?.[1] || "").toLowerCase();
    const name = tag.match(/\bname=["']([^"']+)["']/i)?.[1];
    const value = decodeHtmlEntities(tag.match(/\bvalue=["']([^"']*)["']/i)?.[1] || "");
    if (name && type === "hidden") {
      hiddenFields[name] = value;
    }
  }
  const hasOtpField = /<input\b[^>]*\bname=["'](otp|totp)["']/i.exec(body);
  return {
    id: m[1],
    action,
    hiddenFields,
    otpFieldName: hasOtpField ? hasOtpField[1] : "otp",
  };
}

class CookieJar {
  constructor() {
    this.map = new Map();
  }
  ingest(res) {
    const setCookies =
      typeof res.headers?.getSetCookie === "function"
        ? res.headers.getSetCookie()
        : res.headers?.get?.("set-cookie")
          ? [res.headers.get("set-cookie")]
          : [];
    for (const raw of setCookies) {
      const firstPart = String(raw || "").split(";")[0];
      const eq = firstPart.indexOf("=");
      if (eq <= 0) continue;
      const name = firstPart.slice(0, eq).trim();
      const val = firstPart.slice(eq + 1).trim();
      if (/;\s*max-age\s*=\s*0\b/i.test(raw) || val === "") {
        this.map.delete(name);
      } else {
        this.map.set(name, val);
      }
    }
  }
  header() {
    return Array.from(this.map.entries())
      .map(([k, v]) => `${k}=${v}`)
      .join("; ");
  }
}

function parseOAuthCallbackParams(locationUrl) {
  const u = new URL(locationUrl);
  const out = {};
  for (const [k, v] of u.searchParams.entries()) out[k] = v;
  const hash = String(u.hash || "").replace(/^#/, "");
  if (hash) {
    for (const [k, v] of new URLSearchParams(hash).entries()) out[k] = v;
  }
  return out;
}

function decodeJwtPayload(jwt) {
  const parts = String(jwt || "").split(".");
  if (parts.length < 2) throw new Error("JWT Keycloak tidak valid.");
  return JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"));
}

export async function loginSsoHeadless({
  username,
  password,
  totpSecret,
  timeoutMs = 30000,
  onLog = () => {},
} = {}) {
  const user = String(username || "").trim();
  const pass = String(password || "");
  const otpSecret = String(totpSecret || "").trim();
  if (!user || !pass) {
    throw new Error("Username dan password SSO wajib diisi.");
  }

  const jar = new CookieJar();
  const makeFetchOpts = (targetUrl, extra = {}) => {
    const headers = {
      "user-agent": DEFAULT_UA,
      accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
      ...(extra.headers || {}),
    };
    let isSsoOrigin = false;
    try {
      isSsoOrigin = new URL(targetUrl).origin === "https://sso-siasn.bkn.go.id";
    } catch {
      isSsoOrigin = false;
    }
    if (isSsoOrigin) {
      const cookie = jar.header();
      if (cookie) headers.cookie = cookie;
    }
    return {
      ...extra,
      headers,
      redirect: "manual",
      signal: timeoutMs > 0 ? AbortSignal.timeout(timeoutMs) : undefined,
    };
  };

  function assertSsoActionOrigin(rawAction, baseUrl) {
    const resolved = new URL(rawAction, baseUrl);
    if (resolved.origin !== "https://sso-siasn.bkn.go.id") {
      throw new Error(`Origin form login tidak diizinkan: ${resolved.origin}`);
    }
    return resolved.toString();
  }

  async function followUntilStop(startUrl, init = {}) {
    let url = startUrl;
    let opts = init;
    for (let hop = 0; hop < 10; hop++) {
      const res = await fetch(url, makeFetchOpts(url, opts));
      if (new URL(url).origin === "https://sso-siasn.bkn.go.id") {
        jar.ingest(res);
      }
      if (res.status >= 300 && res.status < 400) {
        const loc = res.headers.get("location");
        if (!loc) return { res, url, html: "" };
        const nextUrl = new URL(loc, url);
        if (nextUrl.origin === "https://verifikasi-sscasn.bkn.go.id") {
          return { callbackUrl: nextUrl.toString(), res, url: nextUrl.toString(), html: "" };
        }
        url = nextUrl.toString();
        opts = { method: "GET" };
        continue;
      }
      const html = await res.text();
      return { res, url, html };
    }
    throw new Error("Terlalu banyak redirect pada alur SSO Keycloak.");
  }

  // PKCE + OIDC state
  const codeVerifier = crypto.randomBytes(32).toString("base64url");
  const codeChallenge = crypto.createHash("sha256").update(codeVerifier).digest("base64url");
  const state = crypto.randomUUID();
  const nonce = crypto.randomUUID();

  const authUrl = new URL(`${KEYCLOAK_BASE}/realms/${KEYCLOAK_REALM}/protocol/openid-connect/auth`);
  authUrl.searchParams.set("client_id", KEYCLOAK_CLIENT_ID);
  authUrl.searchParams.set("redirect_uri", REDIRECT_URI);
  authUrl.searchParams.set("state", state);
  authUrl.searchParams.set("nonce", nonce);
  authUrl.searchParams.set("response_mode", "fragment");
  authUrl.searchParams.set("response_type", "code");
  authUrl.searchParams.set("scope", "openid");
  authUrl.searchParams.set("code_challenge", codeChallenge);
  authUrl.searchParams.set("code_challenge_method", "S256");

  onLog("SSO step 1: membuka halaman login Keycloak...");
  let step = await followUntilStop(authUrl.toString(), { method: "GET" });

  // Step 2: submit username & password
  if (!step.callbackUrl) {
    if (CAPTCHA_RE.test(step.html)) {
      throw new Error("CAPTCHA terdeteksi pada halaman login SSO — tidak dapat login headless.");
    }
    const loginForm = extractForm(step.html, "kc-form-login");
    if (!loginForm) {
      const kcErr = extractKeycloakError(step.html);
      throw new Error(kcErr || `Form login Keycloak tidak ditemukan (HTTP ${step.res.status}).`);
    }
    const formBody = new URLSearchParams({
      ...loginForm.hiddenFields,
      username: user,
      password: pass,
      credentialId: "",
    });
    const actionUrl = assertSsoActionOrigin(loginForm.action, step.url);
    onLog("SSO step 2: mengirim kredensial...");
    step = await followUntilStop(actionUrl, {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        origin: "https://sso-siasn.bkn.go.id",
        referer: step.url,
      },
      body: formBody.toString(),
    });
  }

  // Step 3: submit TOTP jika Keycloak meminta OTP
  if (!step.callbackUrl) {
    if (CAPTCHA_RE.test(step.html)) {
      throw new Error("CAPTCHA terdeteksi setelah submit kredensial SSO — tidak dapat login headless.");
    }
    const otpForm = extractForm(step.html, "kc-otp-login-form");
    if (otpForm) {
      if (!otpSecret) {
        throw new Error("SSO meminta kode OTP, tetapi totpSecret belum diisi.");
      }
      const otpRes = await totpHelper.generateTotpSafe(otpSecret, { minRemainingSec: 3 });
      if (!otpRes.ok) {
        throw new Error(`Gagal generate TOTP: ${otpRes.error}`);
      }
      const otpBody = new URLSearchParams({
        ...otpForm.hiddenFields,
        [otpForm.otpFieldName]: otpRes.code,
        login: "Sign In",
      });
      const actionUrl = assertSsoActionOrigin(otpForm.action, step.url);
      onLog(
        otpRes.waitedMs > 0
          ? `SSO step 3: mengirim kode OTP (menunggu window baru ${Math.round(otpRes.waitedMs / 100) / 10}s)...`
          : "SSO step 3: mengirim kode OTP..."
      );
      step = await followUntilStop(actionUrl, {
        method: "POST",
        headers: {
          "content-type": "application/x-www-form-urlencoded",
          origin: "https://sso-siasn.bkn.go.id",
          referer: step.url,
        },
        body: otpBody.toString(),
      });
    }
  }

  if (!step.callbackUrl) {
    if (CAPTCHA_RE.test(step.html)) {
      throw new Error("CAPTCHA terdeteksi pada tahap akhir SSO — tidak dapat login headless.");
    }
    const kcErr = extractKeycloakError(step.html);
    throw new Error(kcErr || `Login SSO belum menghasilkan redirect callback (HTTP ${step.res.status}).`);
  }

  // Step 4: extract OAuth code
  const params = parseOAuthCallbackParams(step.callbackUrl);
  if (params.error) {
    throw new Error(`SSO error: ${params.error_description || params.error}`);
  }
  if (!params.code) {
    throw new Error("Redirect callback SSO tidak memuat parameter code.");
  }
  if (params.state && params.state !== state) {
    throw new Error("State OAuth SSO tidak cocok.");
  }

  // Step 5: exchange authorization code -> Keycloak access_token
  onLog("SSO step 4: menukar code menjadi token Keycloak...");
  const tokenRes = await fetch(
    `${KEYCLOAK_BASE}/realms/${KEYCLOAK_REALM}/protocol/openid-connect/token`,
    {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        "user-agent": DEFAULT_UA,
        origin: "https://verifikasi-sscasn.bkn.go.id",
        referer: "https://verifikasi-sscasn.bkn.go.id/",
      },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code: params.code,
        client_id: KEYCLOAK_CLIENT_ID,
        redirect_uri: REDIRECT_URI,
        code_verifier: codeVerifier,
      }).toString(),
      signal: timeoutMs > 0 ? AbortSignal.timeout(timeoutMs) : undefined,
    }
  );
  const kcTokenText = await tokenRes.text();
  if (!tokenRes.ok) {
    throw new Error(`Gagal tukar token Keycloak (HTTP ${tokenRes.status}): ${kcTokenText.slice(0, 200)}`);
  }
  const kcTokenJson = JSON.parse(kcTokenText);
  const kcAccessToken = kcTokenJson?.access_token;
  if (!kcAccessToken) {
    throw new Error("Response token Keycloak tidak memuat access_token.");
  }

  // Step 6: exchange Keycloak access_token -> SSC-ASN Verifikasi API JWT
  // BKN mengganti /auth/login-key menjadi /auth/login-sso (dengan Bearer token di header & body).
  // Unwrap response mengikuti handleLoginAuthResponse() Angular: mapData.data ?? data ?? root.
  const payload = decodeJwtPayload(kcAccessToken);
  const preferredUsername = payload?.preferred_username || user;
  onLog("SSO step 5: menukar token Keycloak ke JWT API SSC-ASN (/auth/login-sso)...");
  const baseHeaders = {
    "content-type": "application/json",
    accept: "application/json, text/plain, */*",
    "user-agent": DEFAULT_UA,
    origin: "https://verifikasi-sscasn.bkn.go.id",
    referer: "https://verifikasi-sscasn.bkn.go.id/",
  };

  let bknRes = await fetch(`${VERIF_API_BASE}/auth/login-sso`, {
    method: "POST",
    headers: {
      ...baseHeaders,
      authorization: `Bearer ${kcAccessToken}`,
    },
    body: JSON.stringify({ token: kcAccessToken }),
    signal: timeoutMs > 0 ? AbortSignal.timeout(timeoutMs) : undefined,
  });
  let usedEndpoint = "/auth/login-sso";
  if (bknRes.status === 404) {
    onLog("SSO step 5b: /auth/login-sso 404, mencoba fallback /auth/login-key...");
    usedEndpoint = "/auth/login-key";
    bknRes = await fetch(`${VERIF_API_BASE}/auth/login-key`, {
      method: "POST",
      headers: baseHeaders,
      body: JSON.stringify({
        username: preferredUsername,
        password: "secret",
        token: kcAccessToken,
      }),
      signal: timeoutMs > 0 ? AbortSignal.timeout(timeoutMs) : undefined,
    });
  }
  const bknText = await bknRes.text();
  if (!bknRes.ok) {
    throw new Error(`Gagal ${usedEndpoint} SSC-ASN (HTTP ${bknRes.status}): ${bknText.slice(0, 220)}`);
  }
  const bknRaw = JSON.parse(bknText);
  if (bknRaw?.success === false) {
    throw new Error(`Gagal ${usedEndpoint} SSC-ASN: ${bknRaw?.message || "success=false"}`);
  }
  const bknAuth = bknRaw?.mapData?.data ?? bknRaw?.data ?? bknRaw;
  const finalToken = bknAuth?.accessToken || bknAuth?.access_token;
  if (!finalToken) {
    throw new Error(`Response ${usedEndpoint} tidak memuat accessToken.`);
  }

  return {
    accessToken: String(finalToken).trim(),
    tokenType: bknAuth.tokenType || bknAuth.token_type || "Bearer",
    userPrincipal: bknAuth.userPrincipal || null,
  };
}
