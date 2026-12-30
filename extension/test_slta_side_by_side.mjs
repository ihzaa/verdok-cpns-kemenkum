import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const contentCode = fs.readFileSync(path.join(__dirname, "content.js"), "utf8");
const sidepanelHtml = fs.readFileSync(path.join(__dirname, "sidepanel.html"), "utf8");
const sidepanelJs = fs.readFileSync(path.join(__dirname, "sidepanel.js"), "utf8");

class StubElement {
  constructor(tagName, attrs = {}) {
    this.tagName = tagName.toUpperCase();
    this.nodeType = 1;
    this.attrs = {};
    for (const [k, v] of Object.entries(attrs)) {
      if (["innerText", "textContent", "className", "onClick", "hidden", "disabled", "checked", "type"].includes(k)) {
        continue;
      }
      this.attrs[k] = String(v);
    }
    if (attrs.type !== undefined) this.attrs.type = String(attrs.type);
    this.children = [];
    this.parentElement = null;
    this.innerText = attrs.innerText || "";
    this.textContent = attrs.textContent || attrs.innerText || "";
    this.offsetParent = attrs.hidden ? null : {};
    this.disabled = Boolean(attrs.disabled);
    this.checked = Boolean(attrs.checked);
    this.dataset = {};
    this.style = {};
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
  get innerHTML() { return this._innerHTML || ""; }
  set innerHTML(v) {
    this._innerHTML = String(v ?? "");
    if (this._innerHTML === "") this.children = [];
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

  prepend(child) {
    if (child.parentElement) child.parentElement.removeChild(child);
    child.parentElement = this;
    this.children.unshift(child);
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

  dispatchEvent(ev) {
    const type = typeof ev === "string" ? ev : ev?.type;
    if (!type) return;
    for (const fn of this.listeners[type] || []) fn(ev);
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
    if (this.tagName === "INPUT" && this.attrs.type === "checkbox" && !this.disabled) {
      this.checked = !this.checked;
    }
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
  if (s.startsWith("#")) return el.id === s.slice(1);
  if (s.startsWith(".")) return el.classList.contains(s.slice(1));
  if (/^[a-z0-9-]+$/i.test(s)) return el.tagName === s.toUpperCase();
  if (s === 'input[type="checkbox"]') return el.tagName === "INPUT" && el.getAttribute("type") === "checkbox";
  if (s === '[role="switch"]') return el.getAttribute("role") === "switch";
  if (s === '[role="button"]') return el.getAttribute("role") === "button";
  if (s === "iframe[src]") return el.tagName === "IFRAME" && el.getAttribute("src") !== null;
  if (s === "embed[src]") return el.tagName === "EMBED" && el.getAttribute("src") !== null;
  if (s === "object[data]") return el.tagName === "OBJECT" && el.getAttribute("data") !== null;
  const attrMatch = s.match(/^\[([a-z0-9_-]+)="([^"]+)"\]$/i);
  if (attrMatch) return el.getAttribute(attrMatch[1]) === attrMatch[2];
  return false;
}

function matchesAny(el, selectorList) {
  return String(selectorList || "")
    .split(",")
    .some((s) => matchesSingle(el, s));
}

function makeSandbox({ url = "https://verifikasi-sscasn.bkn.go.id/portal/verification/detail/1", storage = {}, runtimeSendMessage = null, fetchImpl = null } = {}) {
  const head = new StubElement("head");
  const body = new StubElement("body");
  body.style.overflow = "auto";
  const storageData = { ...storage };
  const storageListeners = [];
  const messageListeners = [];
  const windowListeners = {};
  let blobCounter = 0;

  const documentListeners = {};
  const document = {
    head,
    body,
    documentElement: new StubElement("html"),
    createElement: (tag) => new StubElement(tag),
    getElementById: (id) => {
      const walk = (n) => {
        if (n.id === id) return n;
        for (const ch of n.children) {
          const hit = walk(ch);
          if (hit) return hit;
        }
        return null;
      };
      return walk(head) || walk(body);
    },
    querySelectorAll: (sel) => body.querySelectorAll(sel),
    querySelector: (sel) => body.querySelector(sel),
    contains: (el) => body.contains(el) || head.contains(el),
    addEventListener: (type, fn) => {
      if (!documentListeners[type]) documentListeners[type] = [];
      documentListeners[type].push(fn);
    },
    dispatchEvent: (type, ev) => {
      for (const fn of documentListeners[type] || []) fn(ev);
    },
  };

  class FakeMutationObserver {
    constructor(cb) {
      this.cb = cb;
      FakeMutationObserver.instances.push(this);
    }
    observe() {}
    disconnect() {}
  }
  FakeMutationObserver.instances = [];

  const windowObj = {
    location: { href: url },
    addEventListener: (type, fn) => {
      if (!windowListeners[type]) windowListeners[type] = [];
      windowListeners[type].push(fn);
    },
    dispatchKeydown: (key, target = null, extra = {}) => {
      const ev = { key, target, preventDefault() {}, stopPropagation() {}, ...extra };
      for (const fn of documentListeners.keydown || []) fn(ev);
      for (const fn of windowListeners.keydown || []) fn(ev);
    },
    getComputedStyle: () => ({}),
    innerWidth: 1440,
    innerHeight: 900,
    __verdokContentScriptLoaded: false,
  };

  const sandbox = {
    window: windowObj,
    document,
    URL: Object.assign(URL, {
      createObjectURL: () => `blob:https://verifikasi-sscasn.bkn.go.id/annot-${++blobCounter}`,
      revokeObjectURL: () => {},
    }),
    Blob,
    MutationObserver: FakeMutationObserver,
    chrome: {
      storage: {
        local: {
          get: (keys, cb) => {
            const out = {};
            for (const k of Array.isArray(keys) ? keys : [keys]) out[k] = storageData[k];
            cb(out);
          },
          set: (obj, cb) => {
            const changes = {};
            for (const [k, v] of Object.entries(obj)) {
              changes[k] = { oldValue: storageData[k], newValue: v };
              storageData[k] = v;
            }
            for (const fn of storageListeners) fn(changes, "local");
            if (cb) cb();
          },
        },
        onChanged: {
          addListener: (fn) => storageListeners.push(fn),
        },
      },
      runtime: {
        onMessage: { addListener: (fn) => messageListeners.push(fn) },
        sendMessage: runtimeSendMessage || (() => Promise.resolve({ ok: true })),
      },
    },
    fetch: fetchImpl || (() => Promise.resolve({
      ok: true,
      headers: { get: (k) => (String(k).toLowerCase() === "content-type" ? "application/pdf" : "") },
      blob: async () => new Blob(["%PDF-1.4"], { type: "application/pdf" }),
    })),
    btoa,
    FileReader: class {
      readAsDataURL() {
        this.result = "data:application/pdf;base64,JVBERi0xLjQ=";
        if (this.onloadend) this.onloadend();
        if (this.onload) this.onload();
      }
    },
    atob,
    Uint8Array,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    console,
  };
  sandbox.window.window = sandbox.window;
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(contentCode, sandbox);

  const sendMessage = (msg) =>
    new Promise((resolve) => {
      let replied = false;
      const listener = messageListeners[0];
      listener(msg, {}, (resp) => {
        replied = true;
        resolve(resp);
      });
      setTimeout(() => {
        if (!replied) resolve(undefined);
      }, 20);
    });

  return { sandbox, document, body, windowObj, sendMessage, storageData };
}

function buildSltaDetailDom(body, { openViewers = true, includeExtraDoc = false, jabatan = "Pengadministrasi Perkantoran" } = {}) {
  const meta = new StubElement("div", {
    innerText: `Nama Lengkap\nBUDI SANTOSO\nNIK\n3201010101010001\nNo. Register\nREG-001\nJabatan\n${jabatan}\nPendidikan\nSLTA/SMA SEDERAJAT`,
  });
  body.appendChild(meta);

  const mkCard = (label, src, checked = false) => {
    const card = new StubElement("div", { className: "doc-card" });
    const wrap = new StubElement("div", { className: "viewer-wrap" });
    const cb = new StubElement("input", { type: "checkbox", checked });
    let viewer = null;
    const btn = new StubElement("button", {
      innerText: label,
      onClick: () => {
        if (!viewer) {
          viewer = new StubElement("iframe", { src });
          wrap.appendChild(viewer);
        }
      },
    });
    card.appendChild(btn);
    card.appendChild(cb);
    if (openViewers) {
      viewer = new StubElement("iframe", { src });
      wrap.appendChild(viewer);
    }
    card.appendChild(wrap);
    body.appendChild(card);
    return { card, btn, cb, getViewer: () => viewer };
  };

  const tr = mkCard("Daftar Nilai / Transkrip SLTA", "blob:https://verifikasi-sscasn.bkn.go.id/tr-1", true);
  const sl = mkCard("Surat Lamaran & Pernyataan", "blob:https://verifikasi-sscasn.bkn.go.id/sl-1", false);
  let extra = null;
  if (includeExtraDoc) {
    extra = mkCard("Sertifikat Akreditasi", "blob:https://verifikasi-sscasn.bkn.go.id/ak-1", false);
  }
  return { tr, sl, extra };
}

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

test("sidepanel HTML & JS wire #chkSltaSideBySide and sltaSideBySidePdf storage", () => {
  assert.match(sidepanelHtml, /id="chkSltaSideBySide"/);
  assert.doesNotMatch(sidepanelHtml, /id="chkSltaSideBySide"[^>]*checked/);
  assert.match(sidepanelHtml, /Mode 2 PDF Kiri-Kanan SLTA \/ S1 Umum/);
  assert.match(sidepanelJs, /"sltaSideBySidePdf"/);
  assert.match(sidepanelJs, /SET_SLTA_SIDE_BY_SIDE/);
});

test("SLTA side-by-side overlay stays hidden when disabled", async () => {
  const { document, body, sendMessage } = makeSandbox({ storage: { sltaSideBySidePdf: false } });
  buildSltaDetailDom(body, { openViewers: true });
  await wait(120);
  assert.equal(document.getElementById("verdok-sbs-overlay"), null);
  const res = await sendMessage({ type: "SET_SLTA_SIDE_BY_SIDE", enabled: false });
  assert.equal(res.ok, true);
  assert.equal(res.active, false);
  assert.equal(document.getElementById("verdok-sbs-overlay"), null);
});

test("SLTA side-by-side displays LEFT transkrip and RIGHT lamaran, syncs highlights, jumps, and exits with Escape", async () => {
  const { document, body, windowObj, sendMessage } = makeSandbox({ storage: { sltaSideBySidePdf: false } });
  const { tr, sl } = buildSltaDetailDom(body, { openViewers: true });

  const onRes = await sendMessage({ type: "SET_SLTA_SIDE_BY_SIDE", enabled: true });
  assert.equal(onRes.ok, true);
  assert.equal(onRes.active, true);
  assert.equal(body.style.overflow, "hidden");

  const overlay = document.getElementById("verdok-sbs-overlay");
  assert.ok(overlay, "overlay should be mounted");

  const panes = overlay.querySelectorAll(".verdok-sbs-pane");
  assert.equal(panes.length, 2);
  assert.equal(panes[0].getAttribute("data-verdok-sbs-pane"), "transkrip");
  assert.equal(panes[1].getAttribute("data-verdok-sbs-pane"), "surat_lamaran");

  await wait(80);
  const leftIframe = overlay.querySelector('[data-verdok-sbs-iframe="transkrip"]');
  const rightIframe = overlay.querySelector('[data-verdok-sbs-iframe="surat_lamaran"]');
  assert.equal(leftIframe.src, "blob:https://verifikasi-sscasn.bkn.go.id/tr-1#navpanes=0&page=1&view=Fit");
  assert.equal(rightIframe.src, "blob:https://verifikasi-sscasn.bkn.go.id/sl-1#navpanes=0&page=999&view=FitH,9999");

  // Status switches reflect real SSCASN checkboxes and can toggle Valid <-> Tidak Valid directly
  const trSwitch = overlay.querySelector('[data-verdok-sbs-switch="transkrip"]');
  const slSwitch = overlay.querySelector('[data-verdok-sbs-switch="surat_lamaran"]');
  assert.equal(trSwitch.getAttribute("aria-checked"), "true");
  assert.equal(overlay.querySelector('[data-verdok-sbs-switch-label="transkrip"]').textContent, "Valid");
  assert.equal(slSwitch.getAttribute("aria-checked"), "false");
  assert.equal(overlay.querySelector('[data-verdok-sbs-switch-label="surat_lamaran"]').textContent, "Tidak Valid");

  // Click overlay switch on Transkrip: Valid -> Tidak Valid (syncs real checkbox)
  trSwitch.click();
  await wait(120);
  assert.equal(tr.cb.checked, false);
  assert.equal(trSwitch.getAttribute("aria-checked"), "false");
  assert.equal(overlay.querySelector('[data-verdok-sbs-switch-label="transkrip"]').textContent, "Tidak Valid");

  // Click overlay switch on Surat Lamaran: Tidak Valid -> Valid (syncs real checkbox)
  slSwitch.click();
  await wait(120);
  assert.equal(sl.cb.checked, true);
  assert.equal(slSwitch.getAttribute("aria-checked"), "true");
  assert.equal(overlay.querySelector('[data-verdok-sbs-switch-label="surat_lamaran"]').textContent, "Valid");

  // Reset sl.cb back to false to verify live change listener sync below
  sl.cb.checked = false;
  document.dispatchEvent("change", { target: sl.cb });
  await wait(90);
  assert.equal(overlay.querySelector('[data-verdok-sbs-switch-label="surat_lamaran"]').textContent, "Tidak Valid");

  // extractPageData must NOT include overlay clone iframes
  const extracted = await sendMessage({ type: "EXTRACT_SSCASN_DATA" });
  assert.equal(extracted.ok, true);
  const openPdfDocs = extracted.data.docs.filter((d) => d.mode === "direct" && d.kind === "pdf");
  assert.equal(openPdfDocs.length, 2);

  // Applying PDF highlight updates overlay iframe to annotated blob URL and reveals Arsir/Asli buttons
  const hlRes = await sendMessage({
    type: "APPLY_PDF_HIGHLIGHTS",
    buttonText: "Surat Lamaran & Pernyataan",
    sourceUrl: "blob:https://verifikasi-sscasn.bkn.go.id/sl-1",
    docType: "surat_lamaran",
    annotatedBase64: Buffer.from("%PDF-1.4 test").toString("base64"),
    targetPage: 2,
    alertPages: [1, 2],
    highlightCount: 2,
    alertCount: 1,
  });
  assert.equal(hlRes.ok, true);
  await wait(180);
  assert.match(rightIframe.src, /annot-\d+#navpanes=0&page=999&view=FitH,9999$/);
  const asliBtn = overlay.querySelector('[data-verdok-sbs-hl="surat_lamaran:original"]');
  assert.equal(asliBtn.classList.contains("is-hidden"), false);

  // Jump button Hal 1 on right pane switches right iframe to page 1 and marks Hal 1 active
  const hal1Btn = overlay.querySelector('[data-verdok-sbs-jump="surat_lamaran:p1"]');
  const halLastBtn = overlay.querySelector('[data-verdok-sbs-jump="surat_lamaran:last"]');
  assert.equal(halLastBtn.classList.contains("is-active"), true);
  assert.equal(hal1Btn.classList.contains("is-active"), false);
  hal1Btn.click();
  await wait(80);
  assert.match(rightIframe.src, /annot-\d+#navpanes=0&page=1&view=FitH$/);
  assert.equal(hal1Btn.classList.contains("is-active"), true);
  assert.equal(halLastBtn.classList.contains("is-active"), false);

  // Clicking Asli toggles real highlight bar back to original URL while preserving current page (Hal 1)
  asliBtn.click();
  await wait(160);
  assert.equal(rightIframe.src, "blob:https://verifikasi-sscasn.bkn.go.id/sl-1#navpanes=0&page=1&view=FitH");

  // Checkbox change on real SSCASN card refreshes live overlay switch label
  sl.cb.checked = true;
  document.dispatchEvent("change", { target: sl.cb });
  await wait(90);
  assert.equal(overlay.querySelector('[data-verdok-sbs-switch-label="surat_lamaran"]').textContent, "Valid");

  // Escape inside an INPUT (e.g. Floating Inspector prodi check) does NOT dismiss overlay
  windowObj.dispatchKeydown("Escape", { tagName: "INPUT" });
  assert.ok(document.getElementById("verdok-sbs-overlay"));

  // Real viewers remain intact in DOM
  assert.ok(tr.getViewer().parentElement);
  assert.ok(sl.getViewer().parentElement);

  // Pressing Escape exits overlay for current applicant and restores body overflow
  windowObj.dispatchKeydown("Escape");
  assert.equal(document.getElementById("verdok-sbs-overlay"), null);
  assert.equal(body.style.overflow, "auto");
});

test("SLTA side-by-side auto-opens closed Transkrip and Surat Lamaran buttons", async () => {
  const { document, body, sendMessage } = makeSandbox({ storage: { sltaSideBySidePdf: false } });
  const { tr, sl } = buildSltaDetailDom(body, { openViewers: false });

  const res = await sendMessage({ type: "SET_SLTA_SIDE_BY_SIDE", enabled: true });
  assert.equal(res.ok, true);
  assert.equal(res.active, true);
  assert.equal(tr.btn.clicks, 0);
  assert.equal(sl.btn.clicks, 0);

  await wait(1150);
  assert.equal(tr.btn.clicks, 1);
  assert.equal(sl.btn.clicks, 1);

  const overlay = document.getElementById("verdok-sbs-overlay");
  assert.ok(overlay);
  const leftIframe = overlay.querySelector('[data-verdok-sbs-iframe="transkrip"]');
  const rightIframe = overlay.querySelector('[data-verdok-sbs-iframe="surat_lamaran"]');
  assert.equal(leftIframe.src, "blob:https://verifikasi-sscasn.bkn.go.id/tr-1#navpanes=0&page=1&view=Fit");
  assert.equal(rightIframe.src, "blob:https://verifikasi-sscasn.bkn.go.id/sl-1#navpanes=0&page=999&view=FitH,9999");
});

test("SLTA side-by-side skips non-SLTA (S-1 / Akreditasi) detail pages", async () => {
  const { document, body, sendMessage } = makeSandbox({ storage: { sltaSideBySidePdf: false } });
  buildSltaDetailDom(body, { openViewers: true, includeExtraDoc: true, jabatan: "Analis Hukum" });

  const res = await sendMessage({ type: "SET_SLTA_SIDE_BY_SIDE", enabled: true });
  assert.equal(res.ok, true);
  assert.equal(res.active, false);
  assert.equal(res.reason, "not_slta");
  assert.equal(document.getElementById("verdok-sbs-overlay"), null);
});

test("side-by-side 2-PDF mode activates for S-1 Umum with 2 docs and skips S-1 Khusus / D-III", async () => {
  const buildS1Dom = (body, { prodi = "S-1 ILMU HUKUM", jabatan = "Analis Hukum Ahli Pertama", jenisFormasi = "UMUM", openViewers = true } = {}) => {
    const addRow = (label, value) => {
      const row = new StubElement("tr");
      const k = new StubElement("td", { textContent: label });
      const v = new StubElement("td", { textContent: value });
      k.nextElementSibling = v;
      row.appendChild(k);
      row.appendChild(v);
      body.appendChild(row);
    };
    addRow("Nama Lengkap", "SITI RAHMAWATI");
    addRow("Jabatan", jabatan);
    addRow("Jenis Formasi", jenisFormasi);
    addRow("Pendidikan", prodi);
    body.innerText = `Nama Lengkap\nSITI RAHMAWATI\nNIK\n3201020202020002\nJabatan\n${jabatan}\nJenis Formasi\n${jenisFormasi}\nPendidikan\n${prodi}`;
    const mkCard = (label, src, checked = false) => {
      const card = new StubElement("div", { className: "doc-card" });
      const wrap = new StubElement("div", { className: "viewer-wrap" });
      const cb = new StubElement("input", { type: "checkbox", checked });
      let viewer = null;
      const btn = new StubElement("button", {
        innerText: label,
        onClick: () => {
          if (!viewer) {
            viewer = new StubElement("iframe", { src });
            wrap.appendChild(viewer);
          }
        },
      });
      card.appendChild(btn);
      card.appendChild(cb);
      if (openViewers) {
        viewer = new StubElement("iframe", { src });
        wrap.appendChild(viewer);
      }
      card.appendChild(wrap);
      body.appendChild(card);
      return { card, btn, cb };
    };
    const tr = mkCard("Transkrip Nilai", "blob:https://verifikasi-sscasn.bkn.go.id/s1-tr-1", true);
    const sl = mkCard("Surat Lamaran & Pernyataan", "blob:https://verifikasi-sscasn.bkn.go.id/s1-sl-1", true);
    return { tr, sl };
  };

  // 1) S-1 Umum with 2 docs -> ACTIVE with S1 title
  const { document, body, sendMessage } = makeSandbox({ storage: { sltaSideBySidePdf: false, autoPdfMagnifier: false } });
  buildS1Dom(body, { openViewers: false });
  const res = await sendMessage({ type: "SET_SLTA_SIDE_BY_SIDE", enabled: true });
  assert.equal(res.ok, true);
  assert.equal(res.active, true);
  assert.equal(res.jenjang, "S-1");
  const overlay = document.getElementById("verdok-sbs-overlay");
  assert.ok(overlay);
  assert.equal(overlay.querySelector('[data-verdok-sbs-title="1"]').textContent, "📑 Mode 2 PDF S1 Umum");
  assert.equal(overlay.querySelectorAll(".verdok-sbs-pane").length, 2);

  // Auto-open still fires for S-1 Umum
  await wait(1150);
  assert.equal(
    overlay.querySelector('[data-verdok-sbs-iframe="transkrip"]').src,
    "blob:https://verifikasi-sscasn.bkn.go.id/s1-tr-1#navpanes=0&page=1&view=Fit"
  );
  assert.equal(
    overlay.querySelector('[data-verdok-sbs-iframe="surat_lamaran"]').src,
    "blob:https://verifikasi-sscasn.bkn.go.id/s1-sl-1#navpanes=0&page=999&view=FitH,9999"
  );

  // 2) S-1 Formasi Khusus (Cum Laude / Disabilitas / OAP) even with 2 buttons -> SKIPPED
  for (const jenisFormasi of ["LULUSAN TERBAIK (CUM LAUDE)", "PENYANDANG DISABILITAS", "ORANG ASLI PAPUA"]) {
    const s = makeSandbox({ storage: { sltaSideBySidePdf: false } });
    buildS1Dom(s.body, { jenisFormasi, openViewers: true });
    const r = await s.sendMessage({ type: "SET_SLTA_SIDE_BY_SIDE", enabled: true });
    assert.equal(r.ok, true);
    assert.equal(r.active, false, `expected skip for S-1 formasi ${jenisFormasi}`);
    assert.equal(r.reason, "not_slta");
    assert.equal(s.document.getElementById("verdok-sbs-overlay"), null);
  }

  // 3) D-III -> still SKIPPED
  const d3 = makeSandbox({ storage: { sltaSideBySidePdf: false } });
  buildS1Dom(d3.body, { prodi: "D-III TEKNIK INFORMATIKA", jabatan: "Pengolah Data dan Informasi", jenisFormasi: "UMUM" });
  const rD3 = await d3.sendMessage({ type: "SET_SLTA_SIDE_BY_SIDE", enabled: true });
  assert.equal(rD3.active, false);
  assert.equal(rD3.reason, "not_slta");
});

test("SLTA side-by-side skips Supervisor detail pages and respects auto-magnifier deferral", async () => {
  const { document, body, sendMessage } = makeSandbox({
    url: "https://verifikasi-sscasn.bkn.go.id/portal/verification/Supervisor/123/detail/456",
    storage: { sltaSideBySidePdf: true, autoPdfMagnifier: true },
  });
  buildSltaDetailDom(body, { openViewers: true });
  await wait(120);
  assert.ok(document.getElementById("verdok-sbs-overlay"));

  const res = await sendMessage({ type: "SET_SLTA_SIDE_BY_SIDE", enabled: true });
  assert.equal(res.ok, true);
  assert.equal(res.active, true);
  assert.ok(document.getElementById("verdok-sbs-overlay"));
});

test("SLTA side-by-side detects Supervisor table rows using <a class='btn'>Lihat</a> links before early return", () => {
  const src = fs.readFileSync(path.join(path.dirname(new URL(import.meta.url).pathname), "content.js"), "utf8");
  const getBtnsIdx = src.indexOf("function getSltaSbsDocButtons()");
  const getInfoIdx = src.indexOf("function getSltaSbsApplicantInfo()");
  assert.ok(getBtnsIdx > 0 && getInfoIdx > getBtnsIdx);
  const fnBody = src.slice(getBtnsIdx, getInfoIdx);
  assert.match(fnBody, /table tbody tr/);
  const trIdx = fnBody.indexOf("table tbody tr");
  const trSection = fnBody.slice(trIdx);
  assert.ok(
    trSection.indexOf("Transkrip\\s+nilai") < trSection.indexOf("Akreditasi|Disabilitas"),
    "Must classify Transkrip row before checking extra-doc keywords (Transkrip description mentions 'akreditasi')"
  );
  assert.ok(
    trSection.indexOf("Surat\\s+Lamaran") < trSection.indexOf("Akreditasi|Disabilitas"),
    "Must classify Surat Lamaran row before checking extra-doc keywords"
  );
  const infoBody = src.slice(getInfoIdx, src.indexOf("function findRealViewerForSbsKind("));
  assert.match(infoBody, /eligible:\s*false/);
});

test("SLTA side-by-side natively enables magnifier on both panes, skips hidden background viewers, supports +/- zoom, and cleans up on Esc / toggle OFF", async () => {
  let renderCalls = 0;
  const { document, body, windowObj, sendMessage } = makeSandbox({
    storage: { sltaSideBySidePdf: false, autoPdfMagnifier: true },
    runtimeSendMessage: async (msg) => {
      if (msg?.type === "RENDER_PDF_PAGES") {
        renderCalls += 1;
        return {
          ok: true,
          page_count: 2,
          rendered_count: 2,
          truncated: false,
          pages: [
            { page: 1, width: 800, height: 1100, mime: "image/jpeg", base64: "AAAA" },
            { page: 2, width: 800, height: 1100, mime: "image/jpeg", base64: "BBBB" },
          ],
        };
      }
      return { ok: true };
    },
  });
  const { tr, sl } = buildSltaDetailDom(body, { openViewers: true });

  const onRes = await sendMessage({ type: "SET_SLTA_SIDE_BY_SIDE", enabled: true });
  assert.equal(onRes.ok, true);
  assert.equal(onRes.active, true);

  await wait(160);
  const overlay = document.getElementById("verdok-sbs-overlay");
  assert.ok(overlay);
  assert.equal(renderCalls, 2, "must render magnifier only for the 2 overlay panes, not hidden background viewers");

  const leftPane = overlay.querySelector('[data-verdok-sbs-pane="transkrip"]');
  const rightPane = overlay.querySelector('[data-verdok-sbs-pane="surat_lamaran"]');
  const leftStage = leftPane.querySelector(".verdok-mag-stage");
  const rightStage = rightPane.querySelector(".verdok-mag-stage");
  assert.ok(leftStage, "left transkrip pane should have magnifier stage");
  assert.ok(rightStage, "right lamaran pane should have magnifier stage");
  assert.equal(tr.card.querySelector(".verdok-mag-stage"), null, "hidden background transkrip must not mount duplicate stage");
  assert.equal(sl.card.querySelector(".verdok-mag-stage"), null, "hidden background lamaran must not mount duplicate stage");

  // Zoom control buttons exist in both pane headers
  const leftToggle = leftPane.querySelector('[data-verdok-mag-toggle="1"]');
  const rightToggle = rightPane.querySelector('[data-verdok-mag-toggle="1"]');
  assert.ok(leftToggle && rightToggle);
  assert.equal(leftToggle.classList.contains("is-active"), true);
  assert.equal(rightToggle.classList.contains("is-active"), true);

  // Toggling Zoom OFF on left pane removes its stage and reveals left iframe
  leftToggle.click();
  await wait(40);
  assert.equal(leftPane.querySelector(".verdok-mag-stage"), null);
  assert.equal(leftPane.querySelector('[data-verdok-sbs-iframe="transkrip"]').classList.contains("verdok-mag-iframe-hidden"), false);

  // Toggling SET_AUTO_PDF_MAGNIFIER OFF closes right pane stage; ON re-opens both
  await sendMessage({ type: "SET_AUTO_PDF_MAGNIFIER", enabled: false });
  await wait(40);
  assert.equal(rightPane.querySelector(".verdok-mag-stage"), null);
  await sendMessage({ type: "SET_AUTO_PDF_MAGNIFIER", enabled: true });
  await wait(120);
  assert.ok(leftPane.querySelector(".verdok-mag-stage"));
  assert.ok(rightPane.querySelector(".verdok-mag-stage"));

  // Pressing + zooms active overlay magnifier; Escape still exits the 2-PDF overlay cleanly
  windowObj.dispatchKeydown("+");
  assert.equal(rightPane.querySelector('[data-verdok-mag-zoom="3"]').classList.contains("is-active"), true);
  windowObj.dispatchKeydown("Escape");
  assert.equal(document.getElementById("verdok-sbs-overlay"), null);
  assert.equal(body.style.overflow, "auto");
});

test("SLTA side-by-side docks Floating Inspector as 3rd column on the right with toggle and undocks on minimize/exit", async () => {
  const { document, body, windowObj, sendMessage } = makeSandbox({
    storage: { sltaSideBySidePdf: false, autoPdfMagnifier: false },
  });
  buildSltaDetailDom(body, { openViewers: true });

  await sendMessage({ type: "SET_SLTA_SIDE_BY_SIDE", enabled: true });
  const overlay = document.getElementById("verdok-sbs-overlay");
  assert.ok(overlay);
  assert.equal(overlay.classList.contains("has-inspector-dock"), false);

  // Populate Floating Inspector -> automatically docks as 3rd column
  await sendMessage({
    type: "UPDATE_FLOATING_INSPECTOR",
    applicantKey: "3201010101010001",
    applicantNama: "BUDI SANTOSO",
    jenjang: "SLTA",
    docs: {
      transkrip: {
        docType: "transkrip_slta",
        findings: [{ status: "OK", title: "Cap stempel", detail: "Terbaca jelas" }],
      },
    },
  });

  const fiCard = document.getElementById("verdok-pdf-inspector");
  assert.ok(fiCard, "floating inspector should be rendered");
  assert.equal(fiCard.classList.contains("is-sbs-docked"), true);
  assert.equal(overlay.classList.contains("has-inspector-dock"), true);
  const toggleBtn = overlay.querySelector('[data-verdok-sbs-inspector="1"]');
  assert.equal(toggleBtn.classList.contains("is-active"), true);
  assert.equal(toggleBtn.textContent, "📋 Tutup Ringkasan");

  // Topbar toggle closes inspector and restores full 2-PDF width
  toggleBtn.click();
  assert.equal(document.getElementById("verdok-pdf-inspector"), null);
  assert.equal(overlay.classList.contains("has-inspector-dock"), false);
  assert.equal(toggleBtn.textContent, "📋 Ringkasan");

  // Topbar toggle re-opens & re-docks
  toggleBtn.click();
  const reopened = document.getElementById("verdok-pdf-inspector");
  assert.ok(reopened);
  assert.equal(reopened.classList.contains("is-sbs-docked"), true);
  assert.equal(overlay.classList.contains("has-inspector-dock"), true);

  // Minimizing undocks so 2 PDFs expand back to full width
  const minBtn = reopened.querySelector('[data-verdok-fi-action="toggle-minimize"]');
  minBtn.click();
  const minimized = document.getElementById("verdok-pdf-inspector");
  assert.equal(minimized.classList.contains("is-minimized"), true);
  assert.equal(minimized.classList.contains("is-sbs-docked"), false);
  assert.equal(overlay.classList.contains("has-inspector-dock"), false);

  // Re-dock via toggle, then exit 2-PDF mode -> inspector returns to normal floating card
  toggleBtn.click();
  assert.equal(document.getElementById("verdok-pdf-inspector").classList.contains("is-sbs-docked"), true);
  windowObj.dispatchKeydown("Escape");
  assert.equal(document.getElementById("verdok-sbs-overlay"), null);
  assert.equal(document.getElementById("verdok-pdf-inspector").classList.contains("is-sbs-docked"), false);
});

test("SLTA side-by-side has full normal-mode parity: Alasan Tidak Valid dropdown, 2-way Keterangan TMS textarea, Simpan Draf & Submit Verifikasi", async () => {
  const { sandbox, document, body, sendMessage } = makeSandbox({
    storage: { sltaSideBySidePdf: false, autoPdfMagnifier: false },
  });
  sandbox.window.HTMLTextAreaElement = { prototype: {} };
  sandbox.Event = class {
    constructor(type, opts = {}) {
      this.type = type;
      this.bubbles = Boolean(opts.bubbles);
    }
  };
  const { tr, sl } = buildSltaDetailDom(body, { openViewers: true });

  // Add real SSCASN native <select> inside Surat Lamaran card
  const realSelect = new StubElement("select");
  realSelect.value = "";
  realSelect.selectedIndex = 0;
  realSelect.options = [
    { value: "", text: "— Pilih Alasan —" },
    { value: "2g", text: "Format Surat Lamaran tidak sesuai" },
    { value: "2m", text: "Meterai tidak terlihat/tidak sah" },
  ];
  sl.card.appendChild(realSelect);

  // Add real SSCASN TMS <textarea> + Simpan Draf + Submit Verifikasi buttons
  const realTa = new StubElement("textarea");
  realTa.value = "";
  body.appendChild(realTa);
  const realDraftBtn = new StubElement("button", { innerText: "SIMPAN DRAF" });
  const realSubmitBtn = new StubElement("button", { innerText: "SUBMIT VERIFIKASI" });
  body.appendChild(realDraftBtn);
  body.appendChild(realSubmitBtn);

  // Start with both valid -> dropdown & textarea hidden
  sl.cb.checked = true;
  await sendMessage({ type: "SET_SLTA_SIDE_BY_SIDE", enabled: true });
  const overlay = document.getElementById("verdok-sbs-overlay");
  assert.ok(overlay);

  const trTmsRow = overlay.querySelector('[data-verdok-sbs-tms-row="transkrip"]');
  const slTmsRow = overlay.querySelector('[data-verdok-sbs-tms-row="surat_lamaran"]');
  const taWrap = overlay.querySelector('[data-verdok-sbs-ta-wrap="1"]');
  const summaryPill = overlay.querySelector('[data-verdok-sbs-summary-pill="1"]');
  assert.equal(trTmsRow.classList.contains("is-hidden"), true);
  assert.equal(slTmsRow.classList.contains("is-hidden"), true);
  assert.equal(taWrap.classList.contains("is-hidden"), true);
  assert.equal(summaryPill.textContent, "✓ 2 Dokumen Valid (MS)");

  // Switch Surat Lamaran to Tidak Valid -> dropdown & textarea appear immediately
  overlay.querySelector('[data-verdok-sbs-switch="surat_lamaran"]').click();
  await wait(120);
  assert.equal(sl.cb.checked, false);
  assert.equal(trTmsRow.classList.contains("is-hidden"), true);
  assert.equal(slTmsRow.classList.contains("is-hidden"), false);
  assert.equal(taWrap.classList.contains("is-hidden"), false);
  assert.equal(summaryPill.textContent, "⚠ Ada Dokumen Tidak Valid (TMS)");

  // Picking Alasan Tidak Valid in overlay updates real SSCASN <select>
  const overlaySelect = overlay.querySelector('[data-verdok-sbs-select="surat_lamaran"]');
  assert.equal(overlaySelect.children.length, 3);
  overlaySelect.value = "2m";
  overlaySelect.dispatchEvent({ type: "change" });
  await wait(50);
  assert.equal(realSelect.value, "2m");

  // Typing in overlay TMS textarea syncs straight to real SSCASN textarea
  const overlayTa = overlay.querySelector('[data-verdok-sbs-textarea="1"]');
  overlayTa.value = "e-Meterai tidak terbaca";
  overlayTa.dispatchEvent({ type: "input" });
  assert.equal(realTa.value, "e-Meterai tidak terbaca");

  // FILL_TMS_TEXTAREA (from Floating Inspector Copy/Append) writes to REAL textarea and mirrors back to overlay
  const fillRes = await sendMessage({ type: "FILL_TMS_TEXTAREA", text: "TTD belum ada", append: true, scroll: false });
  assert.equal(fillRes.ok, true);
  assert.equal(realTa.value, "e-Meterai tidak terbaca\nTTD belum ada");
  await wait(60);
  assert.equal(overlayTa.value, "e-Meterai tidak terbaca\nTTD belum ada");

  // Simpan Draf & Submit Verifikasi proxy to real SSCASN buttons and keep 2-PDF overlay open
  overlay.querySelector('[data-verdok-sbs-draft="1"]').click();
  assert.equal(realDraftBtn.clicks, 1);
  overlay.querySelector('[data-verdok-sbs-submit="1"]').click();
  assert.equal(realSubmitBtn.clicks, 1);
  await wait(80);
  assert.ok(document.getElementById("verdok-sbs-overlay"), "2-PDF overlay must stay open after clicking Submit Verifikasi");
  assert.equal(tr.cb.checked, true);
});

test("SLTA side-by-side stays open when loading/closing Angular mat-select options (synthetic Escape) and caches options", async () => {
  const { sandbox, document, body, windowObj, sendMessage } = makeSandbox({
    storage: { sltaSideBySidePdf: false, autoPdfMagnifier: false },
  });
  sandbox.KeyboardEvent = class {
    constructor(type, opts = {}) {
      this.type = type;
      this.key = opts.key || "";
      this.bubbles = Boolean(opts.bubbles);
      this.isTrusted = false;
    }
  };
  const { sl } = buildSltaDetailDom(body, { openViewers: true });
  const slMat = new StubElement("mat-select", { id: "mat-select-sl", role: "combobox" });
  const slMatVal = new StubElement("span", { className: "mat-select-value-text", innerText: "Pilih Alasan" });
  slMat.appendChild(slMatVal);
  sl.card.appendChild(slMat);

  const cdkPane = new StubElement("div", { className: "cdk-overlay-pane", id: "mat-select-sl-panel" });
  const opt1 = new StubElement("mat-option", { role: "option", textContent: "Meterai tidak terlihat" });
  const opt2 = new StubElement("mat-option", { role: "option", textContent: "Format tidak sesuai" });
  cdkPane.appendChild(opt1);
  cdkPane.appendChild(opt2);
  let matClicks = 0;
  slMat.onClick = () => {
    matClicks += 1;
    if (!body.contains(cdkPane)) body.appendChild(cdkPane);
  };
  const origDocDispatch = document.dispatchEvent;
  document.dispatchEvent = (ev) => {
    origDocDispatch(ev);
    if (ev?.bubbles && ev?.type === "keydown") {
      windowObj.dispatchKeydown(ev.key, ev.target || null);
    }
  };
  cdkPane.addEventListener("keydown", (ev) => {
    if (ev?.key === "Escape") cdkPane.remove();
  });

  await sendMessage({ type: "SET_SLTA_SIDE_BY_SIDE", enabled: true });
  const overlay = document.getElementById("verdok-sbs-overlay");
  assert.ok(overlay);
  const slOverlaySelect = overlay.querySelector('[data-verdok-sbs-select="surat_lamaran"]');

  // Options preload automatically (silent prefetch) so 1st click already has ALL options!
  await wait(160);
  assert.ok(document.getElementById("verdok-sbs-overlay"), "2-PDF overlay must NOT close when mat-select options auto-preload");
  assert.equal(body.classList.contains("verdok-sbs-prefetching-select"), false, "prefetch hiding class must be cleaned up");
  assert.equal(matClicks, 1);
  assert.equal(slOverlaySelect.children.length, 3); // placeholder + 2 options
  assert.equal(slOverlaySelect.value, "", "placeholder 'Pilih Alasan' must match synthetic value '' and never render blank");

  // Focusing again uses cached options without re-opening real <mat-select>
  slOverlaySelect.dispatchEvent({ type: "focus" });
  await wait(60);
  assert.equal(matClicks, 1, "cached options must skip re-opening <mat-select>");

  // Real Escape while .cdk-overlay-pane is visible does NOT close 2-PDF overlay
  body.appendChild(cdkPane);
  windowObj.dispatchKeydown("Escape");
  assert.ok(document.getElementById("verdok-sbs-overlay"), "Escape while CDK popup is open must NOT close 2-PDF overlay");
  cdkPane.remove();

  // Choosing option in overlay selects it on real <mat-select> and keeps 2-PDF overlay open
  slOverlaySelect.value = "Meterai tidak terlihat";
  slOverlaySelect.dispatchEvent({ type: "change" });
  await wait(120);
  assert.equal(opt1.clicks, 1);
  assert.ok(document.getElementById("verdok-sbs-overlay"));

  // Also verify 'Pilih Alasan' (no dashes) maps cleanly to '-- Pilih Alasan --' option without duplicating or going blank
  const { sandbox: s2, document: d2, body: b2, sendMessage: sm2 } = makeSandbox({
    storage: { sltaSideBySidePdf: false, autoPdfMagnifier: false },
  });
  s2.KeyboardEvent = sandbox.KeyboardEvent;
  const { tr: tr2 } = buildSltaDetailDom(b2, { openViewers: true });
  tr2.cb.checked = false;
  const trMat = new StubElement("mat-select", { id: "mat-select-tr", role: "combobox" });
  const trMatVal = new StubElement("span", { className: "mat-select-value-text", innerText: "Pilih Alasan" });
  trMat.appendChild(trMatVal);
  tr2.card.appendChild(trMat);
  const trPane = new StubElement("div", { className: "cdk-overlay-pane", id: "mat-select-tr-panel" });
  trPane.appendChild(new StubElement("mat-option", { role: "option", textContent: "-- Pilih Alasan --" }));
  trPane.appendChild(new StubElement("mat-option", { role: "option", textContent: "Dokumen tidak asli atau fotocopian" }));
  trPane.appendChild(new StubElement("mat-option", { role: "option", textContent: "Transkrip Nilai tidak memenuhi persyaratan" }));
  trMat.onClick = () => {
    if (!b2.contains(trPane)) b2.appendChild(trPane);
  };
  trPane.addEventListener("keydown", (ev) => {
    if (ev?.key === "Escape") trPane.remove();
  });
  await sm2({ type: "SET_SLTA_SIDE_BY_SIDE", enabled: true });
  await wait(160);
  const trOverlaySel = d2.getElementById("verdok-sbs-overlay").querySelector('[data-verdok-sbs-select="transkrip"]');
  assert.equal(trOverlaySel.children.length, 3, "must NOT add duplicate 'Pilih Alasan' above '-- Pilih Alasan --'");
  assert.equal(trOverlaySel.value, "-- Pilih Alasan --", "must select '-- Pilih Alasan --' instead of blank value");
});

test("SLTA side-by-side keeps Age/TMS alert banner and live action/SSCASN toasts visible", async () => {
  const { sandbox, document, body, sendMessage } = makeSandbox({
    storage: { sltaSideBySidePdf: false, autoPdfMagnifier: false },
  });
  const { sl } = buildSltaDetailDom(body, { openViewers: true });
  const realDraftBtn = new StubElement("button", { innerText: "SIMPAN DRAF" });
  body.appendChild(realDraftBtn);

  await sendMessage({ type: "SET_SLTA_SIDE_BY_SIDE", enabled: true });
  const overlay = document.getElementById("verdok-sbs-overlay");
  assert.ok(overlay);

  const alertStrip = overlay.querySelector('[data-verdok-sbs-alert="1"]');
  const toastStack = overlay.querySelector('[data-verdok-sbs-toast-stack="1"]');
  assert.ok(alertStrip && toastStack);
  assert.equal(alertStrip.classList.contains("is-hidden"), true);

  // Trigger real Age/TMS Guard banner via SET_PAGE_TMS_GUARD_CONTEXT -> mirrors into alert strip
  await sendMessage({
    type: "SET_PAGE_TMS_GUARD_CONTEXT",
    applicantKey: "3201010101010001",
    jenjang: "SLTA",
    source: "surat_lamaran",
    tmsItems: [
      {
        key: "lamaran|2g",
        tmsId: "2g",
        title: "Format tidak sesuai",
        cardKind: "surat_lamaran",
        targetKind: "surat_lamaran",
      },
    ],
  });
  await wait(60);
  assert.equal(alertStrip.classList.contains("is-hidden"), false, "alert strip must appear when guard banner is active");
  assert.match(alertStrip.innerHTML || alertStrip.textContent, /TAHAN!/);

  // Action feedback toast appears when toggling switch and clicking Simpan Draf
  overlay.querySelector('[data-verdok-sbs-switch="surat_lamaran"]').click();
  await wait(120);
  assert.ok(
    toastStack.children.some((t) => /Surat Lamaran diset Valid/i.test(t.textContent)),
    "toggle switch must emit toast feedback"
  );
  overlay.querySelector('[data-verdok-sbs-draft="1"]').click();
  assert.ok(
    toastStack.children.some((t) => /Simpan Draf/i.test(t.textContent)),
    "Simpan Draf must emit toast feedback"
  );

  // External SSCASN alert/toast inserted into page DOM gets mirrored into overlay toast stack
  const extToast = new StubElement("div", {
    className: "toast-success",
    role: "alert",
    innerText: "Berhasil menyimpan draf verifikasi",
  });
  body.appendChild(extToast);
  for (const obs of sandbox.MutationObserver.instances) {
    obs.cb([{ type: "childList", target: body, addedNodes: [extToast] }]);
  }
  assert.ok(
    toastStack.children.some((t) => /Berhasil menyimpan draf verifikasi/i.test(t.textContent)),
    "external SSCASN toast must mirror into 2-PDF toast stack"
  );

  // Clearing guard context hides alert strip again
  await sendMessage({
    type: "SET_PAGE_TMS_GUARD_CONTEXT",
    applicantKey: "3201010101010001",
    jenjang: "SLTA",
    source: "surat_lamaran",
    tmsItems: [],
  });
  await wait(60);
  assert.equal(alertStrip.classList.contains("is-hidden"), true);
  assert.equal(sl.cb.checked, true);
});

test("SLTA side-by-side hides & closes raw mat-select overlay panels (incl. fixed backdrop) without disturbing dialogs", async () => {
  const { sandbox, document, body, sendMessage } = makeSandbox({
    storage: { sltaSideBySidePdf: false, autoPdfMagnifier: false },
  });
  const keyEvents = [];
  sandbox.KeyboardEvent = class {
    constructor(type, opts = {}) {
      this.type = type;
      this.key = opts.key || "";
      this.code = opts.code || "";
      this.keyCode = opts.keyCode || 0;
      this.which = opts.which || 0;
      this.bubbles = Boolean(opts.bubbles);
      this.cancelable = Boolean(opts.cancelable);
      this.isTrusted = false;
    }
  };
  sandbox.window.getComputedStyle = (el) => {
    if (el?.classList?.contains?.("cdk-overlay-backdrop")) {
      return { position: "fixed", display: "block", visibility: "visible" };
    }
    return { position: "static", display: "block", visibility: "visible" };
  };

  buildSltaDetailDom(body, { openViewers: true });

  // Simulate a stale open Angular Material <mat-select> panel with a position: fixed transparent backdrop
  const cdkContainer = new StubElement("div", { className: "cdk-overlay-container" });
  const backdrop = new StubElement("div", {
    className: "cdk-overlay-backdrop cdk-overlay-transparent-backdrop",
  });
  Object.defineProperty(backdrop, "offsetParent", { get: () => null, configurable: true });
  const cdkPane = new StubElement("div", { className: "cdk-overlay-pane" });
  cdkPane.previousElementSibling = backdrop;
  const selectPanel = new StubElement("div", {
    className: "mat-select-panel",
    role: "listbox",
  });
  selectPanel.appendChild(new StubElement("mat-option", { role: "option", textContent: "-- Pilih Alasan --" }));
  cdkPane.appendChild(selectPanel);
  cdkContainer.appendChild(backdrop);
  cdkContainer.appendChild(cdkPane);
  body.appendChild(cdkContainer);

  selectPanel.addEventListener("keydown", (ev) => {
    keyEvents.push(ev);
  });
  backdrop.onClick = () => {
    cdkPane.remove();
    backdrop.remove();
  };

  await sendMessage({ type: "SET_SLTA_SIDE_BY_SIDE", enabled: true });

  // 1) Injected CSS must hide raw mat-select panels & transparent backdrops inside Mode 2 PDF (unless a dialog is open)
  const styleEl = document.getElementById("verdok-copilot-styles");
  assert.ok(styleEl, "style element must be injected");
  assert.match(
    styleEl.textContent,
    /body\.verdok-sbs-open\s+\.cdk-overlay-container:not\(:has\([^)]*mat-dialog-container[^)]*\)\)\s+\.cdk-overlay-pane:has\(\.mat-select-panel/,
    "CSS must hide raw mat-select-panel overlays when Mode 2 PDF is open and no dialog is open"
  );
  assert.match(
    styleEl.textContent,
    /\.cdk-overlay-backdrop\.cdk-overlay-transparent-backdrop/,
    "CSS must suppress transparent mat-select backdrops when Mode 2 PDF is open"
  );

  // 2) Stale mat-select panel must be closed with Escape (keyCode 27) AND fixed backdrop click
  assert.ok(keyEvents.length >= 1, "Escape event must be dispatched to stale select panel");
  assert.equal(keyEvents[0].key, "Escape");
  assert.equal(keyEvents[0].keyCode, 27);
  assert.equal(keyEvents[0].which, 27);
  assert.equal(backdrop.clicks, 1, "position: fixed transparent backdrop must be clicked even though offsetParent is null");
  assert.equal(body.querySelector(".mat-select-panel"), null, "stale mat-select-panel must be removed");

  // 3) Dark backdrop + mat-dialog-container must NOT be closed when opening Mode 2 PDF
  await sendMessage({ type: "SET_SLTA_SIDE_BY_SIDE", enabled: false });
  const darkBackdrop = new StubElement("div", {
    className: "cdk-overlay-backdrop cdk-overlay-dark-backdrop",
  });
  Object.defineProperty(darkBackdrop, "offsetParent", { get: () => null, configurable: true });
  const dialogPane = new StubElement("div", { className: "cdk-overlay-pane" });
  dialogPane.previousElementSibling = darkBackdrop;
  const dialogBox = new StubElement("div", { className: "mat-dialog-container", role: "dialog" });
  dialogPane.appendChild(dialogBox);
  cdkContainer.appendChild(darkBackdrop);
  cdkContainer.appendChild(dialogPane);
  let darkClicks = 0;
  darkBackdrop.onClick = () => { darkClicks += 1; };

  await sendMessage({ type: "SET_SLTA_SIDE_BY_SIDE", enabled: true });
  assert.equal(darkClicks, 0, "dark dialog backdrop must never be clicked when entering Mode 2 PDF");
  assert.ok(body.querySelector(".mat-dialog-container"), "open mat-dialog-container must remain intact");
});

test("Mode 2 PDF restarts in-flight auto-magnifier when highlights arrive during initial load", async () => {
  const annotPdfB64 = Buffer.from("%PDF-1.4 ANNOT_SBS").toString("base64");
  let resolveFirstTr = null;
  let trOrigCalls = 0;
  const { document, body, sendMessage } = makeSandbox({
    storage: { sltaSideBySidePdf: false, autoPdfMagnifier: true },
    runtimeSendMessage: async (msg) => {
      if (msg?.type === "RENDER_PDF_PAGES") {
        if (msg.base64 === annotPdfB64) {
          return {
            ok: true,
            page_count: 1,
            rendered_count: 1,
            truncated: false,
            pages: [{ page: 1, width: 800, height: 1100, mime: "image/jpeg", base64: "QU5OT1Q=" }],
          };
        }
        trOrigCalls += 1;
        if (trOrigCalls === 1) {
          return new Promise((resolve) => {
            resolveFirstTr = () =>
              resolve({
                ok: true,
                page_count: 1,
                rendered_count: 1,
                truncated: false,
                pages: [{ page: 1, width: 800, height: 1100, mime: "image/jpeg", base64: "T1JJRw==" }],
              });
          });
        }
        return {
          ok: true,
          page_count: 1,
          rendered_count: 1,
          truncated: false,
          pages: [{ page: 1, width: 800, height: 1100, mime: "image/jpeg", base64: "U0w=" }],
        };
      }
      return { ok: true };
    },
  });
  buildSltaDetailDom(body, { openViewers: true });
  await sendMessage({ type: "SET_SLTA_SIDE_BY_SIDE", enabled: true });
  await wait(80);
  assert.ok(resolveFirstTr, "first pane magnifier render must be in-flight before highlight arrives");

  // Highlight finishes for Transkrip while initial magnifier load is STILL in-flight (state.url === "")
  const hlRes = await sendMessage({
    type: "APPLY_PDF_HIGHLIGHTS",
    buttonText: "Transkrip / Daftar Nilai",
    sourceUrl: "blob:https://verifikasi-sscasn.bkn.go.id/tr-1",
    docType: "transkrip",
    annotatedBase64: annotPdfB64,
    targetPage: 1,
    alertPages: [],
    highlightCount: 1,
    alertCount: 0,
  });
  assert.equal(hlRes.ok, true);
  await wait(120);
  // Resolve stale first request AFTER highlight restarted magnifier
  resolveFirstTr();
  await wait(80);

  const overlay = document.getElementById("verdok-sbs-overlay");
  assert.ok(overlay, "Mode 2 PDF overlay must remain open");
  const leftPane = overlay.querySelector('[data-verdok-sbs-pane="transkrip"]');
  const img = leftPane.querySelector(".verdok-mag-page-img");
  assert.ok(img, "left pane must render magnifier page image");
  assert.equal(img.src, "data:image/jpeg;base64,QU5OT1Q=", "in-flight load must restart onto annotated PDF instead of showing stale original");
  assert.equal(leftPane.querySelector('[data-verdok-mag-toggle="1"]')?.textContent, "✕ Zoom");
});

test("keyboard shortcuts S (Submit Verifikasi) and F (Konfirm Setuju) work in Mode 2 PDF and normal detail mode with safety guards", async () => {
  const { document, body, windowObj, sendMessage } = makeSandbox({
    storage: { sltaSideBySidePdf: false, autoPdfMagnifier: false },
  });
  buildSltaDetailDom(body, { openViewers: true });
  const realSubmitBtn = new StubElement("button", { innerText: "SUBMIT VERIFIKASI" });
  body.appendChild(realSubmitBtn);

  // 1) Normal detail mode: pressing S clicks real Submit Verifikasi
  windowObj.dispatchKeydown("s");
  assert.equal(realSubmitBtn.clicks, 1, "lowercase s must trigger Submit Verifikasi in normal mode");
  windowObj.dispatchKeydown("S");
  assert.equal(realSubmitBtn.clicks, 2, "uppercase S must trigger Submit Verifikasi in normal mode");

  // 2) Typing in editable targets must NOT trigger S
  windowObj.dispatchKeydown("s", { tagName: "TEXTAREA" });
  windowObj.dispatchKeydown("s", { tagName: "INPUT" });
  windowObj.dispatchKeydown("s", { tagName: "SELECT" });
  windowObj.dispatchKeydown("s", { tagName: "DIV", isContentEditable: true });
  assert.equal(realSubmitBtn.clicks, 2, "S inside editable inputs must be ignored");

  // 3) Mode 2 PDF overlay shows "(S)" label and toast when pressing S
  await sendMessage({ type: "SET_SLTA_SIDE_BY_SIDE", enabled: true });
  const overlay = document.getElementById("verdok-sbs-overlay");
  assert.ok(overlay);
  const sbsSubmitBtn = overlay.querySelector('[data-verdok-sbs-submit="1"]');
  assert.equal(sbsSubmitBtn.textContent, "Submit Verifikasi (S)");
  windowObj.dispatchKeydown("s");
  assert.equal(realSubmitBtn.clicks, 3, "S must trigger Submit Verifikasi while Mode 2 PDF overlay is open");
  const toastStack = overlay.querySelector('[data-verdok-sbs-toast-stack="1"]');
  assert.ok(
    toastStack.children.some((t) => /Submit Verifikasi.*\(S\)/i.test(t.textContent)),
    "pressing S in Mode 2 PDF must emit feedback toast"
  );

  // 4) When Konfirmasi Setuju modal is open, S is blocked and F clicks KONFIRM SETUJU (not BATAL)
  const modal = new StubElement("div", { className: "modal show", role: "dialog" });
  const batalBtn = new StubElement("button", { innerText: "BATAL" });
  const confirmBtn = new StubElement("button", { innerText: "KONFIRM SETUJU" });
  modal.appendChild(batalBtn);
  modal.appendChild(confirmBtn);
  body.appendChild(modal);

  windowObj.dispatchKeydown("s");
  assert.equal(realSubmitBtn.clicks, 3, "S must be ignored while Konfirmasi Setuju modal is open");

  // F inside textarea is ignored
  windowObj.dispatchKeydown("f", { tagName: "TEXTAREA" });
  assert.equal(confirmBtn.clicks, 0, "F inside textarea must be ignored");

  // Pressing F clicks KONFIRM SETUJU and keeps overlay open
  windowObj.dispatchKeydown("f");
  assert.equal(batalBtn.clicks, 0, "F must never click BATAL");
  assert.equal(confirmBtn.clicks, 1, "F must click KONFIRM SETUJU");
  assert.ok(
    toastStack.children.some((t) => /KONFIRM SETUJU.*\(F\)/i.test(t.textContent)),
    "pressing F in Mode 2 PDF must emit feedback toast"
  );

  // 5) Age Guard modal blocks both S and F
  modal.remove();
  const standaloneConfirmBtn = new StubElement("button", { innerText: "KONFIRM SETUJU" });
  body.appendChild(standaloneConfirmBtn);
  const ageGuardModal = new StubElement("div", { id: "verdok-age-guard-modal", role: "dialog" });
  body.appendChild(ageGuardModal);
  windowObj.dispatchKeydown("s");
  windowObj.dispatchKeydown("f");
  assert.equal(realSubmitBtn.clicks, 3, "S must be blocked when Age Guard modal is open");
  assert.equal(standaloneConfirmBtn.clicks, 0, "F must be blocked when Age Guard modal is open");

  // 6) Standalone KONFIRM SETUJU button (custom modal wrapper without role="dialog") still works with F and blocks S
  ageGuardModal.remove();
  windowObj.dispatchKeydown("s");
  assert.equal(realSubmitBtn.clicks, 3, "S must be blocked while visible KONFIRM SETUJU button is present");
  windowObj.dispatchKeydown("F");
  assert.equal(standaloneConfirmBtn.clicks, 1, "F must click visible standalone KONFIRM SETUJU button");

  // 7) Non-detail list URLs ignore S
  standaloneConfirmBtn.remove();
  windowObj.location.href = "https://verifikasi-sscasn.bkn.go.id/portal/verification/verifikator/12345";
  windowObj.dispatchKeydown("s");
  assert.equal(realSubmitBtn.clicks, 3, "S must be ignored on non-detail list URLs");
});

test("keyboard shortcuts 1 (Transkrip) and 2 (Surat Lamaran) toggle Valid/Tidak Valid with keycap badges and guards", async () => {
  const { document, body, windowObj, sendMessage } = makeSandbox({
    storage: { sltaSideBySidePdf: false, autoPdfMagnifier: false },
  });
  const { tr, sl } = buildSltaDetailDom(body, { openViewers: true });
  tr.cb.checked = true;
  sl.cb.checked = false;

  // 1) Works in normal detail mode before Mode 2 PDF overlay opens
  windowObj.dispatchKeydown("1");
  await wait(100);
  assert.equal(tr.cb.checked, false, "pressing 1 must toggle Transkrip checkbox in normal mode");
  windowObj.dispatchKeydown("2");
  await wait(100);
  assert.equal(sl.cb.checked, true, "pressing 2 must toggle Surat Lamaran checkbox in normal mode");

  // 2) Mode 2 PDF overlay renders keycap badges 1 & 2 while keeping label text exact
  await sendMessage({ type: "SET_SLTA_SIDE_BY_SIDE", enabled: true });
  const overlay = document.getElementById("verdok-sbs-overlay");
  assert.ok(overlay);
  assert.equal(overlay.querySelector('[data-verdok-sbs-switch-key="transkrip"]')?.textContent, "1");
  assert.equal(overlay.querySelector('[data-verdok-sbs-switch-key="surat_lamaran"]')?.textContent, "2");
  assert.equal(overlay.querySelector('[data-verdok-sbs-switch-label="transkrip"]')?.textContent, "Tidak Valid");
  assert.equal(overlay.querySelector('[data-verdok-sbs-switch-label="surat_lamaran"]')?.textContent, "Valid");

  // 3) Pressing 1 and 2 toggles switches inside Mode 2 PDF and emits toast with shortcut hint
  windowObj.dispatchKeydown("1");
  await wait(120);
  assert.equal(tr.cb.checked, true, "pressing 1 must set Transkrip back to Valid");
  assert.equal(overlay.querySelector('[data-verdok-sbs-switch-label="transkrip"]')?.textContent, "Valid");

  windowObj.dispatchKeydown("2");
  await wait(120);
  assert.equal(sl.cb.checked, false, "pressing 2 must set Surat Lamaran back to Tidak Valid");
  assert.equal(overlay.querySelector('[data-verdok-sbs-switch-label="surat_lamaran"]')?.textContent, "Tidak Valid");

  const toastStack = overlay.querySelector('[data-verdok-sbs-toast-stack="1"]');
  assert.ok(toastStack.children.some((t) => /Transkrip diset Valid \(1\)/i.test(t.textContent)));
  assert.ok(toastStack.children.some((t) => /Surat Lamaran diset Tidak Valid \(2\)/i.test(t.textContent)));

  // 4) Editable targets ignore 1 and 2
  windowObj.dispatchKeydown("1", { tagName: "TEXTAREA" });
  windowObj.dispatchKeydown("2", { tagName: "INPUT" });
  await wait(100);
  assert.equal(tr.cb.checked, true, "1 inside textarea must be ignored");
  assert.equal(sl.cb.checked, false, "2 inside input must be ignored");

  // 5) Open confirmation modal / Age Guard modal blocks 1 and 2
  const modal = new StubElement("div", { className: "modal show", role: "dialog" });
  modal.appendChild(new StubElement("button", { innerText: "KONFIRM SETUJU" }));
  body.appendChild(modal);
  windowObj.dispatchKeydown("1");
  windowObj.dispatchKeydown("2");
  await wait(100);
  assert.equal(tr.cb.checked, true, "1 must be blocked while modal is open");
  assert.equal(sl.cb.checked, false, "2 must be blocked while modal is open");
  modal.remove();

  // 6) Non-detail list URLs ignore 1 and 2
  windowObj.location.href = "https://verifikasi-sscasn.bkn.go.id/portal/verification/verifikator/12345";
  windowObj.dispatchKeydown("1");
  windowObj.dispatchKeydown("2");
  await wait(100);
  assert.equal(tr.cb.checked, true, "1 must be ignored on list URL");
  assert.equal(sl.cb.checked, false, "2 must be ignored on list URL");
});

test("keyboard shortcut Escape clicks Buka Kunci Verifikasi in normal detail mode without interfering with Mode 2 PDF or dialogs", async () => {
  const { document, body, windowObj, sendMessage } = makeSandbox({
    storage: { sltaSideBySidePdf: false, autoPdfMagnifier: false },
  });
  buildSltaDetailDom(body, { openViewers: true });
  const unlockBtn = new StubElement("button", { innerText: "Buka Kunci Verifikasi" });
  body.appendChild(unlockBtn);

  // 1) Normal detail mode: Escape clicks Buka Kunci Verifikasi
  windowObj.dispatchKeydown("Escape");
  assert.equal(unlockBtn.clicks, 1, "Escape must click Buka Kunci Verifikasi on normal detail page");

  // 2) Typing in editable input ignores Escape
  windowObj.dispatchKeydown("Escape", { tagName: "TEXTAREA" });
  windowObj.dispatchKeydown("Escape", { tagName: "INPUT" });
  assert.equal(unlockBtn.clicks, 1, "Escape inside editable targets must be ignored");

  // 3) Open confirmation modal blocks Escape from clicking Buka Kunci Verifikasi
  const modal = new StubElement("div", { className: "modal show", role: "dialog" });
  modal.appendChild(new StubElement("button", { innerText: "KONFIRM SETUJU" }));
  body.appendChild(modal);
  windowObj.dispatchKeydown("Escape");
  assert.equal(unlockBtn.clicks, 1, "Escape must not click Buka Kunci Verifikasi while modal is open");
  modal.remove();

  // 4) Age Guard modal blocks Escape from clicking Buka Kunci Verifikasi
  const ageGuardModal = new StubElement("div", { id: "verdok-age-guard-modal", role: "dialog" });
  body.appendChild(ageGuardModal);
  windowObj.dispatchKeydown("Escape");
  assert.equal(unlockBtn.clicks, 1, "Escape must not click Buka Kunci Verifikasi while Age Guard modal is open");
  ageGuardModal.remove();

  // 5) Inside Mode 2 PDF overlay: first Escape exits overlay, second Escape clicks Buka Kunci Verifikasi
  await sendMessage({ type: "SET_SLTA_SIDE_BY_SIDE", enabled: true });
  assert.ok(document.getElementById("verdok-sbs-overlay"));
  windowObj.dispatchKeydown("Escape");
  assert.equal(document.getElementById("verdok-sbs-overlay"), null, "first Escape must exit Mode 2 PDF overlay");
  assert.equal(unlockBtn.clicks, 1, "first Escape exiting Mode 2 PDF must not also click Buka Kunci Verifikasi");
  windowObj.dispatchKeydown("Escape");
  assert.equal(unlockBtn.clicks, 2, "second Escape on normal detail page must click Buka Kunci Verifikasi");

  // 6) Non-detail list URL ignores Escape
  windowObj.location.href = "https://verifikasi-sscasn.bkn.go.id/portal/verification/verifikator/12345";
  windowObj.dispatchKeydown("Escape");
  assert.equal(unlockBtn.clicks, 2, "Escape must be ignored on list URL");
});

test("Cek Ulang defaults to Space shortcut and SET_ACTION_SHORTCUTS customizes/disables all button shortcuts live", async () => {
  const sentMessages = [];
  const pendingCbs = [];
  const { document, body, windowObj, sendMessage } = makeSandbox({
    storage: { sltaSideBySidePdf: false, autoPdfMagnifier: false },
    runtimeSendMessage: (msg, cb) => {
      sentMessages.push(msg);
      if (msg?.type === "VERDOK_TRIGGER_QUICK_RECHECK") pendingCbs.push(cb);
    },
  });

  const { tr, sl } = buildSltaDetailDom(body, { openViewers: true });
  const submitBtn = new StubElement("button", { innerText: "SUBMIT VERIFIKASI" });
  body.appendChild(submitBtn);
  const unlockBtn = new StubElement("button", { innerText: "Buka Kunci Verifikasi" });
  body.appendChild(unlockBtn);

  // Render floating inspector so Cek Ulang button & tooltip are present
  await sendMessage({
    type: "UPDATE_FLOATING_INSPECTOR",
    applicantKey: "3201011405010099",
    applicantNama: "TEST SHORTCUT",
    applicantTglLahir: "2000-01-01",
    jenjang: "SLTA",
    formasi: "Umum",
    mode: "replace",
    docs: { transkrip: { docType: "transkrip_slta", findings: [{ severity: "MS", title: "OK" }] } },
    tmsTemplates: [],
  });
  const recheckBtn = document.getElementById("verdok-pdf-inspector").querySelector('[data-verdok-fi-action="recheck"]');
  assert.ok(recheckBtn, "Cek Ulang button must render");
  assert.ok(recheckBtn.title.includes("Shortcut: Space"), `Expected Space tooltip, got: ${recheckBtn.title}`);

  // 1) Space on editable input, modal, Age Guard, focused SSCASN button, modifier, repeat, or synthetic is ignored
  windowObj.dispatchKeydown(" ", { tagName: "INPUT" });
  windowObj.dispatchKeydown(" ", { tagName: "TEXTAREA" });
  windowObj.dispatchKeydown(" ", { tagName: "BUTTON" }); // focused non-verdok button
  windowObj.dispatchKeydown(" ", null, { ctrlKey: true });
  windowObj.dispatchKeydown(" ", null, { repeat: true });
  windowObj.dispatchKeydown(" ", null, { isTrusted: false });
  assert.equal(sentMessages.filter((m) => m?.type === "VERDOK_TRIGGER_QUICK_RECHECK").length, 0);

  const modal = new StubElement("div", { className: "modal show", role: "dialog" });
  modal.appendChild(new StubElement("button", { innerText: "KONFIRM SETUJU" }));
  body.appendChild(modal);
  windowObj.dispatchKeydown(" ");
  assert.equal(sentMessages.filter((m) => m?.type === "VERDOK_TRIGGER_QUICK_RECHECK").length, 0);
  modal.remove();

  // 2) Space on normal detail page triggers Cek Ulang
  windowObj.dispatchKeydown(" ");
  let recheckMsgs = sentMessages.filter((m) => m?.type === "VERDOK_TRIGGER_QUICK_RECHECK");
  assert.equal(recheckMsgs.length, 1, "Space must trigger Cek Ulang on normal detail page");
  assert.equal(recheckBtn.disabled, true);
  pendingCbs.pop()({ ok: true, mode: "slta" });
  assert.equal(recheckBtn.disabled, false);
  const fiToast = document.getElementById("verdok-pdf-inspector").querySelector(".verdok-fi-toast");
  assert.equal(fiToast.textContent, "✓ Cek & arsir ulang selesai. (Space)");

  // 3) Space inside Mode 2 PDF overlay also triggers Cek Ulang (and works while focused on verdok button)
  await sendMessage({ type: "SET_SLTA_SIDE_BY_SIDE", enabled: true });
  const overlay = document.getElementById("verdok-sbs-overlay");
  assert.ok(overlay);
  windowObj.dispatchKeydown(" ", { tagName: "BUTTON", className: "verdok-sbs-status" });
  recheckMsgs = sentMessages.filter((m) => m?.type === "VERDOK_TRIGGER_QUICK_RECHECK");
  assert.equal(recheckMsgs.length, 2, "Space must trigger Cek Ulang inside Mode 2 PDF overlay");
  pendingCbs.pop()({ ok: true, mode: "slta" });

  // 4) Live remap via SET_ACTION_SHORTCUTS updates UI labels & key handlers immediately
  const remapResp = await sendMessage({
    type: "SET_ACTION_SHORTCUTS",
    shortcuts: {
      recheck: "r",
      toggleTranskrip: "q",
      toggleLamaran: "",
      inspectTranskrip: "",
      inspectLamaran: "",
      submitVerifikasi: "x",
      confirmSetuju: "y",
      exitOverlay: "z",
      unlockVerifikasi: "u",
    },
  });
  assert.equal(remapResp.ok, true);
  assert.ok(recheckBtn.title.includes("Shortcut: R"));
  assert.equal(overlay.querySelector('[data-verdok-sbs-switch-key="transkrip"]')?.textContent, "Q");
  assert.equal(overlay.querySelector('[data-verdok-sbs-switch-key="surat_lamaran"]')?.textContent, "");
  assert.ok(overlay.querySelector('[data-verdok-sbs-switch-key="surat_lamaran"]')?.classList.contains("is-hidden"));
  assert.equal(overlay.querySelector('[data-verdok-sbs-submit="1"]')?.textContent, "Submit Verifikasi (X)");
  assert.equal(overlay.querySelector('[data-verdok-sbs-exit="1"]')?.textContent, "↺ Halaman Asli (Z)");

  const initialTrChecked = tr.cb.checked;
  const initialSlChecked = sl.cb.checked;

  // Old defaults no longer fire
  windowObj.dispatchKeydown(" ");
  windowObj.dispatchKeydown("1");
  windowObj.dispatchKeydown("2");
  windowObj.dispatchKeydown("s");
  windowObj.dispatchKeydown("Escape");
  await wait(80);
  assert.equal(sentMessages.filter((m) => m?.type === "VERDOK_TRIGGER_QUICK_RECHECK").length, 2, "Old Space key must be ignored after remap to R");
  assert.equal(tr.cb.checked, initialTrChecked, "Old key 1 must be ignored after remap to Q");
  assert.equal(sl.cb.checked, initialSlChecked, "Disabled key 2 must be ignored");
  assert.equal(submitBtn.clicks, 0, "Old key S must be ignored after remap to X");
  assert.ok(document.getElementById("verdok-sbs-overlay"), "Old Escape must not exit overlay after remap to Z");

  // New keys fire cleanly
  windowObj.dispatchKeydown("r");
  assert.equal(sentMessages.filter((m) => m?.type === "VERDOK_TRIGGER_QUICK_RECHECK").length, 3, "Remapped R must trigger Cek Ulang");
  pendingCbs.pop()({ ok: true, mode: "slta" });

  windowObj.dispatchKeydown("q");
  await wait(160);
  assert.equal(tr.cb.checked, !initialTrChecked, "Remapped Q must toggle Transkrip");

  windowObj.dispatchKeydown("x");
  assert.equal(submitBtn.clicks, 1, "Remapped X must trigger Submit Verifikasi");

  const confirmModal = new StubElement("div", { className: "modal show", role: "dialog" });
  const confirmBtn = new StubElement("button", { innerText: "KONFIRM SETUJU" });
  confirmModal.appendChild(confirmBtn);
  body.appendChild(confirmModal);
  windowObj.dispatchKeydown("y");
  assert.equal(confirmBtn.clicks, 1, "Remapped Y must click KONFIRM SETUJU");
  confirmModal.remove();

  windowObj.dispatchKeydown("z");
  assert.equal(document.getElementById("verdok-sbs-overlay"), null, "Remapped Z must exit Mode 2 PDF overlay");

  windowObj.dispatchKeydown("u");
  assert.equal(unlockBtn.clicks, 1, "Remapped U must click Buka Kunci Verifikasi");
});

test("Floating inspector doc switcher pills default to Z and X shortcuts with live remap/disable", async () => {
  const { document, body, windowObj, sendMessage } = makeSandbox({
    storage: { sltaSideBySidePdf: false, autoPdfMagnifier: false },
  });

  await sendMessage({
    type: "UPDATE_FLOATING_INSPECTOR",
    applicantKey: "3201011405010077",
    applicantNama: "GEBY YULINDA",
    applicantTglLahir: "2002-09-25",
    jenjang: "SLTA",
    formasi: "Umum",
    mode: "replace",
    docs: {
      transkrip: { docType: "transkrip_slta", findings: [{ severity: "WARN", title: "Cek nama" }] },
      surat_lamaran: { docType: "surat_lamaran", findings: [{ severity: "MS", title: "OK" }] },
    },
    tmsTemplates: [],
  });

  const getCard = () => document.getElementById("verdok-pdf-inspector");
  const getPill = (kind) => getCard()?.querySelector(`[data-verdok-fi-doc="${kind}"]`);
  const getKeyBadge = (kind) => getCard()?.querySelector(`[data-verdok-fi-doc-key="${kind}"]`);

  assert.equal(getKeyBadge("transkrip")?.textContent, "Z");
  assert.equal(getKeyBadge("surat_lamaran")?.textContent, "X");
  assert.ok(getPill("transkrip")?.title.includes("Shortcut: Z"));
  assert.ok(getPill("surat_lamaran")?.title.includes("Shortcut: X"));
  assert.ok(getPill("transkrip")?.classList.contains("is-active"));
  assert.equal(getCard()?.querySelector(".verdok-fi-title")?.textContent, "📋 Rincian: Daftar Nilai SLTA");

  // Guard checks: editable target, modifier, repeat, synthetic, open modal must be ignored
  windowObj.dispatchKeydown("x", { tagName: "INPUT" });
  windowObj.dispatchKeydown("x", null, { ctrlKey: true });
  windowObj.dispatchKeydown("x", null, { repeat: true });
  windowObj.dispatchKeydown("x", null, { isTrusted: false });
  assert.ok(getPill("transkrip")?.classList.contains("is-active"));

  const modal = new StubElement("div", { className: "modal show", role: "dialog" });
  modal.appendChild(new StubElement("button", { innerText: "KONFIRM SETUJU" }));
  body.appendChild(modal);
  windowObj.dispatchKeydown("x");
  assert.ok(getPill("transkrip")?.classList.contains("is-active"));
  modal.remove();

  // Default X switches to Surat Lamaran
  windowObj.dispatchKeydown("x");
  assert.ok(getPill("surat_lamaran")?.classList.contains("is-active"));
  assert.ok(!getPill("transkrip")?.classList.contains("is-active"));
  assert.equal(getCard()?.querySelector(".verdok-fi-title")?.textContent, "📋 Rincian: Surat Lamaran");

  // Default Z switches back to Daftar Nilai SLTA
  windowObj.dispatchKeydown("z");
  assert.ok(getPill("transkrip")?.classList.contains("is-active"));
  assert.equal(getCard()?.querySelector(".verdok-fi-title")?.textContent, "📋 Rincian: Daftar Nilai SLTA");

  // Pressing X when inspector is minimized expands it directly to Surat Lamaran
  getCard().querySelector('[data-verdok-fi-action="toggle-minimize"]').click();
  assert.ok(getCard().classList.contains("is-minimized"));
  windowObj.dispatchKeydown("x");
  assert.ok(!getCard().classList.contains("is-minimized"));
  assert.ok(getPill("surat_lamaran")?.classList.contains("is-active"));

  // Pressing Z when inspector is closed/dismissed reopens it directly to Daftar Nilai SLTA
  getCard().querySelector('[data-verdok-fi-action="close"]').click();
  assert.equal(getCard(), null);
  windowObj.dispatchKeydown("z");
  assert.ok(getCard(), "Z should reopen floating inspector on Daftar Nilai SLTA");
  assert.ok(getPill("transkrip")?.classList.contains("is-active"));

  // Live remap & disable via SET_ACTION_SHORTCUTS
  await sendMessage({
    type: "SET_ACTION_SHORTCUTS",
    shortcuts: {
      inspectTranskrip: "a",
      inspectLamaran: "",
    },
  });
  assert.equal(getKeyBadge("transkrip")?.textContent, "A");
  assert.ok(getPill("transkrip")?.title.includes("Shortcut: A"));
  assert.equal(getKeyBadge("surat_lamaran")?.textContent, "");
  assert.ok(getKeyBadge("surat_lamaran")?.classList.contains("is-hidden"));
  assert.ok(!getPill("surat_lamaran")?.title.includes("Shortcut:"));

  // Old Z/X no longer switch; remapped A switches to Daftar Nilai SLTA
  windowObj.dispatchKeydown("x");
  assert.ok(getPill("transkrip")?.classList.contains("is-active"), "Disabled X must not switch");
  getPill("surat_lamaran").click();
  assert.ok(getPill("surat_lamaran")?.classList.contains("is-active"));
  windowObj.dispatchKeydown("z");
  assert.ok(getPill("surat_lamaran")?.classList.contains("is-active"), "Old Z must not switch after remap");
  windowObj.dispatchKeydown("a");
  assert.ok(getPill("transkrip")?.classList.contains("is-active"), "Remapped A must switch to Daftar Nilai SLTA");
});

test("Supervisi Mode 2 PDF moves TMS message below PDFs and hides duplicate verifier boxes from Ringkasan", async () => {
  const copiedTexts = [];
  const { sandbox, document, body, windowObj, sendMessage } = makeSandbox({
    url: "https://verifikasi-sscasn.bkn.go.id/Supervisor/verifikasi/detail/abc123",
    storage: { sltaSideBySidePdf: false, autoPdfMagnifier: false },
  });
  sandbox.navigator = {
    clipboard: {
      writeText: async (txt) => {
        copiedTexts.push(String(txt));
      },
    },
  };
  body.innerText = [
    "SELESAI - TMS",
    "Verifikasi oleh: MUHAMMAD FAIZ HIDAYATULLAH 26-12-2026 19:19",
    "Alasan tidak lulus verifikasi: TRANSKRIP NILAI: IPK KURANG DARI 2,75",
    "Alasan tidak lulus supervisi: Cek ulang transkrip hal 2",
  ].join("\n");
  buildSltaDetailDom(body, { openViewers: true });
  body.appendChild(new StubElement("button", { innerText: "KOREKSI" }));
  body.appendChild(new StubElement("button", { innerText: "SETUJU" }));

  // Render inspector BEFORE enabling Mode 2 PDF -> normal mode shows Begalan & Keputusan Verifikator inside card
  await sendMessage({
    type: "UPDATE_FLOATING_INSPECTOR",
    applicantKey: "3201010101010099",
    applicantNama: "ADITYA ROHMATULLOH SALIM",
    jenjang: "SLTA",
    verifikatorStatus: "TMS",
    verifikatorNama: "MUHAMMAD FAIZ HIDAYATULLAH",
    verifikatorWaktu: "26-12-2026 19:19",
    verifikatorAlasan: "TRANSKRIP NILAI: IPK KURANG DARI 2,75",
    alasanSupervisi: "Cek ulang transkrip hal 2",
    verifInfo: {
      is_selesai: true,
      hasil: "TMS",
      oleh: "MUHAMMAD FAIZ HIDAYATULLAH",
      waktu: "26-12-2026 19:19",
      status_badge: "SELESAI - TMS",
    },
    supervisiConclusion: {
      action: "KOREKSI",
      tone: "koreksi",
      headline: "Alasan TMS Keliru",
    },
    docs: {
      transkrip: {
        docType: "transkrip_slta",
        findings: [{ status: "TMS", title: "IPK Rendah", detail: "IPK 2.59" }],
      },
    },
  });

  const beforeCard = document.getElementById("verdok-pdf-inspector");
  assert.ok(beforeCard.querySelector('[data-verdok-fi-applicant-field="begalan_info"]'));
  assert.ok(beforeCard.querySelector('[data-verdok-fi-verif="true"]'));

  // Enable Mode 2 PDF -> duplicate boxes disappear from Ringkasan and TMS message appears in footer strip
  await sendMessage({ type: "SET_SLTA_SIDE_BY_SIDE", enabled: true });
  const overlay = document.getElementById("verdok-sbs-overlay");
  assert.ok(overlay);

  const dockedCard = document.getElementById("verdok-pdf-inspector");
  assert.equal(dockedCard.classList.contains("is-sbs-docked"), true);
  assert.equal(dockedCard.querySelector('[data-verdok-fi-applicant-field="begalan_info"]'), null);
  assert.equal(dockedCard.querySelector('[data-verdok-fi-verif="true"]'), null);
  assert.ok(dockedCard.querySelector('[data-verdok-fi-sup-verdict="true"]'), "Supervisi verdict stays in Ringkasan");

  const verifStrip = overlay.querySelector('[data-verdok-sbs-verif-strip="1"]');
  assert.ok(verifStrip);
  assert.equal(verifStrip.classList.contains("is-hidden"), false);
  assert.equal(
    verifStrip.querySelector('[data-verdok-sbs-verif-field="alasan"]')?.textContent,
    "TRANSKRIP NILAI: IPK KURANG DARI 2,75"
  );
  const collectText = (node) => {
    if (!node) return "";
    return [node.textContent || "", ...(node.children || []).map(collectText)].join(" ");
  };
  assert.ok(
    collectText(verifStrip.querySelector('[data-verdok-sbs-verif-field="alasan_supervisi"]')).includes("Cek ulang transkrip hal 2")
  );
  assert.equal(
    collectText(verifStrip).includes("MUHAMMAD FAIZ HIDAYATULLAH"),
    false,
    "Verifier name must not be duplicated in the TMS strip"
  );

  // Copy button inside bottom TMS strip works
  verifStrip.querySelector('[data-verdok-sbs-action="copy-verif-reason"]').click();
  await wait(20);
  assert.equal(copiedTexts[0], "TRANSKRIP NILAI: IPK KURANG DARI 2,75");

  // Footer summary pill holds status, verifier name, timestamp, and conclusion
  const summaryPill = overlay.querySelector('[data-verdok-sbs-summary-pill="1"]');
  assert.equal(
    summaryPill.textContent,
    "⚠ Verifikator: TMS • MUHAMMAD FAIZ HIDAYATULLAH · 26-12-2026 19:19 → ⛔ KOREKSI"
  );

  // Exiting Mode 2 PDF restores Begalan & Keputusan Verifikator inside the floating card
  windowObj.dispatchKeydown("Escape");
  assert.equal(document.getElementById("verdok-sbs-overlay"), null);
  const restoredCard = document.getElementById("verdok-pdf-inspector");
  assert.ok(restoredCard.querySelector('[data-verdok-fi-applicant-field="begalan_info"]'));
  assert.ok(restoredCard.querySelector('[data-verdok-fi-verif="true"]'));

  // Re-open with MS decision & no Catatan Supervisi -> footer strip stays hidden
  await sendMessage({
    type: "UPDATE_FLOATING_INSPECTOR",
    mode: "replace",
    applicantKey: "3201010101010100",
    applicantNama: "SITI AMINAH",
    jenjang: "SLTA",
    verifikatorStatus: "MS",
    verifikatorNama: "AHMAD FAUZI",
    verifikatorWaktu: "27-12-2026 10:00",
    docs: {
      transkrip: {
        docType: "transkrip_slta",
        findings: [{ status: "OK", title: "Lengkap", detail: "Valid" }],
      },
    },
  });
  body.innerText = "SELESAI - MS\nVerifikasi oleh: AHMAD FAUZI 27-12-2026 10:00";
  await sendMessage({ type: "SET_SLTA_SIDE_BY_SIDE", enabled: true });
  const msOverlay = document.getElementById("verdok-sbs-overlay");
  assert.equal(msOverlay.querySelector('[data-verdok-sbs-verif-strip="1"]').classList.contains("is-hidden"), true);
});
