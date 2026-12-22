import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const contentCode = fs.readFileSync(path.join(__dirname, "content.js"), "utf8");
const sidepanelHtml = fs.readFileSync(path.join(__dirname, "sidepanel.html"), "utf8");
const sidepanelCode = fs.readFileSync(path.join(__dirname, "sidepanel.js"), "utf8");

class StubElement {
  constructor(tagName, attrs = {}) {
    this.tagName = tagName.toUpperCase();
    this.nodeType = 1;
    this.attrs = {};
    for (const [k, v] of Object.entries(attrs)) {
      if (
        [
          "innerText",
          "textContent",
          "className",
          "onClick",
          "hidden",
          "disabled",
          "offsetWidth",
          "offsetHeight",
          "rect",
        ].includes(k)
      ) {
        continue;
      }
      this.attrs[k] = String(v);
    }
    this.children = [];
    this.parentElement = null;
    this.innerText = attrs.innerText || "";
    this.textContent = attrs.textContent || attrs.innerText || "";
    this.offsetParent = attrs.hidden ? null : {};
    this.disabled = Boolean(attrs.disabled);
    this.dataset = {};
    this.style = {};
    this.offsetWidth = attrs.offsetWidth ?? 600;
    this.offsetHeight = attrs.offsetHeight ?? 700;
    this.offsetTop = attrs.offsetTop ?? 0;
    this.scrollTop = 0;
    this.scrollHeight = 1400;
    this.clientHeight = 700;
    this._rect = attrs.rect || { left: 100, top: 120, width: 600, height: 800, right: 700, bottom: 920 };
    this.listeners = {};
    this.classList = {
      _set: new Set((attrs.className || "").split(/\s+/).filter(Boolean)),
      contains(c) {
        return this._set.has(c);
      },
      add(...cs) {
        cs.forEach((c) => c && this._set.add(c));
      },
      remove(...cs) {
        cs.forEach((c) => c && this._set.delete(c));
      },
    };
    this.scrolledIntoView = 0;
  }

  get id() {
    return this.attrs.id || "";
  }
  set id(v) {
    this.attrs.id = String(v);
  }
  get src() {
    return this.attrs.src || "";
  }
  set src(v) {
    this.setAttribute("src", v);
  }
  get className() {
    return Array.from(this.classList._set).join(" ");
  }
  set className(v) {
    this.classList._set = new Set(String(v || "").split(/\s+/).filter(Boolean));
  }

  getBoundingClientRect() {
    return { ...this._rect };
  }

  scrollIntoView() {
    this.scrolledIntoView += 1;
  }

  addEventListener(type, fn) {
    if (!this.listeners[type]) this.listeners[type] = [];
    this.listeners[type].push(fn);
  }

  removeEventListener(type, fn) {
    if (!this.listeners[type]) return;
    this.listeners[type] = this.listeners[type].filter((f) => f !== fn);
  }

  dispatchEvent(type, ev = {}) {
    const eventObj = {
      type,
      target: this,
      currentTarget: this,
      preventDefault() {
        this.defaultPrevented = true;
      },
      stopPropagation() {},
      ...ev,
    };
    for (const fn of [...(this.listeners[type] || [])]) {
      fn(eventObj);
    }
    if (this.parentElement && eventObj.bubbles !== false) {
      this.parentElement.dispatchEvent(type, { ...eventObj, currentTarget: this.parentElement });
    }
    return eventObj;
  }

  appendChild(child) {
    if (child.parentElement) child.parentElement.removeChild(child);
    child.parentElement = this;
    this.children.push(child);
    return child;
  }

  insertBefore(child, refNode) {
    if (!refNode) return this.appendChild(child);
    if (child.parentElement) child.parentElement.removeChild(child);
    const idx = this.children.indexOf(refNode);
    if (idx < 0) return this.appendChild(child);
    child.parentElement = this;
    this.children.splice(idx, 0, child);
    return child;
  }

  removeChild(child) {
    const idx = this.children.indexOf(child);
    if (idx >= 0) {
      this.children.splice(idx, 1);
      child.parentElement = null;
    }
  }

  remove() {
    if (this.parentElement) this.parentElement.removeChild(this);
  }

  getAttribute(name) {
    return Object.prototype.hasOwnProperty.call(this.attrs, name) ? this.attrs[name] : null;
  }

  setAttribute(name, val) {
    const s = String(val);
    this.attrs[name] = s;
    if (name.startsWith("data-")) {
      const key = name.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
      this.dataset[key] = s;
    }
  }

  click() {
    return this.dispatchEvent("click", { bubbles: false });
  }

  contains(other) {
    let cur = other;
    while (cur) {
      if (cur === this) return true;
      cur = cur.parentElement;
    }
    return false;
  }

  closest(sel) {
    let cur = this;
    while (cur) {
      if (matchesSimpleSelector(cur, sel)) return cur;
      cur = cur.parentElement;
    }
    return null;
  }

  querySelectorAll(selectorList) {
    const selectors = selectorList
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    const out = [];
    const walk = (node) => {
      for (const ch of node.children) {
        if (selectors.some((sel) => matchesSimpleSelector(ch, sel))) out.push(ch);
        walk(ch);
      }
    };
    walk(this);
    return out;
  }

  querySelector(selectorList) {
    return this.querySelectorAll(selectorList)[0] || null;
  }
}

function matchesSimpleSelector(el, sel) {
  if (!el || el.nodeType !== 1) return false;
  if (sel.startsWith("#")) return el.id === sel.slice(1);
  if (sel.startsWith(".")) return el.classList.contains(sel.slice(1));
  if (sel.startsWith("[")) {
    const m = sel.match(/^\[([^=\]]+)(?:="([^"]*)")?\]$/);
    if (!m) return false;
    const val = el.getAttribute(m[1]);
    if (m[2] !== undefined) return val === m[2];
    return val !== null;
  }
  const attrMatch = sel.match(/^([a-z0-9_-]+)\[([^=\]]+)(?:="([^"]*)")?\]$/i);
  if (attrMatch) {
    if (el.tagName !== attrMatch[1].toUpperCase()) return false;
    const val = el.getAttribute(attrMatch[2]);
    return attrMatch[3] !== undefined ? val === attrMatch[3] : val !== null;
  }
  return el.tagName === sel.toUpperCase();
}

function createHarness(
  body,
  { blobMap = {}, renderHandler = null, storage = { autoPdfMagnifier: false } } = {}
) {
  const head = new StubElement("head");
  let messageListener = null;
  const storageChangeListeners = [];
  const observers = [];
  const winListeners = {};
  const docListeners = {};
  let blobSeq = 0;
  const renderCalls = [];

  class FakeMutationObserver {
    constructor(cb) {
      this.cb = cb;
      observers.push(this);
    }
    observe() {}
    disconnect() {}
  }

  class FakeFileReader {
    readAsDataURL(blob) {
      this.result = `data:${blob.type || "application/pdf"};base64,${Buffer.from(blob.bytes || "").toString("base64")}`;
      setTimeout(() => {
        if (typeof this.onloadend === "function") this.onloadend();
      }, 0);
    }
  }

  class FakeBlob {
    constructor(parts, opts = {}) {
      this.bytes = Buffer.concat(
        parts.map((p) => (Buffer.isBuffer(p) ? p : p instanceof Uint8Array ? Buffer.from(p) : Buffer.from(String(p))))
      );
      this.type = opts.type || "";
      this.size = this.bytes.length;
    }
  }

  const fakeUrl = {
    createObjectURL(blob) {
      blobSeq += 1;
      const u = `blob:https://verifikasi-sscasn.bkn.go.id/annot-${blobSeq}`;
      blobMap[u] = { type: blob.type || "application/pdf", bytes: blob.bytes };
      return u;
    },
    revokeObjectURL() {},
  };

  const fakeDoc = {
    head,
    body,
    documentElement: { scrollHeight: 1000 },
    createElement: (tag) => new StubElement(tag),
    getElementById: (id) => head.querySelector(`#${id}`) || body.querySelector(`#${id}`),
    querySelector: (sel) => body.querySelector(sel),
    querySelectorAll: (sel) => body.querySelectorAll(sel),
    contains: (el) => body.contains(el) || head.contains(el),
    addEventListener: (type, fn) => {
      if (!docListeners[type]) docListeners[type] = [];
      docListeners[type].push(fn);
    },
    removeEventListener: (type, fn) => {
      if (!docListeners[type]) return;
      docListeners[type] = docListeners[type].filter((f) => f !== fn);
    },
  };

  const fakeWin = {
    location: { href: "https://verifikasi-sscasn.bkn.go.id/portal/verification/verifikator/detail/abc" },
    innerWidth: 1280,
    innerHeight: 800,
    scrollTo() {},
    addEventListener: (type, fn) => {
      if (!winListeners[type]) winListeners[type] = [];
      winListeners[type].push(fn);
    },
    removeEventListener: (type, fn) => {
      if (!winListeners[type]) return;
      winListeners[type] = winListeners[type].filter((f) => f !== fn);
    },
    HTMLTextAreaElement: { prototype: {} },
    getComputedStyle: () => ({ display: "block", visibility: "visible", opacity: "1", cursor: "default" }),
  };

  const sandbox = {
    window: fakeWin,
    document: fakeDoc,
    console,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    atob,
    btoa,
    Uint8Array,
    Blob: FakeBlob,
    URL: fakeUrl,
    FileReader: FakeFileReader,
    MutationObserver: FakeMutationObserver,
    Event: class {
      constructor(type) {
        this.type = type;
      }
    },
    fetch: async (url) => {
      const clean = String(url).split("#")[0];
      const entry = blobMap[clean];
      if (!entry) return { ok: false, status: 404 };
      return {
        ok: true,
        status: 200,
        headers: { get: () => entry.type || "application/pdf" },
        async blob() {
          return {
            type: entry.type || "application/pdf",
            bytes: entry.bytes,
            size: entry.bytes.length,
          };
        },
      };
    },
    chrome: {
      storage: {
        local: { get: (_k, cb) => cb?.({ ...storage }), set: () => {}, remove: () => {} },
        onChanged: {
          addListener(fn) {
            storageChangeListeners.push(fn);
          },
        },
      },
      runtime: {
        lastError: null,
        onMessage: {
          addListener(fn) {
            messageListener = fn;
          },
        },
        sendMessage(msg, cb) {
          if (msg?.type === "RENDER_PDF_PAGES") {
            renderCalls.push(msg);
            Promise.resolve()
              .then(() =>
                renderHandler
                  ? renderHandler(msg)
                  : {
                      ok: true,
                      page_count: 2,
                      rendered_count: 2,
                      truncated: false,
                      dpi: 220,
                      pages: [
                        { page: 1, width: 1200, height: 1600, mime: "image/jpeg", base64: "UEFHRTE=" },
                        { page: 2, width: 1200, height: 1600, mime: "image/jpeg", base64: "UEFHRTI=" },
                      ],
                    }
              )
              .then((res) => cb?.(res));
            return;
          }
          cb?.({ ok: true });
        },
      },
    },
  };

  vm.runInNewContext(contentCode, sandbox, { filename: "content.js" });

  function emitMutation(rec) {
    for (const obs of observers) obs.cb([rec]);
  }

  function emitKeydown(key, extra = {}) {
    const ev = {
      key,
      target: body,
      preventDefault() {
        this.defaultPrevented = true;
      },
      ...extra,
    };
    for (const fn of [...(docListeners.keydown || []), ...(winListeners.keydown || [])]) {
      fn(ev);
    }
    return ev;
  }

  function dispatch(msg) {
    return new Promise((resolve) => {
      messageListener(msg, {}, resolve);
    });
  }

  function emitStorageChange(changes, area = "local") {
    for (const fn of storageChangeListeners) fn(changes, area);
  }

  return { emitMutation, emitKeydown, emitStorageChange, dispatch, renderCalls, fakeDoc, fakeWin };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test("Unhighlighted PDF viewer on /detail gets quick magnifier button, opens Windows-style lens on hover, zooms, caches, and closes on Esc", async () => {
  const body = new StubElement("body");
  const card = new StubElement("div");
  card.appendChild(new StubElement("input", { type: "checkbox" }));
  card.appendChild(new StubElement("button", { innerText: "Ijazah Asli" }));
  const wrap = new StubElement("div");
  const origUrl = "blob:https://verifikasi-sscasn.bkn.go.id/ijazah-1";
  const iframe = new StubElement("iframe", { src: origUrl });
  wrap.appendChild(iframe);
  card.appendChild(wrap);
  body.appendChild(card);

  const { emitMutation, emitKeydown, renderCalls, fakeDoc } = createHarness(body, {
    blobMap: {
      [origUrl]: { type: "application/pdf", bytes: "%PDF-1.4 IJAZAH" },
    },
  });

  emitMutation({ type: "childList", addedNodes: [wrap] });
  await sleep(170);

  const bar = wrap.querySelector(".verdok-hl-bar");
  assert.ok(bar, "must auto-mount compact toolbar bar above unhighlighted PDF viewer");
  const toggleBtn = bar.querySelector('[data-verdok-mag-toggle="1"]');
  assert.ok(toggleBtn, "toolbar bar must include quick magnifier toggle button");

  // Click magnifier button -> renders HD pages inline and hides iframe without removing it from DOM
  toggleBtn.click();
  await sleep(60);

  assert.equal(renderCalls.length, 1, "must call RENDER_PDF_PAGES once");
  assert.equal(iframe.classList.contains("verdok-mag-iframe-hidden"), true, "must hide iframe via class");
  assert.ok(iframe.offsetParent !== null, "iframe must keep non-null offsetParent while magnifier is open");
  assert.equal(toggleBtn.classList.contains("is-active"), true);

  const stage = wrap.querySelector(".verdok-mag-stage");
  assert.ok(stage, "must mount inline magnifier stage");
  const imgs = stage.querySelectorAll("img");
  assert.equal(imgs.length, 2, "must render both pages inside inline stage");
  assert.ok(imgs[0].src.startsWith("data:image/jpeg;base64,"));

  // Hovering over page 1 image positions floating Windows-style lens around cursor
  imgs[0].dispatchEvent("mousemove", { clientX: 400, clientY: 520 });
  const lens = fakeDoc.getElementById("verdok-mag-lens");
  assert.ok(lens, "must mount floating #verdok-mag-lens");
  assert.equal(lens.style.display, "block");
  assert.equal(lens.style.backgroundImage, `url("${imgs[0].src}")`);
  // Default zoom 2.5x on 600x800 rect -> 1500.0px 2000.0px
  assert.equal(lens.style.backgroundSize, "1500.0px 2000.0px");

  // Click 4x zoom pill -> updates zoom and lens immediately
  const zoom4Btn = bar.querySelector('[data-verdok-mag-zoom="4"]');
  assert.ok(zoom4Btn, "must have 4x quick zoom button");
  zoom4Btn.click();
  assert.equal(zoom4Btn.classList.contains("is-active"), true);
  assert.equal(lens.style.backgroundSize, "2400.0px 3200.0px");

  // Keyboard '-' zooms down by 0.5x -> 3.5x (600*3.5 = 2100.0px)
  emitKeydown("-");
  assert.equal(lens.style.backgroundSize, "2100.0px 2800.0px");

  // Mouse leaving stage hides lens immediately
  stage.dispatchEvent("mouseleave", { bubbles: false });
  assert.equal(lens.style.display, "none");

  // Pressing Escape closes magnifier and restores iframe immediately
  emitKeydown("Escape");
  assert.equal(iframe.classList.contains("verdok-mag-iframe-hidden"), false);
  assert.equal(wrap.querySelector(".verdok-mag-stage"), null);
  assert.equal(toggleBtn.classList.contains("is-active"), false);

  // Re-opening magnifier for same URL hits RAM cache (no second RENDER_PDF_PAGES call)
  toggleBtn.click();
  await sleep(40);
  assert.equal(renderCalls.length, 1, "re-opening magnifier on same URL must use in-memory cache");
  assert.ok(wrap.querySelector(".verdok-mag-stage"), "stage must reopen from cache");
});

test("Magnifier stays synchronized with Arsir: ON / Asli toggle, Hal 2 quick-jump, and getViewerBaseUrl()", async () => {
  const body = new StubElement("body");
  const card = new StubElement("div");
  card.appendChild(new StubElement("input", { type: "checkbox" }));
  card.appendChild(new StubElement("button", { innerText: "Surat Lamaran sesuai format SSCASN" }));
  const wrap = new StubElement("div");
  const origUrl = "blob:https://verifikasi-sscasn.bkn.go.id/sl-orig";
  const iframe = new StubElement("iframe", { src: origUrl });
  wrap.appendChild(iframe);
  card.appendChild(wrap);
  body.appendChild(card);

  const { dispatch, renderCalls } = createHarness(body, {
    blobMap: {
      [origUrl]: { type: "application/pdf", bytes: "%PDF-1.4 ORIG_SL" },
    },
    renderHandler: (msg) => {
      const decoded = Buffer.from(msg.base64, "base64").toString();
      const tag = decoded.includes("ANNOT_SL") ? "QU5OT1Q=" : "T1JJRw==";
      return {
        ok: true,
        page_count: 2,
        rendered_count: 2,
        truncated: false,
        dpi: 220,
        pages: [
          { page: 1, width: 1000, height: 1400, mime: "image/jpeg", base64: tag },
          { page: 2, width: 1000, height: 1400, mime: "image/jpeg", base64: tag },
        ],
      };
    },
  });

  const annotB64 = Buffer.from("%PDF-1.4 ANNOT_SL").toString("base64");
  const hlResp = await dispatch({
    type: "APPLY_PDF_HIGHLIGHTS",
    buttonText: "Surat Lamaran sesuai format SSCASN",
    sourceUrl: origUrl,
    docType: "surat_lamaran",
    annotatedBase64: annotB64,
    targetPage: 1,
    alertPages: [1],
    highlightCount: 6,
    alertCount: 1,
  });
  assert.equal(hlResp?.ok, true);
  await sleep(60);

  const bar = wrap.querySelector(".verdok-hl-bar");
  const toggleBtn = bar.querySelector('[data-verdok-mag-toggle="1"]');
  assert.ok(toggleBtn, "highlighted bar must include magnifier toggle button");

  // Open magnifier while Arsir: ON -> renders annotated PDF
  toggleBtn.click();
  await sleep(60);
  assert.equal(renderCalls.length, 1);
  let imgs = wrap.querySelector(".verdok-mag-stage").querySelectorAll("img");
  assert.ok(imgs[0].src.includes("QU5OT1Q="), "must display annotated PDF render while Arsir: ON");

  // Switch to Asli while magnifier is open -> automatically switches to original PDF render
  const asliBtn = bar.querySelector('[data-verdok-hl-action="original"]');
  asliBtn.click();
  await sleep(60);
  assert.equal(renderCalls.length, 2, "switching to Asli must render original PDF");
  imgs = wrap.querySelector(".verdok-mag-stage").querySelectorAll("img");
  assert.ok(imgs[0].src.includes("T1JJRw=="), "must display original PDF render after clicking Asli");

  // Quick-jump Hal 2 while magnifier is active scrolls ONLY inside stage (never calls scrollIntoView on outer page)
  const hal2Btn = bar.querySelector('[data-verdok-hl-page="2"]');
  assert.ok(hal2Btn);
  hal2Btn.click();
  await sleep(20);
  const stageEl = wrap.querySelector(".verdok-mag-stage");
  const pageWraps = stageEl.querySelectorAll(".verdok-mag-page");
  assert.equal(pageWraps[0].scrolledIntoView, 0, "must NEVER call scrollIntoView (would yank outer SSCASN page)");
  assert.equal(pageWraps[1].scrolledIntoView, 0, "must NEVER call scrollIntoView (would yank outer SSCASN page)");
  assert.ok(stageEl.scrollTop > 0, "Hal 2 jump must scroll stageEl.scrollTop directly");

  // CLEAR_DOC_HIGHLIGHTS tears down magnifier and restores iframe
  await dispatch({ type: "CLEAR_DOC_HIGHLIGHTS" });
  assert.equal(iframe.classList.contains("verdok-mag-iframe-hidden"), false);
  assert.equal(wrap.querySelector(".verdok-mag-stage"), null);
});

test("Server offline fails gracefully without hiding or breaking the original PDF viewer", async () => {
  const body = new StubElement("body");
  const card = new StubElement("div");
  card.appendChild(new StubElement("input", { type: "checkbox" }));
  const wrap = new StubElement("div");
  const origUrl = "blob:https://verifikasi-sscasn.bkn.go.id/offline-pdf";
  const iframe = new StubElement("iframe", { src: origUrl });
  wrap.appendChild(iframe);
  card.appendChild(wrap);
  body.appendChild(card);

  const { emitMutation } = createHarness(body, {
    blobMap: {
      [origUrl]: { type: "application/pdf", bytes: "%PDF-1.4 TEST" },
    },
    renderHandler: () => ({ ok: false, error: "Failed to fetch" }),
  });

  emitMutation({ type: "childList", addedNodes: [wrap] });
  await sleep(170);

  const bar = wrap.querySelector(".verdok-hl-bar");
  const toggleBtn = bar.querySelector('[data-verdok-mag-toggle="1"]');
  toggleBtn.click();
  await sleep(60);

  assert.equal(iframe.classList.contains("verdok-mag-iframe-hidden"), false, "iframe must remain visible on error");
  assert.equal(wrap.querySelector(".verdok-mag-stage"), null, "stage must not remain mounted on error");
  const statusEl = bar.querySelector('[data-verdok-mag-status="1"]');
  assert.ok(statusEl && statusEl.textContent.length > 0, "bar must show concise offline/error status");
});

test("Stale #verdok-copilot-styles in <head> is updated on reload and zoom buttons stay hidden while magnifier is OFF", async () => {
  const body = new StubElement("body");
  const card = new StubElement("div");
  card.appendChild(new StubElement("input", { type: "checkbox" }));
  const wrap = new StubElement("div");
  const origUrl = "blob:https://verifikasi-sscasn.bkn.go.id/reload-pdf";
  const iframe = new StubElement("iframe", { src: origUrl });
  wrap.appendChild(iframe);
  card.appendChild(wrap);
  body.appendChild(card);

  const { emitMutation, fakeDoc } = createHarness(body, {
    blobMap: {
      [origUrl]: { type: "application/pdf", bytes: "%PDF-1.4 TEST" },
    },
  });

  // Simulate an already-open SSCASN tab that still has an old #verdok-copilot-styles tag from before reload
  const staleStyle = new StubElement("style", { id: "verdok-copilot-styles" });
  staleStyle.textContent = ".verdok-hl-bar { display: flex; }";
  fakeDoc.head.appendChild(staleStyle);

  emitMutation({ type: "childList", addedNodes: [wrap] });
  await sleep(170);

  assert.match(staleStyle.textContent, /verdok-mag-zoom-group/, "stale style tag must be refreshed with magnifier CSS");
  assert.match(staleStyle.textContent, /#verdok-mag-lens/, "stale style tag must include floating lens CSS");

  const bar = wrap.querySelector(".verdok-hl-bar");
  const zoomGroup = bar.querySelector(".verdok-mag-zoom-group");
  assert.ok(zoomGroup, "zoom group must exist");
  assert.equal(zoomGroup.style.display, "none", "zoom buttons must be explicitly hidden via inline display:none while OFF");

  const toggleBtn = bar.querySelector('[data-verdok-mag-toggle="1"]');
  toggleBtn.click();
  await sleep(60);
  assert.equal(zoomGroup.style.display, "inline-flex", "zoom buttons must become visible while magnifier is ON");
});

test("Opening magnifier locks stage and bar width to the original iframe width so flex layout never wraps down", async () => {
  const body = new StubElement("body");
  const card = new StubElement("div");
  card.appendChild(new StubElement("input", { type: "checkbox" }));
  const wrap = new StubElement("div");
  const origUrl = "blob:https://verifikasi-sscasn.bkn.go.id/narrow-pdf";
  const iframe = new StubElement("iframe", {
    src: origUrl,
    offsetWidth: 450,
    offsetHeight: 720,
    rect: { left: 420, top: 100, width: 450, height: 720, right: 870, bottom: 820 },
  });
  wrap.appendChild(iframe);
  card.appendChild(wrap);
  body.appendChild(card);

  const { emitMutation } = createHarness(body, {
    blobMap: {
      [origUrl]: { type: "application/pdf", bytes: "%PDF-1.4 NARROW" },
    },
  });

  emitMutation({ type: "childList", addedNodes: [wrap] });
  await sleep(170);

  const bar = wrap.querySelector(".verdok-hl-bar");
  const toggleBtn = bar.querySelector('[data-verdok-mag-toggle="1"]');
  toggleBtn.click();
  await sleep(60);

  const stage = wrap.querySelector(".verdok-mag-stage");
  assert.ok(stage, "stage must be mounted");
  assert.equal(stage.style.width, "450px", "stage width must lock to original iframe width");
  assert.equal(stage.style.height, "720px", "stage height must lock to original iframe height");
  assert.equal(bar.style.maxWidth, "412px", "bar maxWidth must stay within original iframe width minus 38px [X] margin");

  // Closing magnifier restores bar maxWidth cleanly
  toggleBtn.click();
  assert.equal(bar.style.maxWidth, "", "closing magnifier must clear inline bar maxWidth");
});

test("Opening magnifier on Fit-preset Transkrip never scrolls outer page and preserves Fit page scale", async () => {
  const body = new StubElement("body");
  const card = new StubElement("div");
  card.appendChild(new StubElement("input", { type: "checkbox" }));
  card.appendChild(new StubElement("button", { innerText: "Transkrip atau Daftar Nilai Asli" }));
  const wrap = new StubElement("div");
  const origUrl = "blob:https://verifikasi-sscasn.bkn.go.id/transkrip-fit";
  const iframe = new StubElement("iframe", {
    src: origUrl,
    offsetWidth: 480,
    offsetHeight: 720,
    rect: { left: 400, top: 100, width: 480, height: 720, right: 880, bottom: 820 },
  });
  wrap.appendChild(iframe);
  card.appendChild(wrap);
  body.appendChild(card);

  const { dispatch } = createHarness(body, {
    blobMap: {
      [origUrl]: { type: "application/pdf", bytes: "%PDF-1.4 TRANSKRIP" },
    },
    renderHandler: () => ({
      ok: true,
      page_count: 2,
      rendered_count: 2,
      truncated: false,
      dpi: 220,
      pages: [
        // Narrow portrait page (aspect 0.5625, e.g. F4/long transcript)
        { page: 1, width: 900, height: 1600, mime: "image/jpeg", base64: "UEFHRTE=" },
        { page: 2, width: 900, height: 1600, mime: "image/jpeg", base64: "UEFHRTI=" },
      ],
    }),
  });

  const hlResp = await dispatch({
    type: "APPLY_PDF_HIGHLIGHTS",
    buttonText: "Transkrip atau Daftar Nilai Asli",
    sourceUrl: origUrl,
    docType: "transkrip",
    annotatedBase64: Buffer.from("%PDF-1.4 ANNOT_TR").toString("base64"),
    targetPage: 1,
    alertPages: [],
    highlightCount: 14,
    alertCount: 0,
  });
  assert.equal(hlResp?.ok, true);
  await sleep(60);

  const bar = wrap.querySelector(".verdok-hl-bar");
  const toggleBtn = bar.querySelector('[data-verdok-mag-toggle="1"]');
  toggleBtn.click();
  await sleep(60);

  const stage = wrap.querySelector(".verdok-mag-stage");
  const pageWraps = stage.querySelectorAll(".verdok-mag-page");
  assert.equal(pageWraps[0].scrolledIntoView, 0, "opening magnifier must NEVER call scrollIntoView on page element");
  assert.equal(stage.scrollTop, 0, "Page 1 must start cleanly at top of stage");
  // Available height ~ (720 - 68) = 652px; aspect 900/1600 = 0.5625 -> fit width ~ 367px (< 444px)
  const fitPx = parseInt(pageWraps[0].style.width, 10);
  assert.ok(fitPx > 300 && fitPx < 420, `Fit page width should match Fit framing (~367px), got ${pageWraps[0].style.width}`);
});

test("openPdfMagnifier measures and locks width synchronously BEFORE await so loading state never causes flex wrap", async () => {
  const body = new StubElement("body");
  const card = new StubElement("div");
  card.appendChild(new StubElement("input", { type: "checkbox" }));
  const wrap = new StubElement("div");
  const origUrl = "blob:https://verifikasi-sscasn.bkn.go.id/sync-width-pdf";
  const iframe = new StubElement("iframe", {
    src: origUrl,
    offsetWidth: 400,
    offsetHeight: 700,
    rect: { left: 400, top: 100, width: 400, height: 700, right: 800, bottom: 800 },
  });
  wrap.appendChild(iframe);
  card.appendChild(wrap);
  body.appendChild(card);

  let barWidthDuringFetch = "";
  let statusDuringFetch = "";
  const { emitMutation } = createHarness(body, {
    blobMap: {
      [origUrl]: { type: "application/pdf", bytes: "%PDF-1.4 SYNC" },
    },
    renderHandler: () => {
      const bar = wrap.querySelector(".verdok-hl-bar");
      barWidthDuringFetch = bar?.style?.maxWidth || "";
      statusDuringFetch = bar?.querySelector('[data-verdok-mag-status="1"]')?.textContent || "";
      // Simulate layout widening if something had pushed the flex item during await
      iframe._rect.width = 700;
      iframe.offsetWidth = 700;
      return {
        ok: true,
        page_count: 1,
        rendered_count: 1,
        truncated: false,
        dpi: 220,
        pages: [{ page: 1, width: 1000, height: 1400, mime: "image/jpeg", base64: "UEFHRTE=" }],
      };
    },
  });

  emitMutation({ type: "childList", addedNodes: [wrap] });
  await sleep(170);

  const bar = wrap.querySelector(".verdok-hl-bar");
  const toggleBtn = bar.querySelector('[data-verdok-mag-toggle="1"]');
  toggleBtn.click();
  await sleep(60);

  assert.equal(barWidthDuringFetch, "362px", "bar maxWidth must be locked BEFORE async render starts");
  assert.equal(statusDuringFetch, "", "loading must NOT inject extra status text next to toggle button");
  const stage = wrap.querySelector(".verdok-mag-stage");
  assert.equal(stage.style.width, "400px", "stage width must use pre-await synchronous measurement (400px, not 700px)");
  assert.equal(bar.style.width, "362px", "bar width must lock to 362px so zoom pills wrap inside without pushing box");

  // Closing magnifier clears both width and maxWidth on bar
  toggleBtn.click();
  assert.equal(bar.style.width, "");
  assert.equal(bar.style.maxWidth, "");
});

test("Hovering bar or Zoom button prefetches and deduplicates with click, and Arsir: ON skips redundant blob fetch", async () => {
  const body = new StubElement("body");
  const card = new StubElement("div");
  card.appendChild(new StubElement("input", { type: "checkbox" }));
  card.appendChild(new StubElement("button", { innerText: "Transkrip atau Daftar Nilai Asli" }));
  const wrap = new StubElement("div");
  const origUrl = "blob:https://verifikasi-sscasn.bkn.go.id/prefetch-doc";
  const iframe = new StubElement("iframe", { src: origUrl });
  wrap.appendChild(iframe);
  card.appendChild(wrap);
  body.appendChild(card);

  const fetchedUrls = [];
  const blobMap = {
    [origUrl]: { type: "application/pdf", bytes: "%PDF-1.4 ORIG_PREFETCH" },
  };
  let resolveRender = null;
  const { dispatch, renderCalls } = createHarness(body, {
    blobMap: new Proxy(blobMap, {
      get(target, prop) {
        if (typeof prop === "string" && prop.startsWith("blob:")) fetchedUrls.push(prop);
        return target[prop];
      },
    }),
    renderHandler: (msg) =>
      new Promise((resolve) => {
        resolveRender = () =>
          resolve({
            ok: true,
            page_count: 1,
            rendered_count: 1,
            truncated: false,
            dpi: msg.dpi || 180,
            pages: [{ page: 1, width: 1000, height: 1400, mime: "image/jpeg", base64: "UFJFRkVUQ0g=" }],
          });
      }),
  });

  const annotB64 = Buffer.from("%PDF-1.4 ANNOT_DIRECT").toString("base64");
  const hlResp = await dispatch({
    type: "APPLY_PDF_HIGHLIGHTS",
    buttonText: "Transkrip atau Daftar Nilai Asli",
    sourceUrl: origUrl,
    docType: "transkrip",
    annotatedBase64: annotB64,
    targetPage: 1,
    alertPages: [],
    highlightCount: 3,
    alertCount: 0,
  });
  assert.equal(hlResp?.ok, true);
  await sleep(50);

  const bar = wrap.querySelector(".verdok-hl-bar");
  const toggleBtn = bar.querySelector('[data-verdok-mag-toggle="1"]');

  // Hovering bar then toggle button then clicking while still in-flight must only trigger 1 RENDER_PDF_PAGES call
  bar.dispatchEvent("mouseenter", { bubbles: false });
  toggleBtn.dispatchEvent("mouseenter", { bubbles: false });
  await sleep(10);
  assert.equal(renderCalls.length, 1, "hover prefetch must start single render call");
  assert.equal(renderCalls[0].dpi, 180, "optimized magnifier must use fast 180 DPI");
  assert.equal(renderCalls[0].base64, annotB64, "Arsir: ON must reuse annotatedBase64 directly");
  assert.equal(fetchedUrls.length, 0, "Arsir: ON must skip redundant fetch(blobUrl) round-trip");

  // Click while prefetch is still in-flight -> joins same promise, zero duplicate server calls
  toggleBtn.click();
  await sleep(10);
  assert.equal(renderCalls.length, 1, "clicking during in-flight prefetch must deduplicate request");

  // Complete in-flight render -> stage mounts immediately
  resolveRender();
  await sleep(40);
  assert.ok(wrap.querySelector(".verdok-mag-stage"), "stage must mount after joining in-flight prefetch");
  assert.equal(toggleBtn.classList.contains("is-active"), true);
});

test("APPLY_PDF_HIGHLIGHTS arriving while magnifier is still loading cleanly restarts on the annotated PDF", async () => {
  const body = new StubElement("body");
  const card = new StubElement("div");
  card.appendChild(new StubElement("input", { type: "checkbox" }));
  card.appendChild(new StubElement("button", { innerText: "Surat Lamaran sesuai format SSCASN" }));
  const wrap = new StubElement("div");
  const origUrl = "blob:https://verifikasi-sscasn.bkn.go.id/race-loading";
  const iframe = new StubElement("iframe", { src: origUrl });
  wrap.appendChild(iframe);
  card.appendChild(wrap);
  body.appendChild(card);

  const pendingResolvers = [];
  const { emitMutation, dispatch, renderCalls } = createHarness(body, {
    blobMap: {
      [origUrl]: { type: "application/pdf", bytes: "%PDF-1.4 RACE_ORIG" },
    },
    renderHandler: (msg) =>
      new Promise((resolve) => {
        const isAnnot = Buffer.from(msg.base64, "base64").toString().includes("RACE_ANNOT");
        pendingResolvers.push(() =>
          resolve({
            ok: true,
            page_count: 1,
            rendered_count: 1,
            truncated: false,
            dpi: 180,
            pages: [{ page: 1, width: 1000, height: 1400, mime: "image/jpeg", base64: isAnnot ? "QU5OT1Q=" : "T1JJRw==" }],
          })
        );
      }),
  });

  emitMutation({ type: "childList", addedNodes: [wrap] });
  await sleep(170);

  // User clicks Zoom BEFORE highlight finishes (state.loading = true, state.active = false)
  wrap.querySelector('[data-verdok-mag-toggle="1"]').click();
  await sleep(20);
  assert.equal(renderCalls.length, 1);

  // Highlight arrives while original render is still loading -> must restart against annotated PDF
  const hlResp = await dispatch({
    type: "APPLY_PDF_HIGHLIGHTS",
    buttonText: "Surat Lamaran sesuai format SSCASN",
    sourceUrl: origUrl,
    docType: "surat_lamaran",
    annotatedBase64: Buffer.from("%PDF-1.4 RACE_ANNOT").toString("base64"),
    targetPage: 1,
    alertPages: [],
    highlightCount: 2,
    alertCount: 0,
  });
  assert.equal(hlResp?.ok, true);
  await sleep(30);
  assert.equal(renderCalls.length, 2, "must start new render against annotated PDF");

  // Resolve stale original first, then annotated -> stage must show annotated render cleanly
  pendingResolvers[0]();
  await sleep(20);
  assert.equal(wrap.querySelector(".verdok-mag-stage"), null, "stale original render must be ignored");
  pendingResolvers[1]();
  await sleep(30);
  const imgs = wrap.querySelector(".verdok-mag-stage")?.querySelectorAll("img") || [];
  assert.equal(imgs.length, 1);
  assert.ok(imgs[0].src.includes("QU5OT1Q="), "restarted magnifier must display annotated PDF");
});

test("Surat Lamaran magnifier floors fractional/zoomed widths (never rounds up) so tight flex rows never wrap down", async () => {
  const body = new StubElement("body");
  const card = new StubElement("div");
  card.appendChild(new StubElement("input", { type: "checkbox" }));
  card.appendChild(new StubElement("button", { innerText: "Surat Lamaran sesuai format SSCASN" }));
  const wrap = new StubElement("div");
  wrap.clientWidth = 464;
  const origUrl = "blob:https://verifikasi-sscasn.bkn.go.id/lamaran-subpixel";
  const iframe = new StubElement("iframe", {
    src: origUrl,
    offsetWidth: 464,
    offsetHeight: 900,
    rect: { left: 372, top: 120, width: 463.59, height: 900, right: 835.59, bottom: 1020 },
  });
  wrap.appendChild(iframe);
  card.appendChild(wrap);
  body.appendChild(card);

  const { dispatch } = createHarness(body, {
    blobMap: {
      [origUrl]: { type: "application/pdf", bytes: "%PDF-1.4 LAMARAN_SUBPX" },
    },
    renderHandler: () => ({
      ok: true,
      page_count: 2,
      rendered_count: 2,
      truncated: false,
      dpi: 180,
      pages: [
        { page: 1, width: 1240, height: 1754, mime: "image/jpeg", base64: "UEFHRTE=" },
        { page: 2, width: 1240, height: 1754, mime: "image/jpeg", base64: "UEFHRTI=" },
      ],
    }),
  });

  const hlResp = await dispatch({
    type: "APPLY_PDF_HIGHLIGHTS",
    buttonText: "Surat Lamaran sesuai format SSCASN",
    sourceUrl: origUrl,
    docType: "surat_lamaran",
    annotatedBase64: Buffer.from("%PDF-1.4 LAMARAN_ANNOT").toString("base64"),
    targetPage: 0,
    alertPages: [2],
    highlightCount: 22,
    alertCount: 2,
  });
  assert.equal(hlResp?.ok, true);
  await sleep(60);

  const bar = wrap.querySelector(".verdok-hl-bar");
  const toggleBtn = bar.querySelector('[data-verdok-mag-toggle="1"]');
  toggleBtn.click();
  await sleep(60);

  const stage = wrap.querySelector(".verdok-mag-stage");
  assert.ok(stage, "stage must mount");
  assert.equal(stage.style.width, "463px", "fractional 463.59px must floor to 463px (rounding up to 464px causes flex-wrap down)");
  assert.equal(bar.style.width, "425px", "bar width must lock to 463 - 38 = 425px");
  assert.equal(bar.style.maxWidth, "425px", "bar maxWidth must lock to 425px");

  // Rendered images must expose intrinsic width/height attributes for accurate synchronous scrollHeight
  const imgs = stage.querySelectorAll("img");
  assert.equal(imgs[0].getAttribute("width"), "1240");
  assert.equal(imgs[0].getAttribute("height"), "1754");

  // Switching Arsir: ON <-> Asli while active must reuse locked 463px without shrinking repeatedly
  const asliBtn = bar.querySelector('[data-verdok-hl-action="original"]');
  asliBtn.click();
  await sleep(60);
  const stageAfterAsli = wrap.querySelector(".verdok-mag-stage");
  assert.equal(stageAfterAsli.style.width, "463px", "locked width must remain stable across Arsir/Asli toggle");

  // Close and simulate CSS zoom (110%) where getBoundingClientRect().width is scaled (512.38px) while offsetWidth is 464px
  toggleBtn.click();
  iframe._rect.width = 512.38;
  iframe.offsetWidth = 464;
  wrap.clientWidth = 464;
  toggleBtn.click();
  await sleep(60);
  const zoomedStage = wrap.querySelector(".verdok-mag-stage");
  assert.equal(zoomedStage.style.width, "463px", "CSS-zoomed viewer must lock to unscaled offsetWidth - 1 (463px, not 512px)");
  assert.equal(bar.style.width, "425px", "CSS-zoomed bar width must lock to 425px");
});

test("Auto-magnifier is ON by default, activates simultaneously on multiple PDFs, respects user dismiss, and toggles via checkbox", async () => {
  const body = new StubElement("body");

  const card1 = new StubElement("div");
  card1.appendChild(new StubElement("input", { type: "checkbox" }));
  card1.appendChild(new StubElement("button", { innerText: "Transkrip atau Daftar Nilai Asli" }));
  const wrap1 = new StubElement("div");
  const trUrl = "blob:https://verifikasi-sscasn.bkn.go.id/auto-tr-1";
  const iframe1 = new StubElement("iframe", { src: trUrl });
  wrap1.appendChild(iframe1);
  card1.appendChild(wrap1);
  body.appendChild(card1);

  const card2 = new StubElement("div");
  card2.appendChild(new StubElement("input", { type: "checkbox" }));
  card2.appendChild(new StubElement("button", { innerText: "Surat Lamaran sesuai format SSCASN" }));
  const wrap2 = new StubElement("div");
  const slUrl = "blob:https://verifikasi-sscasn.bkn.go.id/auto-sl-1";
  const iframe2 = new StubElement("iframe", { src: slUrl });
  wrap2.appendChild(iframe2);
  card2.appendChild(wrap2);
  body.appendChild(card2);

  // Empty storage ({}) simulates fresh install -> autoPdfMagnifier defaults to ON (true)
  const { emitMutation, emitStorageChange, dispatch, renderCalls } = createHarness(body, {
    storage: {},
    blobMap: {
      [trUrl]: { type: "application/pdf", bytes: "%PDF-1.4 AUTO_TR" },
      [slUrl]: { type: "application/pdf", bytes: "%PDF-1.4 AUTO_SL" },
    },
  });

  // Initial scan (120ms debounce) auto-opens magnifier on BOTH PDF viewers simultaneously
  await sleep(220);
  assert.ok(wrap1.querySelector(".verdok-mag-stage"), "Transkrip magnifier must auto-open by default");
  assert.ok(wrap2.querySelector(".verdok-mag-stage"), "Surat Lamaran magnifier must stay open simultaneously");
  assert.equal(iframe1.classList.contains("verdok-mag-iframe-hidden"), true);
  assert.equal(iframe2.classList.contains("verdok-mag-iframe-hidden"), true);
  assert.equal(renderCalls.length, 2, "must render both distinct PDFs");

  // Dismissing Transkrip manually must stay dismissed on subsequent DOM mutations for same URL
  const toggleBtn1 = wrap1.querySelector('[data-verdok-mag-toggle="1"]');
  toggleBtn1.click();
  assert.equal(wrap1.querySelector(".verdok-mag-stage"), null);
  assert.ok(wrap2.querySelector(".verdok-mag-stage"), "dismissing viewer 1 must keep viewer 2 open");
  emitMutation({ type: "childList", addedNodes: [wrap1] });
  await sleep(180);
  assert.equal(wrap1.querySelector(".verdok-mag-stage"), null, "user-dismissed viewer must NOT auto-reopen for same URL");

  // Unchecking sidepanel checkbox via SET_AUTO_PDF_MAGNIFIER closes remaining active magnifiers immediately
  const offResp = await dispatch({ type: "SET_AUTO_PDF_MAGNIFIER", enabled: false });
  assert.equal(offResp?.ok, true);
  assert.equal(offResp?.enabled, false);
  assert.equal(wrap2.querySelector(".verdok-mag-stage"), null, "disabling checkbox must close active magnifiers");

  // Re-enabling via chrome.storage.onChanged clears dismissal and re-opens magnifiers on visible PDFs
  emitStorageChange({ autoPdfMagnifier: { oldValue: false, newValue: true } }, "local");
  await sleep(80);
  assert.ok(wrap1.querySelector(".verdok-mag-stage"), "re-enabling checkbox must re-open viewer 1");
  assert.ok(wrap2.querySelector(".verdok-mag-stage"), "re-enabling checkbox must re-open viewer 2");
});

test("Sidepanel exposes #chkAutoPdfMagnifier checked by default and persists autoPdfMagnifier", () => {
  assert.match(sidepanelHtml, /id="chkAutoPdfMagnifier"[^>]*checked/, "sidepanel must render #chkAutoPdfMagnifier checked by default");
  assert.match(sidepanelCode, /"autoPdfMagnifier"/, "sidepanel.js must load autoPdfMagnifier from chrome.storage.local");
  assert.match(sidepanelCode, /SET_AUTO_PDF_MAGNIFIER/, "sidepanel.js must sync checkbox changes via SET_AUTO_PDF_MAGNIFIER");
});

test("Audit edge cases: offline auto-magnifier fails silently once, checkbox OFF aborts in-flight auto-load, and SPA exit hides lens", async () => {
  // 1. Offline auto-magnifier fails silently without red error spam and does not retry on repeated mutations
  const body1 = new StubElement("body");
  const card1 = new StubElement("div");
  card1.appendChild(new StubElement("input", { type: "checkbox" }));
  const wrap1 = new StubElement("div");
  const url1 = "blob:https://verifikasi-sscasn.bkn.go.id/offline-auto";
  const iframe1 = new StubElement("iframe", { src: url1 });
  wrap1.appendChild(iframe1);
  card1.appendChild(wrap1);
  body1.appendChild(card1);

  const h1 = createHarness(body1, {
    storage: {},
    blobMap: { [url1]: { type: "application/pdf", bytes: "%PDF-1.4 OFF" } },
    renderHandler: () => ({ ok: false, error: "Failed to fetch" }),
  });
  await sleep(200);
  assert.equal(h1.renderCalls.length, 1, "auto-magnifier must attempt render once");
  assert.equal(iframe1.classList.contains("verdok-mag-iframe-hidden"), false, "iframe stays visible on offline error");
  assert.equal(wrap1.querySelector('[data-verdok-mag-status="1"]')?.textContent || "", "", "auto failure must stay silent");
  h1.emitMutation({ type: "childList", addedNodes: [wrap1] });
  await sleep(180);
  assert.equal(h1.renderCalls.length, 1, "must NOT retry failed auto-magnifier on subsequent DOM mutations");

  // Manual click after silent auto-failure retries and surfaces error status
  wrap1.querySelector('[data-verdok-mag-toggle="1"]').click();
  await sleep(50);
  assert.equal(h1.renderCalls.length, 2, "manual click must retry even after auto-failure");
  assert.ok((wrap1.querySelector('[data-verdok-mag-status="1"]')?.textContent || "").length > 0, "manual failure shows concise status");

  // 2. Unchecking checkbox while auto-magnifier render is still in-flight aborts cleanly (even if iframe hidden)
  const body2 = new StubElement("body");
  const card2 = new StubElement("div");
  card2.appendChild(new StubElement("input", { type: "checkbox" }));
  const wrap2 = new StubElement("div");
  const url2 = "blob:https://verifikasi-sscasn.bkn.go.id/inflight-auto";
  const iframe2 = new StubElement("iframe", { src: url2 });
  wrap2.appendChild(iframe2);
  card2.appendChild(wrap2);
  body2.appendChild(card2);

  let finishRender = null;
  const h2 = createHarness(body2, {
    storage: {},
    blobMap: { [url2]: { type: "application/pdf", bytes: "%PDF-1.4 INFLIGHT" } },
    renderHandler: () =>
      new Promise((resolve) => {
        finishRender = () =>
          resolve({
            ok: true,
            page_count: 1,
            rendered_count: 1,
            truncated: false,
            dpi: 180,
            pages: [{ page: 1, width: 1000, height: 1400, mime: "image/jpeg", base64: "UEFHRTE=" }],
          });
      }),
  });
  await sleep(180);
  assert.equal(h2.renderCalls.length, 1, "auto-magnifier render must be in-flight");
  // Simulate viewer temporarily hidden + user unchecks checkbox
  iframe2.hidden = true;
  await h2.dispatch({ type: "SET_AUTO_PDF_MAGNIFIER", enabled: false });
  iframe2.hidden = false;
  finishRender();
  await sleep(40);
  assert.equal(wrap2.querySelector(".verdok-mag-stage"), null, "in-flight auto render must NOT mount after checkbox disabled");
  assert.equal(iframe2.classList.contains("verdok-mag-iframe-hidden"), false);

  // 3. Re-enable, hover lens visible, then SPA pushState back to /list hides lens on mutation
  await h2.dispatch({ type: "SET_AUTO_PDF_MAGNIFIER", enabled: true });
  await sleep(40);
  const stage2 = wrap2.querySelector(".verdok-mag-stage");
  assert.ok(stage2, "stage must mount after re-enabling");
  const img2 = stage2.querySelector("img");
  assert.ok(img2, "stage must contain rendered page image");
  img2.dispatchEvent("mousemove", { clientX: 400, clientY: 500 });
  const lens2 = h2.fakeDoc.getElementById("verdok-mag-lens");
  assert.equal(lens2?.style?.display, "block", "lens must be visible on hover");
  h2.fakeWin.location.href = "https://verifikasi-sscasn.bkn.go.id/portal/verification/verifikator/123";
  h2.emitMutation({ type: "childList", addedNodes: [new StubElement("div")] });
  assert.equal(lens2?.style?.display, "none", "SPA navigation away from /detail must hide floating lens");
});

test("Prevents double .verdok-mag-stage across stale reload DOM, Angular iframe replacement, and duplicate script injection", async () => {
  // 1. Stale stage + stale bar + hidden class left over from previous extension instance
  const body = new StubElement("body");
  const card = new StubElement("div");
  card.appendChild(new StubElement("input", { type: "checkbox" }));
  card.appendChild(new StubElement("button", { innerText: "Surat Lamaran sesuai format SSCASN" }));
  const wrap = new StubElement("div");
  const origUrl = "blob:https://verifikasi-sscasn.bkn.go.id/dedup-sl-1";
  const staleBar = new StubElement("div", { className: "verdok-hl-bar" });
  const staleGroup = new StubElement("div", { className: "verdok-hl-group verdok-mag-group" });
  const staleBtn = new StubElement("button", { className: "verdok-hl-btn verdok-mag-btn" });
  staleBtn.setAttribute("data-verdok-mag-toggle", "1");
  staleGroup.appendChild(staleBtn);
  staleBar.appendChild(staleGroup);
  const staleStage = new StubElement("div", { className: "verdok-mag-stage" });
  staleStage.setAttribute("data-verdok-for-viewer", "v_old_99");
  const iframe1 = new StubElement("iframe", { src: origUrl });
  iframe1.classList.add("verdok-mag-iframe-hidden");
  wrap.appendChild(staleBar);
  wrap.appendChild(staleStage);
  wrap.appendChild(iframe1);
  card.appendChild(wrap);
  body.appendChild(card);

  const { emitMutation, fakeWin } = createHarness(body, {
    storage: {},
    blobMap: {
      [origUrl]: { type: "application/pdf", bytes: "%PDF-1.4 DEDUP_1" },
      "blob:https://verifikasi-sscasn.bkn.go.id/dedup-sl-2": { type: "application/pdf", bytes: "%PDF-1.4 DEDUP_2" },
    },
  });

  await sleep(220);
  assert.equal(wrap.querySelectorAll(".verdok-mag-stage").length, 1, "must deduplicate stale stage to strictly 1");
  assert.equal(wrap.querySelectorAll('[data-verdok-mag-toggle="1"]').length, 1, "must rebind stale magnifier controls cleanly");
  assert.equal(fakeWin.__verdokContentScriptLoaded, true, "must mark singleton guard on window");

  // Re-clicking revived toggle button closes the stage cleanly
  wrap.querySelector('[data-verdok-mag-toggle="1"]').click();
  assert.equal(wrap.querySelectorAll(".verdok-mag-stage").length, 0, "revived toggle button must close stage");
  // Re-open manually
  wrap.querySelector('[data-verdok-mag-toggle="1"]').click();
  await sleep(40);
  assert.equal(wrap.querySelectorAll(".verdok-mag-stage").length, 1);

  // 2. Angular replaces iframe1 with a brand-new iframe2 inside the same wrap
  wrap.removeChild(iframe1);
  const iframe2 = new StubElement("iframe", { src: "blob:https://verifikasi-sscasn.bkn.go.id/dedup-sl-2" });
  wrap.appendChild(iframe2);
  emitMutation({ type: "childList", addedNodes: [iframe2] });
  await sleep(220);
  assert.equal(wrap.querySelectorAll(".verdok-mag-stage").length, 1, "replacing iframe in same wrap must leave strictly 1 stage");
});

test("Active magnifier toggle label says '✕ Zoom' and auto-magnifier timeout surfaces retry hint", async () => {
  const body = new StubElement("body");
  const card = new StubElement("div");
  card.appendChild(new StubElement("input", { type: "checkbox" }));
  const wrap = new StubElement("div");
  const url = "blob:https://verifikasi-sscasn.bkn.go.id/timeout-auto";
  const iframe = new StubElement("iframe", { src: url });
  wrap.appendChild(iframe);
  card.appendChild(wrap);
  body.appendChild(card);

  let attempt = 0;
  const h = createHarness(body, {
    storage: {},
    blobMap: { [url]: { type: "application/pdf", bytes: "%PDF-1.4 TO" } },
    renderHandler: () => {
      attempt += 1;
      if (attempt === 1) {
        return { ok: false, error: "Timeout: server lokal sibuk (>20 dtk)" };
      }
      return {
        ok: true,
        page_count: 1,
        rendered_count: 1,
        truncated: false,
        dpi: 180,
        pages: [{ page: 1, width: 800, height: 1100, mime: "image/jpeg", base64: "T0s=" }],
      };
    },
  });

  await sleep(220);
  assert.equal(h.renderCalls.length, 1, "auto-magnifier must attempt render once");
  const statusEl = wrap.querySelector('[data-verdok-mag-status="1"]');
  assert.equal(statusEl?.textContent, "Timeout: klik Zoom", "timeout during auto-magnifier must show retry hint");
  assert.equal(statusEl?.classList.contains("is-error"), true);

  // Mutation must NOT storm-retry after auto-timeout
  h.emitMutation({ type: "childList", addedNodes: [wrap] });
  await sleep(160);
  assert.equal(h.renderCalls.length, 1, "must NOT auto-retry timed-out URL on DOM mutations");

  // Manual click retries and active button displays unambiguous '✕ Zoom'
  const toggleBtn = wrap.querySelector('[data-verdok-mag-toggle="1"]');
  toggleBtn.click();
  await sleep(60);
  assert.equal(h.renderCalls.length, 2, "manual click must retry after timeout");
  assert.equal(toggleBtn.textContent, "✕ Zoom", "active magnifier button must read '✕ Zoom' instead of '✕ Tutup'");
  assert.equal(statusEl?.textContent || "", "");
});
