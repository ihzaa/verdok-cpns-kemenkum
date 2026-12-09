import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const contentCode = fs.readFileSync(path.join(__dirname, "content.js"), "utf8");

class StubElement {
  constructor(tagName, attrs = {}) {
    this.tagName = tagName.toUpperCase();
    this.nodeType = 1;
    this.attrs = {};
    for (const [k, v] of Object.entries(attrs)) {
      if (["innerText", "textContent", "className", "onClick", "hidden", "disabled", "offsetWidth", "offsetHeight", "offsetLeft", "offsetTop", "naturalWidth", "naturalHeight", "complete"].includes(k)) {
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
    this.offsetWidth = attrs.offsetWidth ?? 0;
    this.offsetHeight = attrs.offsetHeight ?? 0;
    this.offsetLeft = attrs.offsetLeft ?? 0;
    this.offsetTop = attrs.offsetTop ?? 0;
    this.naturalWidth = attrs.naturalWidth ?? 0;
    this.naturalHeight = attrs.naturalHeight ?? 0;
    this.clientWidth = attrs.offsetWidth ?? attrs.naturalWidth ?? 0;
    this.clientHeight = attrs.offsetHeight ?? attrs.naturalHeight ?? 0;
    this.complete = attrs.complete ?? true;
    this.listeners = {};
    this.classList = {
      _set: new Set((attrs.className || "").split(/\s+/).filter(Boolean)),
      contains(c) { return this._set.has(c); },
      add(...cs) { cs.forEach((c) => c && this._set.add(c)); },
      remove(...cs) { cs.forEach((c) => this._set.delete(c)); },
    };
    this.onClick = attrs.onClick || null;
    this.clicks = 0;
    this.srcHistory = [];
    if (this.attrs.src) this.srcHistory.push(this.attrs.src);
  }

  get id() { return this.attrs.id || ""; }
  set id(v) { this.attrs.id = String(v); }
  get src() { return this.attrs.src || ""; }
  set src(v) { this.setAttribute("src", v); }
  get className() { return Array.from(this.classList._set).join(" "); }
  set className(v) {
    this.classList._set = new Set(String(v || "").split(/\s+/).filter(Boolean));
  }

  addEventListener(type, fn) {
    if (!this.listeners[type]) this.listeners[type] = [];
    this.listeners[type].push(fn);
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
    if (name === "src" || name === "data") {
      this.srcHistory.push(s);
    }
    if (name.startsWith("data-")) {
      const key = name.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
      this.dataset[key] = s;
    }
  }

  click() {
    this.clicks += 1;
    if (this.onClick) this.onClick(this);
    const ev = { preventDefault() {}, stopPropagation() {}, currentTarget: this, target: this };
    for (const fn of this.listeners.click || []) fn(ev);
  }

  contains(other) {
    let cur = other;
    while (cur) {
      if (cur === this) return true;
      cur = cur.parentElement;
    }
    return false;
  }

  closest(selectorList) {
    let cur = this;
    while (cur) {
      if (matchesAny(cur, selectorList)) return cur;
      cur = cur.parentElement;
    }
    return null;
  }

  querySelectorAll(selectorList) {
    const out = [];
    const walk = (node) => {
      for (const ch of node.children) {
        if (matchesAny(ch, selectorList)) out.push(ch);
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

function matchesSingle(el, sel) {
  const s = sel.trim();
  if (!s) return false;
  if (/^[a-z0-9-]+$/i.test(s)) return el.tagName === s.toUpperCase();
  if (s.startsWith(".")) return el.classList.contains(s.slice(1));
  if (s === 'input[type="checkbox"]') return el.tagName === "INPUT" && el.getAttribute("type") === "checkbox";
  if (s === '[role="switch"]') return el.getAttribute("role") === "switch";
  if (s === '[role="button"]') return el.getAttribute("role") === "button";
  if (s === "iframe[src]") return el.tagName === "IFRAME" && el.getAttribute("src") !== null;
  if (s === "embed[src]") return el.tagName === "EMBED" && el.getAttribute("src") !== null;
  if (s === "object[data]") return el.tagName === "OBJECT" && el.getAttribute("data") !== null;
  if (s === 'img[alt*="KTP" i]') return el.tagName === "IMG" && /ktp/i.test(el.getAttribute("alt") || "");
  if (s.startsWith("[data-") && s.endsWith("]")) {
    const inner = s.slice(1, -1);
    const eqIdx = inner.indexOf("=");
    if (eqIdx === -1) return el.getAttribute(inner) !== null;
    const k = inner.slice(0, eqIdx).trim();
    const v = inner.slice(eqIdx + 1).trim().replace(/^["']|["']$/g, "");
    return el.getAttribute(k) === v;
  }
  return false;
}

function matchesAny(el, selectorList) {
  return selectorList.split(",").some((part) => matchesSingle(el, part));
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function createHarness(body, { url, blobMap = {} } = {}) {
  let listener = null;
  const observers = [];
  const head = new StubElement("head");
  const createdBlobs = [];
  const revokedUrls = [];
  let blobSeq = 0;

  const StubURL = class extends URL {
    static createObjectURL(blob) {
      blobSeq += 1;
      const u = `blob:https://verifikasi-sscasn.bkn.go.id/verdok-annotated-${blobSeq}`;
      createdBlobs.push({ url: u, blob });
      return u;
    }
    static revokeObjectURL(u) {
      revokedUrls.push(u);
    }
  };

  const doc = {
    body,
    head,
    title: "Verifikasi",
    createElement(tag) {
      return new StubElement(tag);
    },
    contains(el) {
      return body.contains(el);
    },
    getElementById(id) {
      const walk = (n) => {
        if (n.id === id) return n;
        for (const ch of n.children) {
          const found = walk(ch);
          if (found) return found;
        }
        return null;
      };
      return walk(head) || walk(body);
    },
    querySelector(sel) { return body.querySelector(sel); },
    querySelectorAll(sel) { return body.querySelectorAll(sel); },
  };

  class StubFileReader {
    readAsDataURL(blob) {
      const b64 = Buffer.from(blob.bytes).toString("base64");
      this.result = `data:${blob.type};base64,${b64}`;
      queueMicrotask(() => {
        if (this.onloadend) this.onloadend();
      });
    }
  }

  class StubMutationObserver {
    constructor(cb) {
      this.cb = cb;
      this.active = false;
      observers.push(this);
    }
    observe() { this.active = true; }
    disconnect() { this.active = false; }
  }

  const sandbox = {
    window: {
      location: {
        href: url || "https://verifikasi-sscasn.bkn.go.id/portal/verification/verifikator/123/detail",
      },
      HTMLTextAreaElement: { prototype: {} },
      addEventListener() {},
      getComputedStyle() { return { position: "static" }; },
    },
    document: doc,
    FileReader: StubFileReader,
    Blob,
    Uint8Array,
    atob: (s) => Buffer.from(s, "base64").toString("binary"),
    fetch: async (fetchUrl) => {
      const entry = blobMap[fetchUrl];
      if (!entry) return { ok: false, status: 404, headers: { get: () => "" } };
      return {
        ok: true,
        status: 200,
        headers: { get: (k) => (k.toLowerCase() === "content-type" ? entry.type : "") },
        blob: async () => ({ bytes: entry.bytes, type: entry.type, size: entry.bytes.length }),
      };
    },
    chrome: {
      storage: { local: { get(_k, cb) { cb({}); } } },
      runtime: {
        onMessage: { addListener(fn) { listener = fn; } },
        sendMessage() { return Promise.resolve({}); },
      },
    },
    MutationObserver: StubMutationObserver,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    URL: StubURL,
    Event: class {},
    MouseEvent: class {},
    KeyboardEvent: class {},
  };

  vm.runInNewContext(contentCode, sandbox);

  const emitMutation = (mutation) => {
    for (const obs of observers) {
      if (obs.active) obs.cb([mutation]);
    }
  };

  const dispatch = (msg) =>
    new Promise((resolve) => {
      let responded = false;
      const ret = listener(msg, {}, (resp) => {
        responded = true;
        resolve(resp);
      });
      if (!ret && !responded) resolve(undefined);
    });

  return { dispatch, emitMutation, head, createdBlobs, revokedUrls };
}

test("APPLY_PDF_HIGHLIGHTS on Surat Lamaran: Hal-1 alert auto-jumps to page=1 + pill has Hal 2; Hal-1 clean keeps page=999 bottom + pill has Hal 1", async () => {
  const body = new StubElement("body");
  const card = new StubElement("div");
  card.appendChild(new StubElement("input", { type: "checkbox" }));
  card.appendChild(new StubElement("button", { innerText: "Surat Lamaran sesuai format SSCASN" }));
  const wrap = new StubElement("div");
  const origUrl = "blob:https://verifikasi-sscasn.bkn.go.id/orig-sl-1";
  const iframe = new StubElement("iframe", { src: `${origUrl}#navpanes=0&page=999&view=FitH,9999` });
  iframe.dataset.verdokOriginalUrl = origUrl;
  wrap.appendChild(iframe);
  card.appendChild(wrap);
  body.appendChild(card);

  const pdfB64 = Buffer.from("%PDF-1.4 ANNOTATED_SL").toString("base64");
  const { dispatch, createdBlobs, revokedUrls, emitMutation } = createHarness(body, {
    blobMap: {
      [origUrl]: { type: "application/pdf", bytes: "%PDF-1.4 ORIG_SL" },
    },
  });

  // Case 1: Page 1 has TMS alert (targetPage === 1) -> auto-frame page=1&view=FitH!
  const resp1 = await dispatch({
    type: "APPLY_PDF_HIGHLIGHTS",
    buttonText: "Surat Lamaran sesuai format SSCASN",
    sourceUrl: origUrl,
    docType: "surat_lamaran",
    annotatedBase64: pdfB64,
    targetPage: 1,
    alertPages: [1],
    highlightCount: 14,
    alertCount: 3,
  });
  assert.equal(resp1?.ok, true);
  await sleep(60);

  const annotUrl1 = createdBlobs[0]?.url;
  assert.ok(annotUrl1, "must create annotated blob URL");
  assert.equal(iframe.getAttribute("src"), `${annotUrl1}#navpanes=0&page=1&view=FitH`);
  assert.equal(iframe.dataset.verdokOriginalUrl, origUrl);
  assert.equal(iframe.dataset.verdokHighlightActive, "1");

  // Pill must exist with toggle buttons + Hal 1 & Hal 2 quick-jump buttons
  const bar1 = wrap.querySelector(".verdok-hl-bar");
  assert.ok(bar1, "must mount highlight pill bar");
  const btns1 = bar1.querySelectorAll("button");
  const btnTexts1 = btns1.map((b) => b.textContent);
  assert.ok(btnTexts1.some((t) => /Arsir:\s*ON/i.test(t)), "must have Arsir: ON button");
  assert.ok(btnTexts1.some((t) => /^Asli$/i.test(t)), "must have Asli button");
  const hal2Btn = btns1.find((b) => /Hal\s*2/i.test(b.textContent));
  assert.ok(hal2Btn, "must have Hal 2 quick-jump button");

  // Click Hal 2 -> jumps to page=999&zoom=80,0,9999 (bottom of page 2, zoomed out)
  hal2Btn.click();
  await sleep(60);
  assert.equal(iframe.getAttribute("src"), `${annotUrl1}#navpanes=0&page=999&view=FitH,9999`);

  // Toggle to Asli -> swaps back to origUrl keeping current hash; toggle back to Arsir ON -> annotUrl1
  const asliBtn = btns1.find((b) => /^Asli$/i.test(b.textContent));
  const arsirBtn = btns1.find((b) => /Arsir:\s*ON/i.test(b.textContent));
  asliBtn.click();
  await sleep(60);
  assert.equal(iframe.getAttribute("src"), `${origUrl}#navpanes=0&page=999&view=FitH,9999`);
  arsirBtn.click();
  await sleep(60);
  assert.equal(iframe.getAttribute("src"), `${annotUrl1}#navpanes=0&page=999&view=FitH,9999`);

  // MutationObserver must NOT clobber active highlighted viewer!
  const histBeforeMut = iframe.srcHistory.length;
  emitMutation({ type: "attributes", target: iframe });
  await sleep(170);
  assert.equal(iframe.srcHistory.length, histBeforeMut, "MutationObserver must skip active highlighted viewer");

  // Re-fetching via OPEN_AND_FETCH_DOC_BUTTON must ALWAYS return origUrl (NEVER annotated blob URL!)
  const fetchResp = await dispatch({
    type: "OPEN_AND_FETCH_DOC_BUTTON",
    buttonText: "Surat Lamaran sesuai format SSCASN",
    autoClose: false,
  });
  assert.equal(fetchResp?.ok, true);
  assert.equal(fetchResp.sourceUrl, origUrl, "getViewerBaseUrl must ALWAYS return original URL, never annotated blob URL");
  assert.equal(Buffer.from(fetchResp.base64, "base64").toString(), "%PDF-1.4 ORIG_SL");

  // Case 2: Re-applying highlights with clean Hal-1 (targetPage === 0) revokes old blob URL & keeps bottom of Hal 2
  const resp2 = await dispatch({
    type: "APPLY_PDF_HIGHLIGHTS",
    buttonText: "Surat Lamaran sesuai format SSCASN",
    sourceUrl: origUrl,
    docType: "surat_lamaran",
    annotatedBase64: pdfB64,
    targetPage: 0,
    alertPages: [],
    highlightCount: 16,
    alertCount: 0,
  });
  assert.equal(resp2?.ok, true);
  await sleep(60);

  assert.ok(revokedUrls.includes(annotUrl1), "must revoke previous annotated blob URL on re-apply");
  const annotUrl2 = createdBlobs[1]?.url;
  assert.equal(iframe.getAttribute("src"), `${annotUrl2}#navpanes=0&page=999&view=FitH,9999`);
  const bar2 = wrap.querySelector(".verdok-hl-bar");
  const hal1Btn = bar2.querySelectorAll("button").find((b) => /Hal\s*1/i.test(b.textContent));
  assert.ok(hal1Btn, "must have Hal 1 jump button when staying on Hal 2");
  hal1Btn.click();
  await sleep(60);
  assert.equal(iframe.getAttribute("src"), `${annotUrl2}#navpanes=0&page=1&view=FitH`);
});

test("APPLY_PDF_HIGHLIGHTS on Transkrip keeps Page 1 Fit and renders clickable alertPages jump button (⚠ Hal 2)", async () => {
  const body = new StubElement("body");
  const card = new StubElement("div");
  card.appendChild(new StubElement("input", { type: "checkbox" }));
  card.appendChild(new StubElement("button", { innerText: "Transkrip atau Daftar Nilai Asli" }));
  const wrap = new StubElement("div");
  const origUrl = "blob:https://verifikasi-sscasn.bkn.go.id/orig-tr-1";
  const iframe = new StubElement("iframe", { src: `${origUrl}#navpanes=0&page=1&view=Fit` });
  iframe.dataset.verdokOriginalUrl = origUrl;
  wrap.appendChild(iframe);
  card.appendChild(wrap);
  body.appendChild(card);

  const pdfB64 = Buffer.from("%PDF-1.4 ANNOTATED_TR").toString("base64");
  const { dispatch, createdBlobs } = createHarness(body);

  const resp = await dispatch({
    type: "APPLY_PDF_HIGHLIGHTS",
    buttonText: "Transkrip atau Daftar Nilai Asli",
    sourceUrl: origUrl,
    docType: "transkrip",
    annotatedBase64: pdfB64,
    targetPage: 1,
    alertPages: [2],
    highlightCount: 9,
    alertCount: 1,
  });
  assert.equal(resp?.ok, true);
  await sleep(60);

  const annotUrl = createdBlobs[0]?.url;
  assert.equal(iframe.getAttribute("src"), `${annotUrl}#navpanes=0&page=1&view=Fit`, "Transkrip must stay on Page 1 Fit");

  const bar = wrap.querySelector(".verdok-hl-bar");
  assert.ok(bar);
  const btns = bar.querySelectorAll("button");
  const alertHal2 = btns.find((b) => /Hal\s*2/i.test(b.textContent) && /⚠/.test(b.textContent));
  assert.ok(alertHal2, "must render clickable ⚠ Hal 2 button for Akreditasi page alert");
  const hal1Btn = btns.find((b) => /Hal\s*1/i.test(b.textContent));
  assert.ok(hal1Btn, "must render Hal 1 return button");

  alertHal2.click();
  await sleep(60);
  assert.equal(iframe.getAttribute("src"), `${annotUrl}#navpanes=0&page=2&view=FitH`);

  hal1Btn.click();
  await sleep(60);
  assert.equal(iframe.getAttribute("src"), `${annotUrl}#navpanes=0&page=1&view=Fit`);
});

test("APPLY_KTP_HIGHLIGHTS mounts percentage overlay boxes without altering img.src, toggles ON/Asli, and CLEAR_DOC_HIGHLIGHTS cleans up", async () => {
  const body = new StubElement("body");
  const panel = new StubElement("div", { className: "mat-expansion-panel mat-expanded" });
  const header = new StubElement("div", { className: "mat-expansion-panel-header", innerText: "KARTU TANDA PENDUDUK (KTP)" });
  const imgWrap = new StubElement("div");
  const ktpUrl = "https://verifikasi-sscasn.bkn.go.id/api/ktp/123.jpg";
  const img = new StubElement("img", {
    src: ktpUrl,
    alt: "KTP Pelamar",
    offsetWidth: 500,
    offsetHeight: 320,
    offsetLeft: 10,
    offsetTop: 20,
    naturalWidth: 1000,
    naturalHeight: 640,
  });
  imgWrap.appendChild(img);
  panel.appendChild(header);
  panel.appendChild(imgWrap);
  body.appendChild(panel);

  const { dispatch } = createHarness(body);

  // Real backend /analyze schema: 0-based page, bbox_norm, category, text
  const highlights = [
    { page: 0, category: "nik", label: "OK NIK", text: "3202015104050001", severity: "MS", bbox_norm: [0.22, 0.16, 0.68, 0.24] },
    { page: 0, category: "ttl", label: "Usia TMS!", text: "1990-01-01", severity: "TMS", bbox_norm: [0.25, 0.34, 0.65, 0.41] },
  ];

  const resp = await dispatch({
    type: "APPLY_KTP_HIGHLIGHTS",
    ktpImgUrl: ktpUrl,
    highlights,
  });
  assert.equal(resp?.ok, true);
  assert.equal(resp?.count, 2);
  assert.equal(img.src, ktpUrl, "must NEVER modify img.src");
  assert.equal(img.parentElement, imgWrap, "must NEVER reparent img element");

  const overlay = imgWrap.querySelector(".verdok-ktp-overlay");
  assert.ok(overlay, "must mount KTP overlay container");
  assert.equal(overlay.style.left, "10px");
  assert.equal(overlay.style.top, "20px");
  assert.equal(overlay.style.width, "500px");
  assert.equal(overlay.style.height, "320px");

  const boxes = overlay.querySelectorAll(".verdok-ktp-box");
  assert.equal(boxes.length, 2);
  assert.equal(boxes[0].style.left, "22.00%");
  assert.equal(boxes[0].style.top, "16.00%");
  assert.equal(boxes[0].getAttribute("data-verdok-hl-category"), "nik");
  assert.equal(boxes[0].classList.contains("verdok-hl-sev-ms"), true);
  assert.equal(boxes[1].classList.contains("verdok-hl-sev-tms"), true);

  // Toggle Asli hides overlay; toggle Arsir KTP shows overlay again
  const ktpBar = imgWrap.querySelector(".verdok-ktp-hl-bar");
  assert.ok(ktpBar, "must mount KTP toggle pill");
  const ktpAsli = ktpBar.querySelectorAll("button").find((b) => /^Asli$/i.test(b.textContent));
  const ktpOn = ktpBar.querySelectorAll("button").find((b) => /Arsir\s+KTP:\s*ON/i.test(b.textContent));
  assert.ok(ktpAsli && ktpOn);

  ktpAsli.click();
  assert.equal(overlay.classList.contains("verdok-hl-hidden"), true);
  ktpOn.click();
  assert.equal(overlay.classList.contains("verdok-hl-hidden"), false);

  // Re-apply replaces previous overlay cleanly (still only 1 overlay)
  await dispatch({ type: "APPLY_KTP_HIGHLIGHTS", ktpImgUrl: ktpUrl, highlights: [highlights[0]] });
  assert.equal(imgWrap.querySelectorAll(".verdok-ktp-overlay").length, 1);
  assert.equal(imgWrap.querySelectorAll(".verdok-ktp-box").length, 1);

  // CLEAR_DOC_HIGHLIGHTS removes overlays & bars cleanly
  const clearResp = await dispatch({ type: "CLEAR_DOC_HIGHLIGHTS" });
  assert.equal(clearResp?.ok, true);
  assert.equal(imgWrap.querySelectorAll(".verdok-ktp-overlay").length, 0);
  assert.equal(imgWrap.querySelectorAll(".verdok-ktp-hl-bar").length, 0);
});

test("SPA navigation prunes orphaned annotated blob URLs and reused iframes update verdokOriginalUrl", async () => {
  const body = new StubElement("body");
  const card1 = new StubElement("div");
  card1.appendChild(new StubElement("input", { type: "checkbox" }));
  card1.appendChild(new StubElement("button", { innerText: "Surat Lamaran sesuai format SSCASN" }));
  const wrap1 = new StubElement("div");
  const urlA = "blob:https://verifikasi-sscasn.bkn.go.id/app-1-sl";
  const iframe1 = new StubElement("iframe", { src: urlA });
  wrap1.appendChild(iframe1);
  card1.appendChild(wrap1);
  body.appendChild(card1);

  const pdfB64 = Buffer.from("%PDF-1.4 ANNOT").toString("base64");
  const { dispatch, createdBlobs, revokedUrls } = createHarness(body);

  await dispatch({
    type: "APPLY_PDF_HIGHLIGHTS",
    buttonText: "Surat Lamaran sesuai format SSCASN",
    sourceUrl: urlA,
    docType: "surat_lamaran",
    annotatedBase64: pdfB64,
    targetPage: 0,
    alertPages: [],
    highlightCount: 5,
    alertCount: 0,
  });
  await sleep(50);
  const annotUrlA = createdBlobs[0]?.url;
  assert.ok(annotUrlA);

  // Simulate Angular SPA unmounting Applicant 1's card and mounting Applicant 2's card
  body.removeChild(card1);
  const card2 = new StubElement("div");
  card2.appendChild(new StubElement("input", { type: "checkbox" }));
  card2.appendChild(new StubElement("button", { innerText: "Surat Lamaran sesuai format SSCASN" }));
  const wrap2 = new StubElement("div");
  const urlB = "blob:https://verifikasi-sscasn.bkn.go.id/app-2-sl";
  const iframe2 = new StubElement("iframe", { src: urlB });
  wrap2.appendChild(iframe2);
  card2.appendChild(wrap2);
  body.appendChild(card2);

  await dispatch({
    type: "APPLY_PDF_HIGHLIGHTS",
    buttonText: "Surat Lamaran sesuai format SSCASN",
    sourceUrl: urlB,
    docType: "surat_lamaran",
    annotatedBase64: pdfB64,
    targetPage: 0,
    alertPages: [],
    highlightCount: 5,
    alertCount: 0,
  });
  await sleep(50);

  assert.ok(
    revokedUrls.includes(annotUrlA),
    "orphaned blob URL from unmounted Applicant 1 iframe MUST be revoked on Applicant 2 highlight"
  );

  // Reused modal iframe swapped by SSCASN to brand-new URL (e.g. Disabilitas/OAP) must NOT keep stale verdokOriginalUrl
  const urlC = "blob:https://verifikasi-sscasn.bkn.go.id/app-2-oap";
  iframe2.setAttribute("src", urlC);
  await dispatch({
    type: "APPLY_PDF_HIGHLIGHTS",
    buttonText: "Dokumen OAP",
    sourceUrl: urlC,
    docType: "oap",
    annotatedBase64: pdfB64,
    targetPage: 1,
    alertPages: [],
    highlightCount: 3,
    alertCount: 0,
  });
  await sleep(50);
  assert.equal(iframe2.dataset.verdokOriginalUrl, urlC, "reused iframe MUST update verdokOriginalUrl to new SSCASN URL");
});
