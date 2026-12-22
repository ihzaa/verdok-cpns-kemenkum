import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rulesEngineCode = fs.readFileSync(path.join(__dirname, "rules_engine.js"), "utf8");
const sidepanelCode = fs.readFileSync(path.join(__dirname, "sidepanel.js"), "utf8");
const sidepanelHtml = fs.readFileSync(path.join(__dirname, "sidepanel.html"), "utf8");
const RULES = JSON.parse(fs.readFileSync(path.join(__dirname, "rules_2026.json"), "utf8"));

class StubEl {
  constructor(tag, attrs = {}) {
    this.tagName = tag.toUpperCase();
    this.attrs = {};
    this.children = [];
    this.textContent = attrs.textContent || "";
    this.innerText = attrs.innerText || "";
    this._innerHTML = "";
    this.style = {};
    this.value = attrs.value || "";
    this.checked = Boolean(attrs.checked);
    this.disabled = false;
    this.options = [];
    this.listeners = {};
    this.classList = {
      _set: new Set((attrs.className || "").split(/\s+/).filter(Boolean)),
      contains(c) { return this._set.has(c); },
      add(...cs) { for (const c of cs) this._set.add(c); },
      remove(...cs) { for (const c of cs) this._set.delete(c); },
      toggle(c, force) {
        const next = typeof force === "boolean" ? force : !this._set.has(c);
        if (next) this._set.add(c);
        else this._set.delete(c);
        return next;
      },
    };
  }
  get innerHTML() { return this._innerHTML; }
  set innerHTML(v) {
    this._innerHTML = String(v ?? "");
    if (this._innerHTML === "") this.children = [];
  }
  appendChild(ch) {
    this.children.push(ch);
    if (ch.tagName === "OPTION") this.options.push(ch);
    return ch;
  }
  addEventListener(evt, fn) {
    this.listeners[evt] = this.listeners[evt] || [];
    this.listeners[evt].push(fn);
  }
  async trigger(evt, payload = {}) {
    for (const fn of this.listeners[evt] || []) {
      await fn({ target: this, preventDefault() {}, ...payload });
    }
  }
}

function buildHarness(fetchHandler) {
  const elements = new Map();
  const getEl = (id) => {
    if (!elements.has(id)) {
      const el = new StubEl("div", { id });
      if (id === "updateBanner" || id === "btnApplyUpdate" || id === "btnReloadExtension" || id === "updateBannerCommits" || id === "updateBannerActions") {
        el.classList.add("hidden");
      }
      elements.set(id, el);
    }
    return elements.get(id);
  };
  let reloaded = false;
  const intervals = [];
  const storageData = {};

  const sandbox = {
    URL,
    Date,
    FormData: class {},
    File: class {},
    Uint8Array,
    ArrayBuffer,
    window: { RULES_2026: RULES },
    navigator: { clipboard: { writeText: async () => {} } },
    document: {
      getElementById: (id) => getEl(id),
      createElement: (tag) => new StubEl(tag),
      querySelectorAll: () => [],
      addEventListener: () => {},
    },
    AbortSignal: { timeout: () => undefined },
    chrome: {
      runtime: {
        getURL: (p) => p,
        reload: () => { reloaded = true; },
        sendMessage: async () => ({ ok: true }),
        onMessage: { addListener: () => {} },
      },
      tabs: { query: async () => [], sendMessage: async () => ({}), update: async () => ({}) },
      storage: {
        local: {
          get: async (keys) => {
            if (Array.isArray(keys)) {
              const out = {};
              for (const k of keys) if (k in storageData) out[k] = storageData[k];
              return out;
            }
            return { ...storageData };
          },
          set: async (obj) => {
            Object.assign(storageData, obj || {});
          },
        },
      },
    },
    fetch: fetchHandler,
    setTimeout: () => 1,
    clearTimeout: () => {},
    setInterval: (fn, ms) => {
      intervals.push({ fn, ms });
      return intervals.length;
    },
    clearInterval: () => {},
    console,
  };
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(rulesEngineCode, sandbox);
  vm.runInContext(sidepanelCode, sandbox);

  return { getEl, wasReloaded: () => reloaded, intervals, storageData };
}

test("sidepanel.html contains update button, status pill, and banner controls", () => {
  assert.match(sidepanelHtml, /id="btnCheckUpdate"/);
  assert.match(sidepanelHtml, /id="updateStatusBadge"/);
  assert.match(sidepanelHtml, /id="updateLastChecked"/);
  assert.match(sidepanelHtml, /id="updateBanner"/);
  assert.match(sidepanelHtml, /id="btnApplyUpdate"/);
  assert.match(sidepanelHtml, /id="btnReloadExtension"/);
  assert.match(sidepanelHtml, /id="btnCloseUpdateBanner"/);
});

test("update button shows available update, applies it, and enables reload", async () => {
  const calls = [];
  const h = buildHarness(async (url, opts) => {
    calls.push({ url, method: opts?.method || "GET" });
    if (url === "rules_2026.json") {
      return { ok: true, status: 200, json: async () => RULES };
    }
    if (url.endsWith("/health")) {
      return { ok: true, status: 200, json: async () => ({ status: "ok", warmed: true }) };
    }
    if (url.includes("/update/status")) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          ok: true,
          mode: "git",
          branch: "standard",
          update_available: true,
          message: "Tersedia 2 commit baru di branch 'standard'.",
          commits: ["aaa1111 feat: baru", "bbb2222 fix: bug"],
        }),
      };
    }
    if (url.endsWith("/update/apply")) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          ok: true,
          mode: "git",
          updated: true,
          extension_changed: true,
          server_changed: true,
          deps_synced: true,
          preserved_files: ["data/auto_start_url.json"],
          commits: ["aaa1111 feat: baru"],
          message: "Update berhasil (0000000 → aaa1111, 2 file diperbarui).",
        }),
      };
    }
    return { ok: false, status: 404, json: async () => ({}) };
  });

  // Wait for async init()
  await new Promise((r) => setTimeout(r, 20));

  const flush = () => new Promise((r) => setTimeout(r, 15));

  await h.getEl("btnCheckUpdate").trigger("click");
  await flush();
  assert.equal(h.getEl("updateBanner").classList.contains("hidden"), false);
  assert.equal(h.getEl("updateBanner").classList.contains("is-available"), true);
  assert.equal(h.getEl("btnApplyUpdate").classList.contains("hidden"), false);
  assert.equal(h.getEl("updateBannerCommits").children.length, 2);

  await h.getEl("btnApplyUpdate").trigger("click");
  await flush();
  assert.equal(h.getEl("updateBanner").classList.contains("is-ok"), true);
  assert.equal(h.getEl("btnReloadExtension").classList.contains("hidden"), false);
  assert.match(h.getEl("updateBannerBody").textContent, /data\/auto_start_url\.json/);
  assert.match(h.getEl("updateBannerBody").textContent, /uv sync/);

  await h.getEl("btnReloadExtension").trigger("click");
  assert.equal(h.wasReloaded(), true);

  await h.getEl("btnCloseUpdateBanner").trigger("click");
  assert.equal(h.getEl("updateBanner").classList.contains("hidden"), true);
  assert.ok(calls.some((c) => c.url.endsWith("/update/apply") && c.method === "POST"));
});

test("update button shows helpful message when OCR server is offline", async () => {
  const h = buildHarness(async (url) => {
    if (url === "rules_2026.json") {
      return { ok: true, status: 200, json: async () => RULES };
    }
    throw new Error("ECONNREFUSED");
  });

  await new Promise((r) => setTimeout(r, 20));
  await h.getEl("btnCheckUpdate").trigger("click");
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(h.getEl("updateBanner").classList.contains("is-error"), true);
  assert.match(h.getEl("updateBannerTitle").textContent, /Offline/i);
  assert.match(h.getEl("updateBannerBody").textContent, /update\.bat/);
  assert.match(h.getEl("updateBannerBody").textContent, /Update-Verdok-macOS\.command/);
});

test("update banner hides Apply button when repo is diverged or dirty and shows deferred deps hint", async () => {
  let statusPayload = {
    ok: true,
    mode: "git",
    branch: "standard",
    local_commit: "1111111",
    update_available: true,
    can_apply: false,
    diverged: true,
    dirty_files: [],
    message: "Riwayat Git lokal berbeda.",
    commits: [],
  };
  let applyPayload = {
    ok: true,
    mode: "git",
    updated: true,
    after_commit: "2222222",
    extension_changed: true,
    server_changed: true,
    deps_changed: true,
    deps_synced: false,
    deps_sync_deferred: true,
    preserved_files: [],
    commits: [],
    message: "Update berhasil (1111111 -> 2222222, 2 file diperbarui).",
  };

  const h = buildHarness(async (url) => {
    if (url === "rules_2026.json") {
      return { ok: true, status: 200, json: async () => RULES };
    }
    if (url.endsWith("/health")) {
      return { ok: true, status: 200, json: async () => ({ status: "ok", commit: "1111111", version_mode: "git" }) };
    }
    if (url.includes("/update/status")) {
      return { ok: true, status: 200, json: async () => statusPayload };
    }
    if (url.endsWith("/update/apply")) {
      return { ok: true, status: 200, json: async () => applyPayload };
    }
    return { ok: false, status: 404, json: async () => ({}) };
  });

  await new Promise((r) => setTimeout(r, 20));
  await h.getEl("btnCheckUpdate").trigger("click");
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(h.getEl("btnApplyUpdate").classList.contains("hidden"), true);
  assert.match(h.getEl("updateBannerTitle").textContent, /manual/i);

  // Now allow apply with deferred dep sync (Windows)
  statusPayload = {
    ok: true,
    mode: "git",
    branch: "standard",
    local_commit: "1111111",
    update_available: true,
    can_apply: true,
    diverged: false,
    dirty_files: [],
    message: "Tersedia 1 commit baru.",
    commits: ["2222222 feat: deps"],
  };
  await h.getEl("btnCheckUpdate").trigger("click");
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(h.getEl("btnCheckUpdate").classList.contains("has-update"), true);
  assert.equal(h.getEl("btnApplyUpdate").classList.contains("hidden"), false);

  await h.getEl("btnApplyUpdate").trigger("click");
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(h.getEl("btnCheckUpdate").classList.contains("has-update"), false);
  assert.match(h.getEl("updateBannerBody").textContent, /update\.bat/);
  assert.match(h.getEl("updateBannerBody").textContent, /F5/);
});

test("auto-check highlights update button silently when OCR comes online", async () => {
  const h = buildHarness(async (url) => {
    if (url === "rules_2026.json") {
      return { ok: true, status: 200, json: async () => RULES };
    }
    if (url.endsWith("/health")) {
      return { ok: true, status: 200, json: async () => ({ status: "ok", commit: "aaaaaaa", version_mode: "zip" }) };
    }
    if (url.includes("/update/status")) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          ok: true,
          mode: "zip",
          branch: "standard",
          local_commit: "aaaaaaa",
          update_available: true,
          can_apply: true,
          diverged: false,
          commits: ["bbbbbbb feat: terbaru"],
          message: "Update tersedia di branch 'standard' (aaaaaaa -> bbbbbbb).",
        }),
      };
    }
    return { ok: false, status: 404, json: async () => ({}) };
  });

  await new Promise((r) => setTimeout(r, 40));
  assert.equal(h.getEl("btnCheckUpdate").classList.contains("has-update"), true);
  assert.equal(h.getEl("updateStatusBadge").classList.contains("is-available"), true);
  assert.match(h.getEl("updateStatusBadge").textContent, /Update tersedia/i);
  assert.equal(h.getEl("updateBanner").classList.contains("hidden"), false);
  assert.equal(h.getEl("updateBanner").classList.contains("is-available"), true);
});

test("periodic 5-minute auto-check shows 'Up to date' then switches to 'Update tersedia' without nagging after dismiss", async () => {
  let payload = {
    ok: true,
    mode: "git",
    branch: "standard",
    local_commit: "aaaaaaa",
    remote_commit: "aaaaaaa",
    update_available: false,
    can_apply: false,
    diverged: false,
    behind_count: 0,
    commits: [],
    message: "Sudah versi terbaru (aaaaaaa).",
  };
  const h = buildHarness(async (url) => {
    if (url === "rules_2026.json") {
      return { ok: true, status: 200, json: async () => RULES };
    }
    if (url.endsWith("/health")) {
      return { ok: true, status: 200, json: async () => ({ status: "ok", commit: "aaaaaaa", version_mode: "git" }) };
    }
    if (url.includes("/update/status")) {
      return { ok: true, status: 200, json: async () => payload };
    }
    return { ok: false, status: 404, json: async () => ({}) };
  });

  const flush = () => new Promise((r) => setTimeout(r, 25));
  await flush();

  assert.equal(h.getEl("updateStatusBadge").classList.contains("is-ok"), true);
  assert.match(h.getEl("updateStatusBadge").textContent, /Up to date/i);
  assert.match(h.getEl("updateLastChecked").textContent, /^Cek \d{2}:\d{2}$/);
  assert.equal(h.getEl("updateBanner").classList.contains("hidden"), true);

  const poll = h.intervals.find((i) => i.ms === 5 * 60 * 1000);
  assert.ok(poll, "Expected a 5-minute auto-check interval");

  // Simulate slight timer drift (4m55s elapsed — within 15s grace window)
  h.storageData.lastAutoUpdateCheckAt = Date.now() - (5 * 60 * 1000 - 5000);
  payload = {
    ok: true,
    mode: "git",
    branch: "standard",
    local_commit: "aaaaaaa",
    remote_commit: "bbbbbbb",
    update_available: true,
    can_apply: true,
    diverged: false,
    behind_count: 2,
    commits: ["bbbbbbb feat: baru", "ccccccc fix: bug"],
    message: "Tersedia 2 commit baru di branch 'standard'.",
  };

  await poll.fn();
  await flush();
  assert.equal(h.getEl("updateStatusBadge").classList.contains("is-available"), true);
  assert.match(h.getEl("updateStatusBadge").textContent, /Update tersedia \(2\)/i);
  assert.equal(h.getEl("updateBanner").classList.contains("hidden"), false);

  await h.getEl("btnCloseUpdateBanner").trigger("click");
  assert.equal(h.getEl("updateBanner").classList.contains("hidden"), true);
  // Simulate slight timer drift (4m55s elapsed — within 15s grace window)
  h.storageData.lastAutoUpdateCheckAt = Date.now() - (5 * 60 * 1000 - 5000);
  await poll.fn();
  await flush();
  assert.equal(h.getEl("updateStatusBadge").classList.contains("is-available"), true);
  assert.equal(h.getEl("updateBanner").classList.contains("hidden"), true);
});
