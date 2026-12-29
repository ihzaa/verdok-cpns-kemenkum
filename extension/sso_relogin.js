/**
 * Verdok CPNS Kemenkum 2026 Co-Pilot — Opt-in SSO MyASN Auto-Relogin Content Script
 *
 * Operates strictly on verifikasi-sscasn.bkn.go.id and sso-siasn.bkn.go.id.
 * Never receives or stores raw TOTP secrets: background.js validates the origin,
 * holds the multi-tab mutex, and returns only the exact step action/code needed.
 * Never bypasses CAPTCHAs and immediately halts on any Keycloak authentication error.
 */
(function () {
  if (typeof window !== "undefined" && window.__verdokSsoReloginLoaded) {
    return;
  }
  if (typeof window !== "undefined") {
    window.__verdokSsoReloginLoaded = true;
  }

  const VERIF_HOST = "verifikasi-sscasn.bkn.go.id";
  const SSO_HOST = "sso-siasn.bkn.go.id";
  const LIST_PAGE_RE = /\/portal\/verification\/(?:verifikator|supervisor)\/[^/?#]+\/?(?:[?#].*)?$/i;
  const DETAIL_PAGE_RE = /\/portal\/verification\/(?:verifikator|supervisor)\/[^/?#]+\/detail(?:[/?#]|$)/i;
  const LOGIN_PATH_RE = /\/auth\/login(?:[/?#]|$)/i;
  const AUTHENTICATED_PATH_RE = /^\/(?:portal|dashboard|verif|home)(?:\/|$)/i;
  const OIDC_CALLBACK_RE = /(?:^|[#&?])(?:code|session_state|access_token)=/i;
  const OIDC_CALLBACK_TTL_MS = 20000;
  const BANNER_ID = "verdok-relogin-banner";

  let inFlight = false;
  let lastObservedHref = "";
  let lastRememberedListUrl = "";
  let submittedStepKey = "";

  function getHost() {
    try {
      return String(window.location.hostname || "").toLowerCase();
    } catch {
      return "";
    }
  }

  function hasRecentOidcCallback() {
    const hashAndSearch = `${window.location.search || ""}${window.location.hash || ""}`;
    if (OIDC_CALLBACK_RE.test(hashAndSearch)) {
      try {
        window.sessionStorage?.setItem("__verdokOidcCallbackAt", String(Date.now()));
      } catch {
        // ignore storage errors
      }
      return true;
    }
    try {
      const ts = Number(window.sessionStorage?.getItem("__verdokOidcCallbackAt") || 0);
      if (ts > 0 && Date.now() - ts < OIDC_CALLBACK_TTL_MS) {
        return true;
      }
    } catch {
      // ignore
    }
    return false;
  }

  function clearRecentOidcCallbackFlag() {
    try {
      window.sessionStorage?.removeItem("__verdokOidcCallbackAt");
      window.sessionStorage?.removeItem("__verdokOidcError");
    } catch {
      // ignore
    }
  }

  function hasLocalAuthToken() {
    try {
      for (const k of Object.keys(window.localStorage || {})) {
        if (/auth|token|user/i.test(k)) {
          const raw = window.localStorage.getItem(k) || "";
          if (!raw) continue;
          if (raw.startsWith("{")) {
            const parsed = JSON.parse(raw);
            if (parsed?.accessToken || parsed?.access_token || parsed?.token) {
              return true;
            }
          }
        }
      }
    } catch {
      // ignore storage errors
    }
    return false;
  }

  function isVisible(el) {
    if (!el || typeof el.getBoundingClientRect !== "function") return false;
    if (el.disabled) return false;
    try {
      const style = typeof window.getComputedStyle === "function" ? window.getComputedStyle(el) : null;
      if (style && (style.display === "none" || style.visibility === "hidden" || style.opacity === "0")) {
        return false;
      }
      const rect = el.getBoundingClientRect();
      return rect.width > 0 || rect.height > 0 || el.offsetParent !== null;
    } catch {
      return true;
    }
  }

  function sendRuntimeMsg(payload) {
    return new Promise((resolve) => {
      if (!chrome?.runtime?.sendMessage) {
        resolve(null);
        return;
      }
      try {
        chrome.runtime.sendMessage(payload, (resp) => {
          if (chrome.runtime.lastError) {
            resolve(null);
            return;
          }
          resolve(resp || null);
        });
      } catch {
        resolve(null);
      }
    });
  }

  function showBanner(text, kind = "info") {
    if (typeof document === "undefined" || !document.body) return;
    let el = document.getElementById(BANNER_ID);
    if (!el) {
      el = document.createElement("div");
      el.id = BANNER_ID;
      el.style.position = "fixed";
      el.style.top = "12px";
      el.style.right = "12px";
      el.style.zIndex = "2147483646";
      el.style.maxWidth = "360px";
      el.style.padding = "9px 13px";
      el.style.borderRadius = "8px";
      el.style.fontFamily = "system-ui, -apple-system, Segoe UI, Roboto, sans-serif";
      el.style.fontSize = "12px";
      el.style.fontWeight = "600";
      el.style.lineHeight = "1.35";
      el.style.boxShadow = "0 4px 16px rgba(0,0,0,0.18)";
      el.style.border = "1px solid transparent";
      document.body.appendChild(el);
    }
    if (kind === "error") {
      el.style.background = "#fef2f2";
      el.style.color = "#991b1b";
      el.style.borderColor = "#fca5a5";
    } else if (kind === "success") {
      el.style.background = "#f0fdf4";
      el.style.color = "#166534";
      el.style.borderColor = "#86efac";
    } else {
      el.style.background = "#eff6ff";
      el.style.color = "#1e3a8a";
      el.style.borderColor = "#93c5fd";
    }
    el.textContent = text;
  }

  function setNativeInputValue(input, value) {
    if (!input) return;
    try {
      const proto = window.HTMLInputElement?.prototype;
      const desc = proto ? Object.getOwnPropertyDescriptor(proto, "value") : null;
      if (desc && typeof desc.set === "function") {
        desc.set.call(input, value);
      } else {
        input.value = value;
      }
    } catch {
      input.value = value;
    }
    try {
      input.dispatchEvent(new Event("input", { bubbles: true }));
      input.dispatchEvent(new Event("change", { bubbles: true }));
    } catch {
      // ignore synthetic event issues in minimal environments
    }
  }

  function detectCaptchaElement() {
    if (typeof document === "undefined") return false;
    const selectors = [
      'iframe[src*="recaptcha" i]',
      'iframe[src*="turnstile" i]',
      'iframe[src*="hcaptcha" i]',
      ".g-recaptcha",
      ".cf-turnstile",
      ".h-captcha",
      'input[name*="captcha" i]',
      'img[src*="captcha" i]',
    ];
    for (const sel of selectors) {
      const node = document.querySelector(sel);
      if (node && isVisible(node)) return true;
    }
    return false;
  }

  function detectKeycloakErrorText() {
    if (typeof document === "undefined") return "";
    const selectors = [
      ".kc-feedback-text",
      "#input-error",
      "#input-error-username",
      "#input-error-password",
      "#input-error-otp",
      ".alert-error",
      ".pf-c-alert.pf-m-danger",
      ".pf-v5-c-alert.pf-m-danger",
    ];
    for (const sel of selectors) {
      const nodes = document.querySelectorAll(sel);
      for (const n of nodes) {
        if (!isVisible(n)) continue;
        const txt = String(n.textContent || "").replace(/\s+/g, " ").trim();
        if (txt && txt.length >= 3) {
          return txt.slice(0, 220);
        }
      }
    }
    return "";
  }

  function findSsoButtonOnVerifLogin() {
    if (typeof document === "undefined") return null;
    const direct = document.querySelector("button.btn.btn-login-sso, button.btn-login-sso");
    if (direct && isVisible(direct)) return direct;
    const buttons = Array.from(document.querySelectorAll("button, a"));
    for (const btn of buttons) {
      if (!isVisible(btn)) continue;
      const txt = String(btn.innerText || btn.textContent || "").replace(/\s+/g, " ").trim();
      if (/Masuk\s+dengan\s+SSO\s+MyASN/i.test(txt) || /\bSSO\s+MyASN\b/i.test(txt)) {
        return btn;
      }
    }
    return null;
  }

  function ensureAsnTabSelected() {
    if (typeof document === "undefined") return false;
    if (findSsoButtonOnVerifLogin()) return true;
    const tabs = Array.from(document.querySelectorAll(".login-tab, button, a, [role='tab'], li"));
    for (const t of tabs) {
      if (!isVisible(t)) continue;
      const txt = String(t.innerText || t.textContent || "").replace(/\s+/g, " ").trim();
      if (/^ASN$/i.test(txt)) {
        t.click();
        return true;
      }
    }
    return false;
  }

  function findOtpFormAndInput() {
    if (typeof document === "undefined") return null;
    const form = document.querySelector("form#kc-otp-login-form");
    const input =
      (form && form.querySelector('input#otp, input[name="otp"], input[name="totp"]')) ||
      document.querySelector('input#otp, input[name="otp"], input[name="totp"]');
    if (!input || !isVisible(input)) return null;
    const targetForm = form || input.closest("form");
    const submitBtn =
      (targetForm &&
        targetForm.querySelector(
          'input#kc-login, button#kc-login, input[name="login"], button[type="submit"], input[type="submit"]'
        )) ||
      document.querySelector('input#kc-login, button#kc-login, button[type="submit"], input[type="submit"]');
    return { form: targetForm, input, submitBtn };
  }

  function findCredentialsFormAndInputs() {
    if (typeof document === "undefined") return null;
    const form = document.querySelector("form#kc-form-login");
    const userInput =
      (form && form.querySelector('input#username, input[name="username"]')) ||
      document.querySelector('input#username, input[name="username"]');
    const passInput =
      (form && form.querySelector('input#password, input[name="password"]')) ||
      document.querySelector('input#password, input[name="password"]');
    if (!userInput || !passInput || !isVisible(userInput) || !isVisible(passInput)) return null;
    const targetForm = form || userInput.closest("form");
    const submitBtn =
      (targetForm &&
        targetForm.querySelector(
          'input#kc-login, button#kc-login, input[name="login"], button[type="submit"], input[type="submit"]'
        )) ||
      document.querySelector('input#kc-login, button#kc-login, button[type="submit"], input[type="submit"]');
    return { form: targetForm, userInput, passInput, submitBtn };
  }

  function submitFormCleanly(form, submitBtn) {
    if (submitBtn && typeof submitBtn.click === "function") {
      submitBtn.click();
      return;
    }
    if (form && typeof form.requestSubmit === "function") {
      form.requestSubmit();
      return;
    }
    if (form && typeof form.submit === "function") {
      form.submit();
    }
  }

  async function handleVerifHost() {
    const href = String(window.location.href || "");
    const pathname = String(window.location.pathname || "/");

    // 1. Remember the user's current Verifikator list URL so we can return here after relogin
    if (LIST_PAGE_RE.test(href) && !DETAIL_PAGE_RE.test(href) && href !== lastRememberedListUrl) {
      lastRememberedListUrl = href;
      void sendRuntimeMsg({ type: "SSO_RELOGIN_REMEMBER_LIST_URL", url: href });
    }

    // 2. Handle /auth/login
    if (LOGIN_PATH_RE.test(pathname) || LOGIN_PATH_RE.test(href)) {
      const recentCallback = hasRecentOidcCallback();
      // CRITICAL: Never click SSO Login while Angular/keycloak-js is exchanging the OIDC callback code!
      // (keycloak-js strips #state=...&code=... via history.replaceState within ~50ms of boot!)
      if (recentCallback) {
        showBanner("Verdok Auto-Relogin: menyelesaikan callback SSO MyASN...", "info");
        return;
      }

      const stepKey = `login_page:${pathname}`;
      if (submittedStepKey === stepKey) return;

      const resp = await sendRuntimeMsg({
        type: "SSO_RELOGIN_REQUEST_STEP",
        step: "login_page",
        url: href,
        recentOidcCallback: recentCallback,
      });
      if (!resp) return;
      if (resp.action === "blocked") {
        showBanner(`Verdok Auto-Relogin dijeda: ${resp.reason || "Cek Side Panel"}`, "error");
        return;
      }
      if (resp.action === "wait_callback") {
        showBanner("Verdok Auto-Relogin: menunggu autentikasi SSO selesai...", "info");
        return;
      }
      if (resp.action === "wait_other_tab") {
        showBanner("Verdok Auto-Relogin: menunggu tab lain menyelesaikan login SSO...", "info");
        return;
      }
      if (resp.action !== "click_sso") return;

      ensureAsnTabSelected();
      let ssoBtn = findSsoButtonOnVerifLogin();
      if (!ssoBtn) {
        await new Promise((r) => setTimeout(r, 400));
        ssoBtn = findSsoButtonOnVerifLogin();
      }
      if (ssoBtn) {
        submittedStepKey = stepKey;
        showBanner("Verdok Auto-Relogin: membuka SSO MyASN...", "info");
        ssoBtn.click();
      } else {
        // Roll back phase=sso_clicked so the 2400ms retry can click once the SPA finishes rendering
        void sendRuntimeMsg({ type: "SSO_RELOGIN_SSO_BTN_MISSING" });
      }
      return;
    }

    // 3. Do NOT treat root "/" as authenticated before Angular finishes routing to /auth/login or /portal/...
    const hasAuth = hasLocalAuthToken();
    const isAuthPage = AUTHENTICATED_PATH_RE.test(pathname) || (pathname !== "/" && !/^\/auth(?:\/|$)/i.test(pathname) && hasAuth);
    if (!isAuthPage) {
      return;
    }

    submittedStepKey = "";
    clearRecentOidcCallbackFlag();
    const doneResp = await sendRuntimeMsg({
      type: "SSO_RELOGIN_REQUEST_STEP",
      step: "post_login_check",
      url: href,
      hasAuthToken: hasAuth,
    });
    if (doneResp?.action === "return_to_list" && doneResp.targetUrl) {
      showBanner("Verdok Auto-Relogin berhasil! Kembali ke daftar verifikasi...", "success");
      setTimeout(() => {
        window.location.href = doneResp.targetUrl;
      }, 650);
    } else if (doneResp?.action === "completed") {
      showBanner("Verdok Auto-Relogin SSO berhasil! Sesi aktif kembali.", "success");
      setTimeout(() => {
        const el = document.getElementById(BANNER_ID);
        if (el) el.remove();
      }, 4000);
    }
  }

  async function handleSsoHost() {
    const href = String(window.location.href || "");

    // Safety guard 1: Never bypass CAPTCHA
    if (detectCaptchaElement()) {
      const msg = "CAPTCHA terdeteksi di halaman SSO — silakan selesaikan manual.";
      const reportResp = await sendRuntimeMsg({ type: "SSO_RELOGIN_REPORT_ERROR", reason: msg });
      if (reportResp && !reportResp.ignored) {
        showBanner(`Verdok Auto-Relogin: ${msg}`, "error");
      }
      return;
    }

    // Safety guard 2: Immediately halt on any Keycloak error banner (wrong password / wrong OTP / locked)
    const kcErr = detectKeycloakErrorText();
    if (kcErr) {
      const reportResp = await sendRuntimeMsg({ type: "SSO_RELOGIN_REPORT_ERROR", reason: kcErr });
      if (reportResp && !reportResp.ignored) {
        showBanner(`Verdok Auto-Relogin dihentikan: ${kcErr}`, "error");
      }
      return;
    }

    // Step B: OTP form (check first)
    const otpUi = findOtpFormAndInput();
    if (otpUi) {
      const actionUrl = otpUi.form?.getAttribute?.("action") || href;
      const stepKey = `otp:${actionUrl}`;
      if (submittedStepKey === stepKey) return;

      const resp = await sendRuntimeMsg({
        type: "SSO_RELOGIN_REQUEST_STEP",
        step: "otp",
        stepKey: actionUrl,
        url: href,
      });
      if (!resp) return;
      if (resp.action === "blocked") {
        showBanner(`Verdok Auto-Relogin dijeda: ${resp.reason || "Cek Side Panel"}`, "error");
        return;
      }
      if (resp.action === "wait_other_tab") {
        showBanner("Verdok Auto-Relogin: tab lain sedang login SSO...", "info");
        return;
      }
      if (resp.action === "fill_otp" && resp.code) {
        submittedStepKey = stepKey;
        showBanner("Verdok Auto-Relogin: mengisi kode OTP & masuk...", "info");
        setNativeInputValue(otpUi.input, String(resp.code));
        setTimeout(() => {
          submitFormCleanly(otpUi.form, otpUi.submitBtn);
        }, 120);
      }
      return;
    }

    // Step A: Username + Password form
    const credUi = findCredentialsFormAndInputs();
    if (credUi) {
      const actionUrl = credUi.form?.getAttribute?.("action") || href;
      const stepKey = `credentials:${actionUrl}`;
      if (submittedStepKey === stepKey) return;

      const resp = await sendRuntimeMsg({
        type: "SSO_RELOGIN_REQUEST_STEP",
        step: "credentials",
        stepKey: actionUrl,
        url: href,
      });
      if (!resp) return;
      if (resp.action === "blocked") {
        showBanner(`Verdok Auto-Relogin dijeda: ${resp.reason || "Cek Side Panel"}`, "error");
        return;
      }
      if (resp.action === "wait_other_tab") {
        showBanner("Verdok Auto-Relogin: tab lain sedang login SSO...", "info");
        return;
      }
      if (resp.action === "fill_credentials" && resp.username && resp.password) {
        submittedStepKey = stepKey;
        showBanner("Verdok Auto-Relogin: mengisi akun SSO MyASN...", "info");
        setNativeInputValue(credUi.userInput, String(resp.username));
        setNativeInputValue(credUi.passInput, String(resp.password));
        setTimeout(() => {
          submitFormCleanly(credUi.form, credUi.submitBtn);
        }, 150);
      }
    }
  }

  async function evaluateCurrentPage() {
    if (inFlight) return;
    const host = getHost();
    if (host !== VERIF_HOST && host !== SSO_HOST) return;
    inFlight = true;
    try {
      if (host === VERIF_HOST) {
        await handleVerifHost();
      } else if (host === SSO_HOST) {
        await handleSsoHost();
      }
    } catch (err) {
      console.warn("Verdok SSO relogin step error:", err);
    } finally {
      inFlight = false;
    }
  }

  function onPossibleRouteChange() {
    const href = String(window.location.href || "");
    if (href !== lastObservedHref) {
      lastObservedHref = href;
      void evaluateCurrentPage();
    }
  }

  if (typeof chrome !== "undefined" && chrome.runtime?.onMessage?.addListener) {
    chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
      if (msg?.type === "SSO_RELOGIN_RESUME_PAGE") {
        submittedStepKey = "";
        clearRecentOidcCallbackFlag();
        void evaluateCurrentPage();
        sendResponse({ ok: true });
        return false;
      }
      return false;
    });
  }

  if (typeof window !== "undefined") {
    lastObservedHref = String(window.location.href || "");
    // On verifikasi-sscasn.bkn.go.id/auth/login, wait 1000ms so keycloak-js init + 3p-cookies check
    // and any OIDC callback token exchange settle before deciding to click SSO Login.
    const initialDelayMs = getHost() === VERIF_HOST ? 1000 : 350;
    setTimeout(() => {
      void evaluateCurrentPage();
    }, initialDelayMs);

    if (getHost() === VERIF_HOST) {
      setTimeout(() => {
        void evaluateCurrentPage();
      }, 2400);
    }

    window.addEventListener("popstate", onPossibleRouteChange);
    window.addEventListener("hashchange", onPossibleRouteChange);
    // Lightweight SPA route watcher for Angular router.navigate()
    setInterval(onPossibleRouteChange, 1000);
  }
})();
