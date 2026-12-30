import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";

const EXT_DIR = path.resolve(path.dirname(new URL(import.meta.url).pathname));
const readExt = (f) => fs.readFileSync(path.join(EXT_DIR, f), "utf8");

function makeButton(label, { disabled = false, cls = "" } = {}) {
  let clicked = 0;
  return {
    tagName: "BUTTON",
    innerText: label,
    textContent: label,
    className: cls,
    id: "",
    disabled,
    offsetParent: {},
    title: "",
    getAttribute(k) {
      if (k === "aria-disabled") return disabled ? "true" : "false";
      return "";
    },
    click() { clicked += 1; },
    get clicked() { return clicked; },
    closest() { return null; },
    classList: { contains: () => false, add() {}, remove() {} },
  };
}

function makeRow({ nama, nik, formasi, status, supervisi, hasCekUlang = true }) {
  const detailBtn = makeButton("DETAIL", { cls: "btn btn-text-dark" });
  const cekUlangBtn = hasCekUlang ? makeButton("CEK ULANG", { cls: "btn btn-text-danger" }) : null;
  const buttons = [detailBtn, cekUlangBtn].filter(Boolean);
  const tds = [
    { innerText: "1", textContent: "1" },
    { innerText: `${nama}\n${nik}`, textContent: `${nama}\n${nik}` },
    { innerText: formasi, textContent: formasi },
    { innerText: status, textContent: status },
    { innerText: supervisi, textContent: supervisi },
    { innerText: buttons.map((b) => b.innerText).join("\n"), textContent: buttons.map((b) => b.innerText).join("\n") },
  ];
  const fullText = tds.map((t) => t.innerText).join(" | ");
  return {
    tagName: "TR",
    offsetParent: {},
    innerText: fullText,
    textContent: fullText,
    dataset: {},
    classList: { contains: () => false, add() {}, remove() {} },
    querySelectorAll(sel) {
      if (sel === "td") return tds;
      if (/button/i.test(sel)) return buttons;
      return [];
    },
    querySelector() { return null; },
    _detailBtn: detailBtn,
    _cekUlangBtn: cekUlangBtn,
  };
}

function loadContent({ href, rows = [], currentPage = 1, totalPages = 10, nextDisabled = false }) {
  const listeners = [];
  const nextBtn = {
    tagName: "A",
    disabled: nextDisabled,
    clicked: 0,
    classList: { contains: (c) => nextDisabled && c === "disabled" },
    getAttribute(k) { return k === "aria-label" ? "Next" : k === "aria-disabled" && nextDisabled ? "true" : ""; },
    click() { this.clicked += 1; },
    parentElement: {
      querySelectorAll() {
        return [{ innerText: "1", textContent: "1" }, { innerText: String(totalPages), textContent: String(totalPages) }];
      },
    },
  };
  const activeEl = { innerText: ` ${currentPage} `, textContent: ` ${currentPage} ` };
  const sandbox = {
    window: null,
    document: {
      title: "SSC-ASN | Verifikasi",
      body: { innerText: rows.map((r) => r.innerText).join("\n"), appendChild() {} },
      documentElement: {},
      head: { appendChild() {} },
      getElementById: () => null,
      createElement: () => ({ setAttribute() {}, appendChild() {}, addEventListener() {}, classList: { add() {}, remove() {}, contains: () => false }, style: {} }),
      querySelectorAll(sel) {
        if (/tbody tr/.test(sel)) return rows;
        if (/button/i.test(sel)) return rows.flatMap((r) => [r._detailBtn, r._cekUlangBtn].filter(Boolean));
        return [];
      },
      querySelector(sel) {
        if (/aria-label="Next"/.test(sel)) return nextBtn;
        if (/active/.test(sel)) return activeEl;
        if (/ng-pagination/.test(sel)) return nextBtn.parentElement;
        return null;
      },
      addEventListener() {},
    },
    location: { href, pathname: new URL(href).pathname, search: "", hash: "" },
    chrome: {
      runtime: { onMessage: { addListener: (fn) => listeners.push(fn) }, sendMessage: async () => ({}) },
      storage: { local: { get: (_k, cb) => cb?.({}), set() {}, remove() {} }, onChanged: { addListener() {} } },
    },
    MutationObserver: class { observe() {} disconnect() {} },
    Event: class { constructor(t) { this.type = t; } },
    console, setTimeout, clearTimeout, setInterval, clearInterval, URL, Date, RegExp, Map, Set, Array, Object, String, Number, Boolean, Math, Promise, JSON,
  };
  sandbox.window = sandbox;
  sandbox.window.location = sandbox.location;
  sandbox.window.addEventListener = () => {};
  sandbox.window.getComputedStyle = () => ({ display: "block", visibility: "visible", opacity: "1" });
  vm.runInNewContext(readExt("content.js"), sandbox, { filename: "content.js" });

  const send = (msg) => new Promise((resolve) => {
    for (const fn of listeners) fn(msg, {}, resolve);
  });
  return { send, nextBtn };
}

test("sidepanel.html has 1. Verifikasi | 2. Supervisi | 3. Template TMS with all requested controls", () => {
  const html = readExt("sidepanel.html");
  assert.match(html, /data-tab="verif">1\. Verifikasi<\/button>/);
  assert.match(html, /data-tab="supervisi">2\. Supervisi<\/button>/);
  assert.match(html, /data-tab="tms">3\. Template TMS<\/button>/);
  assert.match(html, /id="supBtnModeSlta"/);
  assert.match(html, /id="supBtnModeS1"/);
  assert.match(html, /id="supSelStatusFilter"/);
  assert.match(html, /id="supChkOcrKtp"/);
  assert.match(html, /id="supChkOcrTranskrip"/);
  assert.match(html, /id="supChkOcrLamaran"/);
  assert.match(html, /id="supChkSideBySide"/);
  assert.match(html, /id="supChkMultiTab"/);
  assert.match(html, /id="supInStandbyCount"/);
  assert.match(html, /id="supShortcutCard"/);
  assert.match(html, /id="supBtnFillNote"/);
});

test("SUP_GET_PAGE_STATE / SUP_CLICK_TOP_CEK_ULANG / SUP_CLICK_NEXT_PAGE work on live Supervisor table format", async () => {
  const rowSudah = makeRow({ nama: "DONE", nik: "1111111111111111", formasi: "PENGADMINISTRASI PERKANTORAN", status: "SELESAI\u00a0-\u00a0MS", supervisi: "SUDAH" });
  const rowDetailOnly = makeRow({ nama: "DETAIL ONLY", nik: "2222222222222222", formasi: "PENGADMINISTRASI PERKANTORAN", status: "SELESAI\u00a0-\u00a0MS", supervisi: "BELUM", hasCekUlang: false });
  const rowSltaTms = makeRow({ nama: "SLTA TMS", nik: "3333333333333333", formasi: "PENGADMINISTRASI PERKANTORAN", status: "SELESAI\u00a0-\u00a0TMS", supervisi: "BELUM" });
  const rowSltaMs = makeRow({ nama: "SLTA MS", nik: "4444444444444444", formasi: "PENGADMINISTRASI PERKANTORAN", status: "SELESAI\u00a0-\u00a0MS", supervisi: "BELUM" });
  const rowS1 = makeRow({ nama: "RANDY RAFLESIA", nik: "7371062712920005", formasi: "Analis Kekayaan Intelektual Ahli Pertama | Kementerian Hukum", status: "SELESAI\u00a0-\u00a0TMS", supervisi: "BELUM" });

  const { send, nextBtn } = loadContent({
    href: "https://verifikasi-sscasn.bkn.go.id/portal/verification/Supervisor/2ebb3c23-e7db-11f1-961f-005056b4b9fa",
    rows: [rowSudah, rowDetailOnly, rowSltaTms, rowSltaMs, rowS1],
    currentPage: 1,
    totalPages: 18345,
  });

  const stSlta = await send({ type: "SUP_GET_PAGE_STATE", mode: "slta", statusFilter: "ALL" });
  assert.equal(stSlta.ok, true);
  assert.equal(stSlta.state.pageType, "supervisor_list");
  assert.deepEqual([...stSlta.state.visibleNiks], ["3333333333333333", "4444444444444444"]);

  const stS1 = await send({ type: "SUP_GET_PAGE_STATE", mode: "s1", targetJabatan: "ALL_S1" });
  assert.deepEqual([...stS1.state.visibleNiks], ["7371062712920005"]);

  const clickMs = await send({ type: "SUP_CLICK_TOP_CEK_ULANG", mode: "slta", statusFilter: "FINISH_MS" });
  assert.equal(clickMs.ok, true);
  assert.equal(clickMs.nik, "4444444444444444");
  assert.equal(rowSltaMs._cekUlangBtn.clicked, 1);
  assert.equal(rowSltaMs._detailBtn.clicked, 0);
  assert.equal(rowDetailOnly._detailBtn.clicked, 0);
  assert.equal(rowSudah._cekUlangBtn.clicked, 0);

  const nextRes = await send({ type: "SUP_CLICK_NEXT_PAGE" });
  assert.equal(nextRes.ok, true);
  assert.equal(nextRes.targetPage, 2);
  assert.equal(nextRes.totalPages, 18345);
  assert.equal(nextBtn.clicked, 1);
});

test("api_hook.js, background.js, and sso_relogin.js support both Verifikator and Supervisor", () => {
  assert.match(readExt("api_hook.js"), /verifikator\|supervisor/);
  assert.match(readExt("api_hook.js"), /supervisi-take-detail/);
  assert.match(readExt("background.js"), /verifikator\|supervisor/);
  assert.match(readExt("sso_relogin.js"), /verifikator\|supervisor/);
});

test("Supervisor /detail ignores Floating Inspector doc pills and normalizes transkrip_slta in Mode 2 PDF", async () => {
  const listeners = [];
  const makeNode = (tag = "DIV", props = {}) => {
    const children = [];
    const attrs = new Map();
    const classes = new Set((props.className || "").split(/\s+/).filter(Boolean));
    const el = {
      tagName: tag.toUpperCase(),
      nodeType: 1,
      id: props.id || "",
      innerText: props.innerText || "",
      textContent: props.textContent ?? props.innerText ?? "",
      dataset: { ...(props.dataset || {}) },
      style: {},
      disabled: Boolean(props.disabled),
      offsetParent: props.offsetParent === undefined ? {} : props.offsetParent,
      parentElement: null,
      children,
      classList: {
        add: (...cs) => cs.forEach((c) => classes.add(c)),
        remove: (...cs) => cs.forEach((c) => classes.delete(c)),
        contains: (c) => classes.has(c),
        toggle: (c, f) => (f === undefined ? (classes.has(c) ? classes.delete(c) : classes.add(c)) : f ? classes.add(c) : classes.delete(c)),
      },
      get className() { return [...classes].join(" "); },
      set className(v) { classes.clear(); String(v || "").split(/\s+/).filter(Boolean).forEach((c) => classes.add(c)); },
      appendChild(ch) {
        if (!ch) return ch;
        ch.parentElement = el;
        children.push(ch);
        return ch;
      },
      remove() {
        if (el.parentElement) {
          const idx = el.parentElement.children.indexOf(el);
          if (idx >= 0) el.parentElement.children.splice(idx, 1);
        }
      },
      setAttribute(k, v) {
        attrs.set(k, String(v));
        if (k === "id") el.id = String(v);
        if (k === "class") el.className = String(v);
        if (k.startsWith("data-")) {
          const dk = k.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
          el.dataset[dk] = String(v);
        }
      },
      getAttribute(k) {
        if (k === "id") return el.id;
        if (k === "class") return el.className;
        if (k === "src" && props.src !== undefined) return attrs.get("src") ?? props.src;
        return attrs.get(k) ?? null;
      },
      hasAttribute(k) { return attrs.has(k); },
      addEventListener() {},
      removeEventListener() {},
      click() { el._clicked = (el._clicked || 0) + 1; },
      closest(sel) {
        let cur = el;
        while (cur) {
          if (matchesSel(cur, sel)) return cur;
          cur = cur.parentElement;
        }
        return null;
      },
      contains(target) {
        let cur = target;
        while (cur) {
          if (cur === el) return true;
          cur = cur.parentElement;
        }
        return false;
      },
      querySelectorAll(sel) {
        const out = [];
        const walk = (n) => {
          for (const ch of n.children || []) {
            if (sel.split(",").some((part) => matchesSel(ch, part.trim()))) out.push(ch);
            walk(ch);
          }
        };
        walk(el);
        return out;
      },
      querySelector(sel) { return el.querySelectorAll(sel)[0] || null; },
      getBoundingClientRect() { return props.rect || { x: 0, y: 0, width: 400, height: 600, top: 0, left: 0, right: 400, bottom: 600 }; },
    };
    return el;
  };
  const matchesSel = (el, sel) => {
    if (!el || !sel) return false;
    const s = sel.trim();
    if (s.includes(" ")) {
      const parts = s.split(/\s+/);
      const last = parts.pop();
      if (!matchesSel(el, last)) return false;
      let p = el.parentElement;
      const ancestorSel = parts.join(" ");
      while (p) {
        if (matchesSel(p, ancestorSel)) return true;
        p = p.parentElement;
      }
      return false;
    }
    if (s.startsWith("#")) return el.id === s.slice(1);
    const attrMatches = [...s.matchAll(/\[([^\]=]+)(?:="([^"]*)")?\]/g)];
    let rest = s.replace(/\[[^\]]+\]/g, "");
    const clsMatches = [...rest.matchAll(/\.([a-zA-Z0-9_-]+)/g)].map((m) => m[1]);
    rest = rest.replace(/\.[a-zA-Z0-9_-]+/g, "");
    if (rest && el.tagName !== rest.toUpperCase()) return false;
    if (clsMatches.some((c) => !el.classList.contains(c))) return false;
    for (const m of attrMatches) {
      const val = el.getAttribute(m[1]);
      if (m[2] !== undefined ? val !== m[2] : !val) return false;
    }
    return true;
  };

  const body = makeNode("BODY", {
    innerText: [
      "Nama\nBINTANG MAYLIN MARBUN",
      "Jabatan\nPENGADMINISTRASI PERKANTORAN",
      "Jenis Formasi\nUMUM",
      "Status Verifikasi\nSELESAI\u00a0-\u00a0MS",
      "Verifikasi oleh NOVITA RUMAPEA21-12-2026 22:50MS",
    ].join("\n"),
  });
  const table = makeNode("TABLE");
  const tbody = makeNode("TBODY");
  table.appendChild(tbody);

  // Row 1: Transkrip with already-open magnified 1x1 annotated iframe
  const trTr = makeNode("TR");
  const tdTrDesc = makeNode("TD", { innerText: "Transkrip nilai asli atau nilai bagi lulusan SMA/sederajat." });
  const linkTr = makeNode("A", { innerText: "Lihat" });
  const iframeTr = makeNode("IFRAME", {
    className: "verdok-mag-iframe-hidden",
    src: "blob:https://verifikasi-sscasn.bkn.go.id/ann-tr#navpanes=0&page=1&view=Fit",
    rect: { width: 1, height: 1, x: 0, y: 0, top: 0, left: 0, right: 1, bottom: 1 },
    dataset: {
      verdokDocType: "transkrip_slta",
      verdokOriginalUrl: "blob:https://verifikasi-sscasn.bkn.go.id/orig-tr",
      verdokAnnotatedUrl: "blob:https://verifikasi-sscasn.bkn.go.id/ann-tr",
      verdokHighlightActive: "1",
      verdokHighlightMode: "annotated",
    },
  });
  trTr.appendChild(tdTrDesc);
  trTr.appendChild(linkTr);
  trTr.appendChild(iframeTr);
  tbody.appendChild(trTr);

  // Row 2: Surat Lamaran
  const trSl = makeNode("TR");
  const tdSlDesc = makeNode("TD", { innerText: "Scan berwarna Surat Lamaran dan Pernyataan." });
  const linkSl = makeNode("A", { innerText: "Lihat" });
  const iframeSl = makeNode("IFRAME", {
    src: "blob:https://verifikasi-sscasn.bkn.go.id/orig-sl#navpanes=0&page=999&view=FitH,9999",
    dataset: {
      verdokDocType: "surat_lamaran",
      verdokOriginalUrl: "blob:https://verifikasi-sscasn.bkn.go.id/orig-sl",
    },
  });
  trSl.appendChild(tdSlDesc);
  trSl.appendChild(linkSl);
  trSl.appendChild(iframeSl);
  tbody.appendChild(trSl);

  // Real footer buttons
  const koreksiBtn = makeNode("BUTTON", { innerText: "KOREKSI" });
  const setujuBtn = makeNode("BUTTON", { innerText: "SETUJU" });
  body.appendChild(table);
  body.appendChild(koreksiBtn);
  body.appendChild(setujuBtn);

  // Floating Inspector with decoy doc tab pill buttons (the exact live bug!)
  const fi = makeNode("DIV", { id: "verdok-pdf-inspector" });
  const fiTrPill = makeNode("BUTTON", { innerText: "Daftar Nilai SLTA\nZ" });
  const fiSlPill = makeNode("BUTTON", { innerText: "Surat Lamaran\nX" });
  fi.appendChild(fiTrPill);
  fi.appendChild(fiSlPill);
  body.appendChild(fi);

  const href = "https://verifikasi-sscasn.bkn.go.id/portal/verification/Supervisor/2ebb3c23-e7db-11f1-961f-005056b4b9fa/detail";
  const sandbox = {
    window: null,
    document: {
      title: "SSC-ASN | Verifikasi",
      body,
      documentElement: makeNode("HTML"),
      head: makeNode("HEAD"),
      getElementById: (id) => (body.id === id ? body : body.querySelectorAll(`[id="${id}"]`)[0] || null),
      createElement: (tag) => makeNode(tag),
      querySelectorAll: (sel) => body.querySelectorAll(sel),
      querySelector: (sel) => body.querySelector(sel),
      contains: (n) => body.contains(n),
      addEventListener() {},
      removeEventListener() {},
    },
    location: { href, pathname: new URL(href).pathname, search: "", hash: "" },
    chrome: {
      runtime: { onMessage: { addListener: (fn) => listeners.push(fn) }, sendMessage: async () => ({}) },
      storage: { local: { get: (_k, cb) => cb?.({}), set() {}, remove() {} }, onChanged: { addListener() {} } },
    },
    MutationObserver: class { observe() {} disconnect() {} },
    Event: class { constructor(t) { this.type = t; } },
    console, setTimeout, clearTimeout, setInterval, clearInterval, URL, Date, RegExp, Map, Set, Array, Object, String, Number, Boolean, Math, Promise, JSON,
  };
  sandbox.window = sandbox;
  sandbox.window.location = sandbox.location;
  sandbox.window.addEventListener = () => {};
  sandbox.window.getComputedStyle = () => ({ display: "block", visibility: "visible", opacity: "1" });
  vm.runInNewContext(readExt("content.js"), sandbox, { filename: "content.js" });

  const send = (msg) => new Promise((resolve) => {
    for (const fn of listeners) fn(msg, {}, resolve);
  });

  // 1. EXTRACT_SSCASN_DATA must ignore Floating Inspector pill buttons and pick Lihat::*
  const ext = await send({ type: "EXTRACT_SSCASN_DATA" });
  assert.equal(ext.ok, true);
  assert.equal(ext.data.verifikator_status, "MS");
  assert.equal(ext.data.verifikator_nama, "NOVITA RUMAPEA");
  const modalDocs = ext.data.docs.filter((d) => d.mode === "modal_button");
  assert.deepEqual(
    [...modalDocs.map((d) => d.buttonText)],
    ["Lihat::transkrip", "Lihat::surat_lamaran"]
  );

  // 2. SET_SLTA_SIDE_BY_SIDE must bind BOTH panes even when Transkrip is magnified (1x1) & labeled transkrip_slta
  const sbs = await send({ type: "SET_SLTA_SIDE_BY_SIDE", enabled: true });
  assert.equal(sbs.ok, true);
  assert.equal(sbs.active, true);
  const overlay = sandbox.document.getElementById("verdok-sbs-overlay");
  assert.ok(overlay, "overlay must exist");
  const trPane = overlay.querySelector('[data-verdok-sbs-pane="transkrip"]');
  const slPane = overlay.querySelector('[data-verdok-sbs-pane="surat_lamaran"]');
  assert.equal(trPane.querySelector("iframe").dataset.verdokOriginalUrl, "blob:https://verifikasi-sscasn.bkn.go.id/orig-tr");
  assert.equal(trPane.querySelector("iframe").dataset.verdokAnnotatedUrl, "blob:https://verifikasi-sscasn.bkn.go.id/ann-tr");
  assert.equal(slPane.querySelector("iframe").dataset.verdokOriginalUrl, "blob:https://verifikasi-sscasn.bkn.go.id/orig-sl");
  const pill = overlay.querySelector('[data-verdok-sbs-summary-pill="1"]');
  assert.equal(pill.textContent, "✓ Verifikator: MS • NOVITA RUMAPEA · 21-12-2026 22:50");
  assert.equal(overlay.querySelector('[data-verdok-sbs-draft="1"]').disabled, false);
  assert.equal(overlay.querySelector('[data-verdok-sbs-submit="1"]').disabled, false);
  assert.equal(fiTrPill._clicked || 0, 0);
  assert.equal(fiSlPill._clicked || 0, 0);
  assert.equal(linkTr._clicked || 0, 0);
  assert.equal(linkSl._clicked || 0, 0);
});

function loadSupervisiController({ standbyCount = 2, multiTab = true, skipClosed = true, initialTab }) {
  const src = readExt("sidepanel.js");
  const startMarker = "// ==================== TAB 2: SUPERVISI CONTROLLER ====================";
  const idx = src.indexOf(startMarker);
  assert.ok(idx >= 0, "supervisi controller marker must exist in sidepanel.js");
  const supCode = src.slice(idx);

  const elements = new Map();
  const makeEl = (id, init = {}) => {
    const classes = new Set((init.className || "").split(/\s+/).filter(Boolean));
    const listeners = new Map();
    const el = {
      id,
      value: init.value ?? "",
      checked: Boolean(init.checked),
      innerHTML: "",
      textContent: "",
      className: init.className || "",
      options: [],
      children: [],
      style: {},
      classList: {
        add: (...cs) => cs.forEach((c) => classes.add(c)),
        remove: (...cs) => cs.forEach((c) => classes.delete(c)),
        contains: (c) => classes.has(c),
        toggle: (c, f) => (f === undefined ? (classes.has(c) ? classes.delete(c) : classes.add(c)) : f ? classes.add(c) : classes.delete(c)),
      },
      addEventListener: (ev, fn) => listeners.set(ev, [...(listeners.get(ev) || []), fn]),
      dispatchEvent: (ev) => (listeners.get(ev.type) || []).forEach((fn) => fn(ev)),
      appendChild: (ch) => { el.children.push(ch); return ch; },
    };
    elements.set(id, el);
    return el;
  };
  for (const id of [
    "tab-supervisi", "supBtnModeSlta", "supBtnModeS1", "supWrapS1Jabatan", "supAutoTitle",
    "supPoolBatchInput",
    "supBtnToggleAuto", "supAutoStatus", "supInStartUrl", "supMultiTabBadge",
    "supSelStatusFilter", "supChkMultiTab", "supInStandbyCount", "supChkSkipClosed",
    "supChkOcrKtp", "supChkOcrTranskrip", "supChkOcrLamaran", "supChkAutoHighlight",
    "supChkAutoMagnifier", "supChkSideBySide", "supChkNotifSound",
    "supLoader", "supLoaderText", "supResults", "supVerifStatusVal", "supVerifActorVal",
    "supShortcutList", "supShortcutBadge", "supBtnResetSkipped",
  ]) {
    makeEl(id);
  }

  let nextTabId = 100;
  const tabs = new Map([[initialTab.id, { ...initialTab }]]);
  const createdTabs = [];
  const removedTabs = [];
  const sentMessages = [];
  let tabStateHandler = () => ({ ok: false });
  const storageData = {
    supMultiTab: multiTab,
    supStandbyCount: standbyCount,
    supSkipClosed: skipClosed,
    supOcrKtp: false,
    supOcrTranskrip: false,
    supOcrLamaran: false,
    supNotifSound: false,
  };
  const onRemovedListeners = [];
  const onActivatedListeners = [];

  const sandbox = {
    $: (id) => elements.get(id) || null,
    RULES: { jabatan: [] },
    OCR_SERVER: "http://127.0.0.1:8765",
    checkOcrHealth: async () => false,
    copyText: async () => {},
    showToast: () => {},
    base64ToFile: async () => null,
    applyVisualHighlightsAsync: async () => {},
    document: { addEventListener() {}, createElement: () => makeEl("_tmp") },
    window: {},
    chrome: {
      tabs: {
        query: async (q) => {
          if (q?.active) {
            const first = tabs.get(initialTab.id) || [...tabs.values()][0];
            return first ? [first] : [];
          }
          return [...tabs.values()];
        },
        get: async (id) => tabs.get(id) || null,
        create: async (opts) => {
          const nt = { id: ++nextTabId, url: opts.url, active: Boolean(opts.active), windowId: opts.windowId ?? 1 };
          tabs.set(nt.id, nt);
          createdTabs.push({ ...nt });
          return nt;
        },
        remove: async (id) => {
          removedTabs.push(id);
          tabs.delete(id);
          for (const fn of onRemovedListeners) fn(id, { windowId: 1 });
        },
        sendMessage: async (tabId, msg) => {
          sentMessages.push({ tabId, msg });
          return tabStateHandler(tabId, msg);
        },
        onRemoved: { addListener: (fn) => onRemovedListeners.push(fn) },
        onActivated: { addListener: (fn) => onActivatedListeners.push(fn) },
      },
      storage: {
        local: {
          get: (_keys, cb) => cb?.({ ...storageData }),
          set: (obj) => Object.assign(storageData, obj),
        },
      },
      runtime: { onMessage: { addListener() {} } },
      scripting: { executeScript: async () => {} },
    },
    URL, Date, RegExp, Map, Set, Array, Object, String, Number, Boolean, Math, Promise, JSON,
    setTimeout, clearTimeout,
    setInterval: () => 1,
    clearInterval: () => {},
    console,
  };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(supCode, sandbox, { filename: "sidepanel.js#supervisi" });

  return {
    sandbox,
    elements,
    tabs,
    createdTabs,
    removedTabs,
    sentMessages,
    setHandler: (fn) => { tabStateHandler = fn; },
    closeTab: (id) => {
      tabs.delete(id);
      for (const fn of onRemovedListeners) fn(id, { windowId: 1 });
    },
  };
}

test("Supervisi Multi-Tab opens tab ke-2 only after tab ke-1 confirms detailReady applicant, excludes active NIKs, and caps at target", async () => {
  const LIST_URL = "https://verifikasi-sscasn.bkn.go.id/portal/verification/Supervisor/2ebb3c23-e7db-11f1-961f-005056b4b9fa";
  const DETAIL_URL = `${LIST_URL}/detail`;
  const env = loadSupervisiController({
    standbyCount: 2,
    multiTab: true,
    skipClosed: true,
    initialTab: { id: 10, url: LIST_URL, windowId: 1 },
  });

  const tabPages = new Map([
    [10, { pageType: "supervisor_list", url: LIST_URL, filterActive: true, rowCount: 2, detailReady: false, applicantKey: "" }],
  ]);
  const clickLog = [];
  env.setHandler((tabId, msg) => {
    if (msg.type === "SUP_GET_PAGE_STATE") {
      return { ok: true, state: { ...tabPages.get(tabId) } };
    }
    if (msg.type === "SUP_CLICK_TOP_CEK_ULANG") {
      clickLog.push({ tabId, excludeNiks: [...(msg.excludeNiks || [])], excludeRegs: [...(msg.excludeRegs || [])] });
      const idx = clickLog.length;
      return { ok: true, nik: `100000000000000${idx}`, noRegister: `900000000000${idx}`, nama: `PELAMAR ${idx}` };
    }
    if (msg.type === "EXTRACT_SSCASN_DATA") {
      const st = tabPages.get(tabId);
      return { ok: true, data: st?.pageData || { nik: "", nama: "", formasi: "Umum", docs: [] } };
    }
    return { ok: true };
  });

  // Start Auto Supervisi: only tab 1 (1/2) anchored, NO tab 2 spawned yet
  env.sandbox.supToggleAuto();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(env.createdTabs.length, 0, "must NOT open tab 2 right after clicking CEK ULANG on tab 1");
  assert.equal(clickLog.length, 1);
  assert.equal(env.sandbox.supTabPool.size, 1);
  assert.equal(env.elements.get("supMultiTabBadge").textContent, "1/2");

  // While tab 1 is still on list (navigating), next tick must NOT double-click or open tab 2
  await env.sandbox.supAutoTick();
  assert.equal(clickLog.length, 1, "must wait for navigation without double-clicking");
  assert.equal(env.createdTabs.length, 0, "must still NOT open tab 2 before tab 1 enters /detail");

  // Now tab 1 lands on /detail and confirms applicant #1
  tabPages.set(10, {
    pageType: "supervisor_detail",
    url: DETAIL_URL,
    detailReady: true,
    applicantKey: "1000000000000001",
    pageData: { nik: "1000000000000001", no_register: "9000000000001", nama: "PELAMAR 1", formasi: "Umum", docs: [] },
  });
  await env.sandbox.supAutoTick();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(env.createdTabs.length, 1, "tab 2 MUST open once tab 1 confirms detailReady applicant");
  assert.equal(env.createdTabs[0].active, false, "tab 2 should open in background");
  const tab2Id = env.createdTabs[0].id;
  assert.equal(env.sandbox.supTabPool.size, 2);
  assert.equal(env.elements.get("supMultiTabBadge").textContent, "2/2");

  // Tab 2 searches list -> must exclude applicant #1!
  tabPages.set(tab2Id, { pageType: "supervisor_list", url: LIST_URL, filterActive: true, rowCount: 1, detailReady: false, applicantKey: "" });
  await env.sandbox.supAutoTick();
  assert.equal(clickLog.length, 2);
  assert.equal(clickLog[1].tabId, tab2Id);
  assert.ok(clickLog[1].excludeNiks.includes("1000000000000001"), "tab 2 must exclude tab 1 NIK");
  assert.ok(clickLog[1].excludeRegs.includes("9000000000001"), "tab 2 must exclude tab 1 noRegister");

  // Tab 2 confirms applicant #2 -> pool is full (2/2), NO tab 3 opens!
  tabPages.set(tab2Id, {
    pageType: "supervisor_detail",
    url: DETAIL_URL,
    detailReady: true,
    applicantKey: "1000000000000002",
    pageData: { nik: "1000000000000002", no_register: "9000000000002", nama: "PELAMAR 2", formasi: "Umum", docs: [] },
  });
  await env.sandbox.supAutoTick();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(env.createdTabs.length, 1, "must NOT open tab 3 when standbyCount=2 is already full");

  // Close tab 1 -> pool drops to 1/2 -> next tick spawns exactly 1 replacement tab 3 excluding both #1 and #2
  env.closeTab(10);
  assert.equal(env.sandbox.supTabPool.size, 1);
  assert.equal(env.elements.get("supMultiTabBadge").textContent, "1/2");
  await env.sandbox.supAutoTick();
  assert.equal(env.createdTabs.length, 2, "must spawn 1 replacement tab after tab 1 is closed");
  const tab3Id = env.createdTabs[1].id;
  tabPages.set(tab3Id, { pageType: "supervisor_list", url: LIST_URL, filterActive: true, rowCount: 1, detailReady: false, applicantKey: "" });
  await env.sandbox.supAutoTick();
  assert.ok(clickLog[2].excludeNiks.includes("1000000000000001"));
  assert.ok(clickLog[2].excludeNiks.includes("1000000000000002"));
});

test("Supervisi Multi-Tab with 3 tab target spawns strictly 1 tab per confirmed applicant", async () => {
  const LIST_URL = "https://verifikasi-sscasn.bkn.go.id/portal/verification/Supervisor/2ebb3c23-e7db-11f1-961f-005056b4b9fa";
  const DETAIL_URL = `${LIST_URL}/detail`;
  const env = loadSupervisiController({
    standbyCount: 3,
    multiTab: true,
    initialTab: { id: 20, url: LIST_URL, windowId: 1 },
  });
  const tabPages = new Map([
    [20, { pageType: "supervisor_list", url: LIST_URL, filterActive: true, rowCount: 3, detailReady: false, applicantKey: "" }],
  ]);
  let n = 0;
  env.setHandler((tabId, msg) => {
    if (msg.type === "SUP_GET_PAGE_STATE") return { ok: true, state: { ...tabPages.get(tabId) } };
    if (msg.type === "SUP_CLICK_TOP_CEK_ULANG") {
      n += 1;
      return { ok: true, nik: `200000000000000${n}`, noRegister: `800000000000${n}`, nama: `P${n}` };
    }
    if (msg.type === "EXTRACT_SSCASN_DATA") return { ok: true, data: tabPages.get(tabId)?.pageData || { formasi: "Umum", docs: [] } };
    return { ok: true };
  });

  env.sandbox.supToggleAuto();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(env.createdTabs.length, 0);

  // Confirm tab 1 -> only tab 2 opens
  tabPages.set(20, { pageType: "supervisor_detail", url: DETAIL_URL, detailReady: true, applicantKey: "2000000000000001", pageData: { nik: "2000000000000001", formasi: "Umum", docs: [] } });
  await env.sandbox.supAutoTick();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(env.createdTabs.length, 1);

  // Tab 2 still searching -> tab 3 must NOT open yet
  const t2 = env.createdTabs[0].id;
  tabPages.set(t2, { pageType: "supervisor_list", url: LIST_URL, filterActive: true, rowCount: 2, detailReady: false, applicantKey: "" });
  await env.sandbox.supAutoTick();
  assert.equal(env.createdTabs.length, 1);

  // Confirm tab 2 -> now tab 3 opens
  tabPages.set(t2, { pageType: "supervisor_detail", url: DETAIL_URL, detailReady: true, applicantKey: "2000000000000002", pageData: { nik: "2000000000000002", formasi: "Umum", docs: [] } });
  await env.sandbox.supAutoTick();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(env.createdTabs.length, 2);
  assert.equal(env.elements.get("supMultiTabBadge").textContent, "3/3");
});

test("Floating inspector displays Keputusan Verifikator MS/TMS, verifier name, and clear TMS reason", async () => {
  const html = readExt("sidepanel.html");
  assert.match(html, /id="supCompareCard"/);
  assert.match(html, /id="supVerifAlasanVal"/);
  const sidepanelSrc = readExt("sidepanel.js");
  assert.match(sidepanelSrc, /verifikatorAlasan:\s*verifAlasan/);
  assert.match(sidepanelSrc, /verifikatorDocReasons:\s*verifDocReasons/);

  const makeEl = (tag = "DIV", props = {}) => {
    const children = [];
    const attrs = new Map();
    const classes = new Set((props.className || "").split(/\s+/).filter(Boolean));
    const el = {
      tagName: tag.toUpperCase(),
      nodeType: 1,
      id: props.id || "",
      innerText: props.innerText || "",
      textContent: props.textContent ?? props.innerText ?? "",
      value: props.value || "",
      disabled: Boolean(props.disabled),
      dataset: { ...(props.dataset || {}) },
      style: {},
      offsetParent: props.offsetParent === undefined ? {} : props.offsetParent,
      parentElement: null,
      children,
      classList: {
        add: (...cs) => cs.forEach((c) => classes.add(c)),
        remove: (...cs) => cs.forEach((c) => classes.delete(c)),
        contains: (c) => classes.has(c),
        toggle: (c, f) => (f === undefined ? (classes.has(c) ? classes.delete(c) : classes.add(c)) : f ? classes.add(c) : classes.delete(c)),
      },
      get className() { return [...classes].join(" "); },
      set className(v) { classes.clear(); String(v || "").split(/\s+/).filter(Boolean).forEach((c) => classes.add(c)); },
      get innerHTML() { return ""; },
      set innerHTML(v) { if (v === "") children.length = 0; },
      appendChild(ch) {
        if (!ch) return ch;
        ch.parentElement = el;
        children.push(ch);
        return ch;
      },
      remove() {
        if (el.parentElement) {
          const idx = el.parentElement.children.indexOf(el);
          if (idx >= 0) el.parentElement.children.splice(idx, 1);
        }
      },
      setAttribute(k, v) {
        attrs.set(k, String(v));
        if (k === "id") el.id = String(v);
        if (k === "class") el.className = String(v);
        if (k.startsWith("data-")) {
          const dk = k.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
          el.dataset[dk] = String(v);
        }
      },
      getAttribute(k) {
        if (k === "id") return el.id;
        if (k === "class") return el.className;
        return attrs.get(k) ?? null;
      },
      hasAttribute(k) { return attrs.has(k); },
      addEventListener() {},
      removeEventListener() {},
      closest(sel) {
        let cur = el;
        while (cur) {
          if (matches(cur, sel)) return cur;
          cur = cur.parentElement;
        }
        return null;
      },
      contains(target) {
        let cur = target;
        while (cur) {
          if (cur === el) return true;
          cur = cur.parentElement;
        }
        return false;
      },
      querySelectorAll(sel) {
        const out = [];
        const walk = (n) => {
          for (const ch of n.children || []) {
            if (sel.split(",").some((p) => matches(ch, p.trim()))) out.push(ch);
            walk(ch);
          }
        };
        walk(el);
        return out;
      },
      querySelector(sel) { return el.querySelectorAll(sel)[0] || null; },
      getBoundingClientRect() { return { x: 0, y: 0, width: 380, height: 480, top: 0, left: 0, right: 380, bottom: 480 }; },
    };
    return el;
  };
  const matches = (el, sel) => {
    if (!el || !sel) return false;
    const s = sel.trim();
    if (s.startsWith("#")) return el.id === s.slice(1);
    const attrMatches = [...s.matchAll(/\[([^\]=]+)(?:="([^"]*)")?\]/g)];
    let rest = s.replace(/\[[^\]]+\]/g, "");
    const clsMatches = [...rest.matchAll(/\.([a-zA-Z0-9_-]+)/g)].map((m) => m[1]);
    rest = rest.replace(/\.[a-zA-Z0-9_-]+/g, "");
    if (rest && el.tagName !== rest.toUpperCase()) return false;
    if (clsMatches.some((c) => !el.classList.contains(c))) return false;
    for (const m of attrMatches) {
      const val = el.getAttribute(m[1]);
      if (m[2] !== undefined ? val !== m[2] : !val) return false;
    }
    return true;
  };

  const runScenario = async (bodyText, updateMsg = null) => {
    const listeners = [];
    const body = makeEl("BODY", { innerText: bodyText });
    const href = "https://verifikasi-sscasn.bkn.go.id/portal/verification/Supervisor/2ebb3c23-e7db-11f1-961f-005056b4b9fa/detail";
    const sandbox = {
      window: null,
      document: {
        title: "SSC-ASN | Verifikasi",
        body,
        documentElement: makeEl("HTML"),
        head: makeEl("HEAD"),
        getElementById: (id) => (body.id === id ? body : body.querySelectorAll(`[id="${id}"]`)[0] || null),
        createElement: (tag) => makeEl(tag),
        querySelectorAll: (sel) => body.querySelectorAll(sel),
        querySelector: (sel) => body.querySelector(sel),
        contains: (n) => body.contains(n),
        addEventListener() {},
        removeEventListener() {},
      },
      location: { href, pathname: new URL(href).pathname, search: "", hash: "" },
      chrome: {
        runtime: { onMessage: { addListener: (fn) => listeners.push(fn) }, sendMessage: async () => ({}) },
        storage: { local: { get: (_k, cb) => cb?.({}), set() {}, remove() {} }, onChanged: { addListener() {} } },
      },
      MutationObserver: class { observe() {} disconnect() {} },
      Event: class { constructor(t) { this.type = t; } },
      console, setTimeout, clearTimeout, setInterval, clearInterval, URL, Date, RegExp, Map, Set, Array, Object, String, Number, Boolean, Math, Promise, JSON,
    };
    sandbox.window = sandbox;
    sandbox.window.location = sandbox.location;
    sandbox.window.addEventListener = () => {};
    sandbox.window.getComputedStyle = () => ({ display: "block", visibility: "visible", opacity: "1" });
    vm.runInNewContext(readExt("content.js"), sandbox, { filename: "content.js" });
    const send = (msg) => new Promise((resolve) => {
      for (const fn of listeners) fn(msg, {}, resolve);
    });
    const ext = await send({ type: "EXTRACT_SSCASN_DATA" });
    await send(updateMsg || {
      type: "UPDATE_FLOATING_INSPECTOR",
      applicantKey: "1234567890123456",
      applicantNama: ext.data.nama || "NADYA PUAN MAHARANI",
      jenjang: "SLTA",
      formasi: "Umum",
      mode: "replace",
      verifikatorStatus: ext.data.verifikator_status,
      verifikatorNama: ext.data.verifikator_nama,
      verifikatorWaktu: ext.data.verifikator_waktu,
      verifikatorAlasan: ext.data.verifikator_alasan,
      verifikatorDocReasons: ext.data.verifikator_doc_reasons,
      alasanSupervisi: ext.data.koreksi_info?.alasan_supervisi || "",
      docs: {
        transkrip: { docType: "transkrip_slta", findings: [{ severity: "MS", title: "Scan Berwarna" }] },
      },
    });
    const card = sandbox.document.getElementById("verdok-pdf-inspector");
    return { ext, card, send };
  };

  // 1. TMS with multi-line message + timestamp + previous supervisor note
  const tms = await runScenario([
    "NADYA PUAN MAHARANI",
    "SELESAI\u00a0-\u00a0TMS",
    "Verifikasi oleh DESTRIA 28-12-2026 09:15 TMS",
    "Alasan tidak lulus verifikasi :",
    "1. Surat lamaran tidak sesuai format yang dipersyaratkan.",
    "2. Meterai tidak terlihat utuh.",
    "Supervisi oleh ADMIN 28-12-2026 11:00 Butuh Koreksi",
    "Alasan tidak lulus supervisi :",
    "Mohon periksa ulang meterai",
  ].join("\n"));

  assert.equal(tms.ext.data.verifikator_status, "TMS");
  assert.equal(tms.ext.data.verifikator_nama, "DESTRIA");
  assert.equal(tms.ext.data.verifikator_waktu, "28-12-2026 09:15");
  assert.equal(
    tms.ext.data.verifikator_alasan,
    "1. Surat lamaran tidak sesuai format yang dipersyaratkan.\n2. Meterai tidak terlihat utuh."
  );
  assert.equal(tms.ext.data.koreksi_info.alasan_supervisi, "Mohon periksa ulang meterai");
  assert.ok(tms.card, "floating inspector must render");
  const tmsBox = tms.card.querySelector('[data-verdok-fi-verif="true"]');
  assert.ok(tmsBox, "verifikator banner must render");
  assert.equal(tmsBox.classList.contains("is-tms"), true);
  assert.equal(tmsBox.querySelector('[data-verdok-fi-verif-field="status"]').textContent, "⚠ TMS");
  assert.equal(tmsBox.querySelector('[data-verdok-fi-verif-field="nama"]').textContent, "DESTRIA");
  assert.match(tmsBox.querySelector('[data-verdok-fi-verif-field="waktu"]').textContent, /28-12-2026 09:15/);
  assert.equal(
    tmsBox.querySelector('[data-verdok-fi-verif-field="alasan"]').textContent,
    "1. Surat lamaran tidak sesuai format yang dipersyaratkan.\n2. Meterai tidak terlihat utuh."
  );
  assert.ok(tmsBox.querySelector('[data-verdok-fi-action="copy-verif-reason"]'), "copy button should be visible for TMS reason");
  assert.ok(tmsBox.querySelector('[data-verdok-fi-verif-field="alasan_supervisi"]'), "supervisi note should render");

  // 2. MS case has green banner and NO red reason box
  const ms = await runScenario([
    "BINTANG MAYLIN MARBUN",
    "SELESAI\u00a0-\u00a0MS",
    "Verifikasi oleh NOVITA RUMAPEA21-12-2026 22:50MS",
  ].join("\n"));
  const msBox = ms.card.querySelector('[data-verdok-fi-verif="true"]');
  assert.equal(msBox.classList.contains("is-ms"), true);
  assert.equal(msBox.querySelector('[data-verdok-fi-verif-field="status"]').textContent, "✓ MS");
  assert.equal(msBox.querySelector('[data-verdok-fi-verif-field="nama"]').textContent, "NOVITA RUMAPEA");
  assert.equal(msBox.querySelector('[data-verdok-fi-verif-field="reason_box"]'), null);

  // 3. TMS with NO message shows explicit fallback note
  const tmsEmpty = await runScenario([
    "CONTOH PELAMAR",
    "SELESAI - TMS",
    "Verifikasi oleh DESTRIA",
  ].join("\n"));
  const emptyBox = tmsEmpty.card.querySelector('[data-verdok-fi-verif="true"]');
  assert.equal(emptyBox.classList.contains("is-tms"), true);
  assert.match(
    emptyBox.querySelector('[data-verdok-fi-verif-field="alasan_empty"]').textContent,
    /belum terbaca/i
  );
});

test("evaluateSupervisiConclusion accurately evaluates TMS and MS cases", () => {
  const ctx = { window: undefined, globalThis: undefined };
  ctx.globalThis = ctx;
  vm.runInNewContext(readExt("rules_engine.js"), ctx, { filename: "rules_engine.js" });
  const engine = ctx.VerdokRulesEngine;
  assert.equal(typeof engine.evaluateSupervisiConclusion, "function");

  const okDoc = (ocrData, label) => ({ status: "ok", label, ocrData, error: "" });
  const cleanKtp = okDoc({ ok: true, page_count: 1, findings: [{ severity: "MS", title: "OCR e-KTP Terbaca" }] }, "e-KTP");
  const cleanLamaran = okDoc({
    ok: true,
    page_count: 2,
    quality: { any_color: true, max_color_ratio: 0.05, any_meterai_patch: true },
    surat_lamaran_auth: {
      meterai: { confidence: "high", kind: "meterai_tempel" },
      signature: { confidence: "high", kind: "wet", ink_color: "black" },
    },
    findings: [
      { severity: "MS", title: "Scan Berwarna Terdeteksi" },
      { severity: "MS", title: "Jumlah Halaman: 2 halaman" },
      { severity: "MS", title: "Tujuan Surat ke Menteri Hukum RI Sesuai" },
      { severity: "MS", title: "Struktur Pernyataan SSCASN Terdeteksi (11/11 butir terbaca OCR)" },
      { severity: "MS", title: "Meterai Tempel Rp10.000 Terkonfirmasi" },
      { severity: "MS", title: "Tanda Tangan Basah (Tinta Hitam) Terkonfirmasi" },
    ],
  }, "Surat Lamaran");
  const cleanTranskripColor = okDoc({
    ok: true,
    doc_type: "transkrip_slta",
    page_count: 1,
    quality: { any_color: true, max_color_ratio: 0.06, any_bottom_stamp: true },
    checks: { title_ok: true, title_matched: "DAFTAR NILAI", bottom_stamp: true, transkrip_tte: false, skhu_detected: false },
    cross_check: { fields: { nama: { status: "match" }, tgl_lahir: { status: "match" }, nik: { status: "match" } } },
    findings: [
      { severity: "MS", title: "Scan Berwarna Terdeteksi" },
      { severity: "MS", title: "Judul Dokumen Sesuai (DAFTAR NILAI)" },
      { severity: "MS", title: "Cap Stempel Bagian Bawah Terdeteksi" },
    ],
  }, "Transkrip / Daftar Nilai");
  const bwTranskrip = okDoc({
    ok: true,
    doc_type: "transkrip_slta",
    page_count: 1,
    quality: { any_color: false, max_color_ratio: 0.0002, any_bottom_stamp: false },
    checks: { title_ok: true, title_matched: "DAFTAR NILAI", bottom_stamp: false, transkrip_tte: false },
    findings: [
      { severity: "TMS", title: "Terdeteksi Scan Hitam-Putih / Fotokopi", tms_id: "3d" },
      { severity: "MS", title: "Judul Dokumen Sesuai (DAFTAR NILAI)" },
      { severity: "WARN", title: "Cap Stempel / TTE Bagian Bawah Tidak Terdeteksi", tms_id: "3i" },
    ],
  }, "Transkrip / Daftar Nilai");
  const msAge = [{ severity: "MS", title: "USIA MS — 22 thn 4 bln 0 hr per 27 Nov 2026" }];
  const tmsAge = [{ severity: "TMS", title: "USIA TMS (Terlalu Tua) — 29 thn 1 bln 0 hr per 27 Nov 2026", tms_id: "3q" }];

  // 1. TMS 3d + actual B&W scan -> Hijau (BOLEH SETUJU)
  const r1 = engine.evaluateSupervisiConclusion({
    verifikatorStatus: "TMS",
    verifikatorAlasan: "TRANSKRIP / DAFTAR NILAI: DOKUMEN YANG DIUNGGAH BUKAN SCAN ASLI BERWARNA (FOTOKOPI / FOTOKOPI LEGALISIR / HITAM PUTIH)",
    jenjang: "SLTA",
    usiaChecks: msAge,
    docs: { ktp: cleanKtp, transkrip: bwTranskrip, surat_lamaran: cleanLamaran },
  });
  assert.equal(r1.tone, "ok");
  assert.equal(r1.action, "SETUJU");
  assert.equal(r1.stats.matched, 1);

  // 2. TMS 3d + strong color scan without legalisir -> Merah (KOREKSI)
  const r2 = engine.evaluateSupervisiConclusion({
    verifikatorStatus: "TMS",
    verifikatorAlasan: "TRANSKRIP / DAFTAR NILAI: DOKUMEN YANG DIUNGGAH BUKAN SCAN ASLI BERWARNA (FOTOKOPI / FOTOKOPI LEGALISIR / HITAM PUTIH)",
    jenjang: "SLTA",
    usiaChecks: msAge,
    docs: { ktp: cleanKtp, transkrip: cleanTranskripColor, surat_lamaran: cleanLamaran },
  });
  assert.equal(r2.tone, "koreksi");
  assert.equal(r2.action, "KOREKSI");
  assert.match(r2.recommendedNote, /tidak sesuai/i);

  // 3. TMS 3d + borderline color (0.8%, no wet stamp) -> Kuning (CEK_MANUAL), never false Merah!
  const borderlineTranskrip = okDoc({
    ok: true,
    doc_type: "transkrip_slta",
    page_count: 1,
    quality: { any_color: true, max_color_ratio: 0.008, any_bottom_stamp: false },
    checks: { title_ok: true, title_matched: "DAFTAR NILAI", bottom_stamp: false },
    findings: [{ severity: "MS", title: "Scan Berwarna Terdeteksi" }],
  }, "Transkrip / Daftar Nilai");
  const r3 = engine.evaluateSupervisiConclusion({
    verifikatorStatus: "TMS",
    verifikatorAlasan: "TRANSKRIP / DAFTAR NILAI: HITAM PUTIH",
    jenjang: "SLTA",
    usiaChecks: msAge,
    docs: { ktp: cleanKtp, transkrip: borderlineTranskrip, surat_lamaran: cleanLamaran },
  });
  assert.equal(r3.tone, "warn");
  assert.equal(r3.action, "CEK_MANUAL");

  // 4. TMS 3d + failed fetch -> Kuning (CEK_MANUAL)
  const r4 = engine.evaluateSupervisiConclusion({
    verifikatorStatus: "TMS",
    verifikatorAlasan: "TRANSKRIP / DAFTAR NILAI: HITAM PUTIH",
    jenjang: "SLTA",
    usiaChecks: msAge,
    docs: { ktp: cleanKtp, transkrip: { status: "failed", label: "Transkrip / Daftar Nilai", error: "timeout" }, surat_lamaran: cleanLamaran },
  });
  assert.equal(r4.tone, "warn");
  assert.equal(r4.action, "CEK_MANUAL");

  // 5. TMS batas usia + actual MS age -> Merah (KOREKSI)
  const r5 = engine.evaluateSupervisiConclusion({
    verifikatorStatus: "TMS",
    verifikatorAlasan: "BATAS USIA: USIA PELAMAR MELEBIHI 28 TAHUN",
    jenjang: "SLTA",
    usiaChecks: msAge,
    docs: { ktp: cleanKtp, transkrip: cleanTranskripColor, surat_lamaran: cleanLamaran },
  });
  assert.equal(r5.tone, "koreksi");
  assert.equal(r5.action, "KOREKSI");

  // 6. TMS batas usia + actual TMS age -> Hijau (SETUJU)
  const r6 = engine.evaluateSupervisiConclusion({
    verifikatorStatus: "TMS",
    verifikatorAlasan: "BATAS USIA: USIA PELAMAR MELEBIHI 28 TAHUN",
    jenjang: "SLTA",
    usiaChecks: tmsAge,
    docs: { ktp: cleanKtp, transkrip: cleanTranskripColor, surat_lamaran: cleanLamaran },
  });
  assert.equal(r6.tone, "ok");
  assert.equal(r6.action, "SETUJU");

  // 7. TMS tidak ada cap stempel + colored stamp detected -> Merah (KOREKSI)
  const r7 = engine.evaluateSupervisiConclusion({
    verifikatorStatus: "TMS",
    verifikatorAlasan: "TRANSKRIP / DAFTAR NILAI: TIDAK ADA PENGESAHAN / TIDAK ADA CAP BASAH",
    jenjang: "SLTA",
    usiaChecks: msAge,
    docs: { ktp: cleanKtp, transkrip: cleanTranskripColor, surat_lamaran: cleanLamaran },
  });
  assert.equal(r7.tone, "koreksi");
  assert.equal(r7.action, "KOREKSI");

  // 8. TMS tidak ada cap stempel + OCR WARN not detected -> Kuning (CEK_MANUAL, never auto-SETUJU!)
  const noStampWarnDoc = okDoc({
    ok: true,
    doc_type: "transkrip_slta",
    page_count: 1,
    quality: { any_color: true, max_color_ratio: 0.04, any_bottom_stamp: false },
    checks: { title_ok: true, bottom_stamp: false, transkrip_tte: false },
    findings: [{ severity: "WARN", title: "Cap Stempel / TTE Bagian Bawah Tidak Terdeteksi", tms_id: "3i" }],
  }, "Transkrip / Daftar Nilai");
  const r8 = engine.evaluateSupervisiConclusion({
    verifikatorStatus: "TMS",
    verifikatorAlasan: "TRANSKRIP / DAFTAR NILAI: TIDAK ADA CAP BASAH",
    jenjang: "SLTA",
    usiaChecks: msAge,
    docs: { ktp: cleanKtp, transkrip: noStampWarnDoc, surat_lamaran: cleanLamaran },
  });
  assert.equal(r8.tone, "warn");
  assert.equal(r8.action, "CEK_MANUAL");

  // 9. TMS SKL/SKHUN + official title detected -> Merah (KOREKSI)
  const r9 = engine.evaluateSupervisiConclusion({
    verifikatorStatus: "TMS",
    verifikatorAlasan: "TRANSKRIP / DAFTAR NILAI: HANYA MELAMPIRKAN SKHUN/SHUN",
    jenjang: "SLTA",
    usiaChecks: msAge,
    docs: { ktp: cleanKtp, transkrip: cleanTranskripColor, surat_lamaran: cleanLamaran },
  });
  assert.equal(r9.tone, "koreksi");
  assert.equal(r9.action, "KOREKSI");

  // 10. TMS tidak ada meterai + high-confidence meterai detected -> Merah (KOREKSI)
  const r10 = engine.evaluateSupervisiConclusion({
    verifikatorStatus: "TMS",
    verifikatorAlasan: "SURAT LAMARAN DAN SURAT PERNYATAAN: TIDAK DIBUBUHI METERAI TEMPEL ATAU E-METERAI Rp10.000,-",
    jenjang: "SLTA",
    usiaChecks: msAge,
    docs: { ktp: cleanKtp, transkrip: cleanTranskripColor, surat_lamaran: cleanLamaran },
  });
  assert.equal(r10.tone, "koreksi");
  assert.equal(r10.action, "KOREKSI");

  // 11. TMS mixed claims (1 match B&W + 1 contradict meterai) -> Kuning (CEK_MANUAL)
  const r11 = engine.evaluateSupervisiConclusion({
    verifikatorStatus: "TMS",
    verifikatorAlasan: "TRANSKRIP / DAFTAR NILAI: HITAM PUTIH\nSURAT LAMARAN: TIDAK DIBUBUHI METERAI",
    jenjang: "SLTA",
    usiaChecks: msAge,
    docs: { ktp: cleanKtp, transkrip: bwTranskrip, surat_lamaran: cleanLamaran },
  });
  assert.equal(r11.tone, "warn");
  assert.equal(r11.action, "CEK_MANUAL");

  // 12. MS applicant: all clean -> Hijau (SETUJU)
  const r12 = engine.evaluateSupervisiConclusion({
    verifikatorStatus: "MS",
    jenjang: "SLTA",
    usiaChecks: msAge,
    docs: { ktp: cleanKtp, transkrip: cleanTranskripColor, surat_lamaran: cleanLamaran },
  });
  assert.equal(r12.tone, "ok");
  assert.equal(r12.action, "SETUJU");

  // 13. MS applicant: hidden TMS (B&W scan or age TMS) -> Merah (KOREKSI)
  const r13 = engine.evaluateSupervisiConclusion({
    verifikatorStatus: "MS",
    jenjang: "SLTA",
    usiaChecks: tmsAge,
    docs: { ktp: cleanKtp, transkrip: cleanTranskripColor, surat_lamaran: cleanLamaran },
  });
  assert.equal(r13.tone, "koreksi");
  assert.equal(r13.action, "KOREKSI");
  assert.match(r13.recommendedNote, /seharusnya tms/i);

  // 14. MS applicant: has WARN or skipped doc -> Kuning (CEK_MANUAL)
  const r14 = engine.evaluateSupervisiConclusion({
    verifikatorStatus: "MS",
    jenjang: "SLTA",
    usiaChecks: msAge,
    docs: { ktp: { status: "skipped", label: "e-KTP" }, transkrip: cleanTranskripColor, surat_lamaran: cleanLamaran },
  });
  assert.equal(r14.tone, "warn");
  assert.equal(r14.action, "CEK_MANUAL");
});

test("Floating Inspector renders Kesimpulan Supervisi banner (Hijau/Merah/Kuning)", async () => {
  const html = readExt("sidepanel.html");
  assert.match(html, /id="supVerdictBox"/);
  assert.match(html, /id="supVerdictHeadline"/);

  const listeners = [];
  const makeNode = (tag = "DIV", props = {}) => {
    const children = [];
    const attrs = new Map();
    const classes = new Set((props.className || "").split(/\s+/).filter(Boolean));
    const el = {
      tagName: tag.toUpperCase(),
      nodeType: 1,
      id: props.id || "",
      innerText: props.innerText || "",
      textContent: props.textContent ?? props.innerText ?? "",
      dataset: { ...(props.dataset || {}) },
      style: {},
      classList: {
        add: (...cs) => cs.forEach((c) => classes.add(c)),
        remove: (...cs) => cs.forEach((c) => classes.delete(c)),
        contains: (c) => classes.has(c),
        toggle: (c, f) => (f === undefined ? (classes.has(c) ? classes.delete(c) : classes.add(c)) : f ? classes.add(c) : classes.delete(c)),
      },
      get className() { return [...classes].join(" "); },
      set className(v) { classes.clear(); String(v || "").split(/\s+/).filter(Boolean).forEach((c) => classes.add(c)); },
      appendChild(ch) {
        if (!ch) return ch;
        ch.parentElement = el;
        children.push(ch);
        return ch;
      },
      remove() {},
      setAttribute(k, v) {
        attrs.set(k, String(v));
        if (k === "id") el.id = String(v);
        if (k === "class") el.className = String(v);
      },
      getAttribute(k) {
        if (k === "id") return el.id;
        if (k === "class") return el.className;
        return attrs.get(k) ?? null;
      },
      addEventListener() {},
      querySelector(sel) {
        return el.querySelectorAll(sel)[0] || null;
      },
      querySelectorAll(sel) {
        const res = [];
        const walk = (node) => {
          for (const ch of node.children || []) {
            const am = sel.match(/^\[([a-z0-9-]+)="([^"]+)"\]$/i);
            if (am && ch.getAttribute(am[1]) === am[2]) res.push(ch);
            walk(ch);
          }
        };
        walk(el);
        return res;
      },
      children,
    };
    return el;
  };
  const body = makeNode("BODY", { innerText: "SELESAI - TMS\nVerifikasi oleh DESTRIA 28-12-2026 09:15 TMS" });
  const head = makeNode("HEAD");
  const byId = new Map();
  const origAppend = body.appendChild.bind(body);
  body.appendChild = (ch) => {
    if (ch?.id) byId.set(ch.id, ch);
    return origAppend(ch);
  };
  const href = "https://verifikasi-sscasn.bkn.go.id/portal/verification/Supervisor/2ebb3c23-e7db-11f1-961f-005056b4b9fa/detail";
  const sandbox = {
    window: null,
    document: {
      title: "SSC-ASN | Verifikasi",
      body,
      head,
      documentElement: makeNode("HTML"),
      createElement: (t) => makeNode(t),
      getElementById: (id) => byId.get(id) || null,
      querySelector: () => null,
      querySelectorAll: () => [],
      addEventListener() {},
    },
    location: { href, pathname: new URL(href).pathname, search: "", hash: "" },
    chrome: {
      runtime: { onMessage: { addListener: (fn) => listeners.push(fn) }, sendMessage: async () => ({}) },
      storage: { local: { get: (_k, cb) => cb?.({}), set() {}, remove() {} }, onChanged: { addListener() {} } },
    },
    MutationObserver: class { observe() {} disconnect() {} },
    Event: class { constructor(t) { this.type = t; } },
    console, setTimeout, clearTimeout, setInterval, clearInterval, URL, Date, RegExp, Map, Set, Array, Object, String, Number, Boolean, Math, Promise, JSON,
  };
  sandbox.window = sandbox;
  sandbox.window.location = sandbox.location;
  sandbox.window.addEventListener = () => {};
  sandbox.window.getComputedStyle = () => ({ display: "block", visibility: "visible", opacity: "1" });
  vm.runInNewContext(readExt("content.js"), sandbox, { filename: "content.js" });

  const send = (msg) => new Promise((resolve) => {
    for (const fn of listeners) fn(msg, {}, resolve);
  });

  await send({
    type: "UPDATE_FLOATING_INSPECTOR",
    applicantKey: "1234567890123456",
    applicantNama: "TEST PELAMAR",
    jenjang: "SLTA",
    verifikatorStatus: "TMS",
    verifikatorNama: "DESTRIA",
    verifikatorAlasan: "TRANSKRIP / DAFTAR NILAI: HITAM PUTIH",
    supervisiConclusion: {
      tone: "koreksi",
      action: "KOREKSI",
      headline: "⛔ KOREKSI — Pesan TMS Tidak Sesuai!",
      summary: "Scan asli berwarna terdeteksi tanpa indikasi legalisir.",
      details: [{ status: "contradict", label: "Bukan Scan Asli Berwarna", reason: "Scan berwarna 6.00% + cap stempel" }],
      recommendedNote: "Koreksi: Pesan TMS tidak sesuai.",
    },
    docs: {
      transkrip: { docType: "transkrip_slta", findings: [{ severity: "MS", title: "Scan Berwarna Terdeteksi" }] },
    },
  });

  const card = sandbox.document.getElementById("verdok-pdf-inspector");
  const concBox = card.querySelector('[data-verdok-fi-sup-verdict="true"]');
  assert.ok(concBox, "supervisi conclusion banner must render");
  assert.equal(concBox.classList.contains("is-koreksi"), true);
  assert.equal(concBox.getAttribute("data-verdok-fi-sup-action"), "KOREKSI");
  assert.equal(concBox.querySelector('[data-verdok-fi-sup-verdict-field="badge"]').textContent, "⛔ KOREKSI");
  assert.ok(concBox.querySelector('[data-verdok-fi-action="copy-sup-note"]'));
  assert.ok(concBox.querySelector('[data-verdok-fi-action="write-sup-note"]'));
});

test("Supervisi Tulis ke Keterangan clicks KOREKSI and writes into Catatan Koreksi (no double click or duplicates)", async () => {
  const listeners = [];
  const makeNode = (tag = "DIV", props = {}) => {
    const children = [];
    const attrs = new Map();
    const evs = new Map();
    const classes = new Set((props.className || "").split(/\s+/).filter(Boolean));
    const el = {
      tagName: tag.toUpperCase(),
      nodeType: 1,
      id: props.id || "",
      innerText: props.innerText || "",
      textContent: props.textContent ?? props.innerText ?? "",
      value: props.value || "",
      disabled: Boolean(props.disabled),
      readOnly: Boolean(props.readOnly),
      offsetParent: props.offsetParent === undefined ? {} : props.offsetParent,
      parentElement: null,
      dataset: { ...(props.dataset || {}) },
      style: {},
      _clicks: 0,
      _events: [],
      _focused: 0,
      classList: {
        add: (...cs) => cs.forEach((c) => classes.add(c)),
        remove: (...cs) => cs.forEach((c) => classes.delete(c)),
        contains: (c) => classes.has(c),
        toggle: (c, f) => (f === undefined ? (classes.has(c) ? classes.delete(c) : classes.add(c)) : f ? classes.add(c) : classes.delete(c)),
      },
      get className() { return [...classes].join(" "); },
      set className(v) { classes.clear(); String(v || "").split(/\s+/).filter(Boolean).forEach((c) => classes.add(c)); },
      appendChild(ch) {
        if (!ch) return ch;
        ch.parentElement = el;
        children.push(ch);
        return ch;
      },
      remove() {},
      setAttribute(k, v) {
        attrs.set(k, String(v));
        if (k === "id") el.id = String(v);
        if (k === "class") el.className = String(v);
      },
      getAttribute(k) {
        if (k === "id") return el.id;
        if (k === "class") return el.className;
        return attrs.get(k) ?? null;
      },
      hasAttribute(k) { return attrs.has(k); },
      addEventListener(type, fn) {
        if (!evs.has(type)) evs.set(type, []);
        evs.get(type).push(fn);
      },
      dispatchEvent(ev) {
        el._events.push(ev?.type || "");
        for (const fn of evs.get(ev?.type) || []) fn(ev);
      },
      click() {
        el._clicks += 1;
        for (const fn of evs.get("click") || []) fn({ preventDefault() {}, stopPropagation() {} });
      },
      focus() { el._focused += 1; },
      closest(sel) {
        let cur = el;
        while (cur) {
          if (sel === "[role='dialog']" && cur.getAttribute("role") === "dialog") return cur;
          if (sel === ".modal.show" && cur.classList.contains("modal") && cur.classList.contains("show")) return cur;
          if (sel.startsWith("#") && cur.id === sel.slice(1)) return cur;
          if (sel === "mat-dialog-container" && cur.tagName === "MAT-DIALOG-CONTAINER") return cur;
          cur = cur.parentElement;
        }
        return null;
      },
      querySelector(sel) { return el.querySelectorAll(sel)[0] || null; },
      querySelectorAll(sel) {
        const res = [];
        const parts = sel.split(",").map((s) => s.trim());
        const matchOne = (node, s) => {
          if (s === "button") return node.tagName === "BUTTON";
          if (s === "textarea") return node.tagName === "TEXTAREA";
          const am = s.match(/^\[([a-z0-9-]+)="([^"]+)"\]$/i);
          if (am) return node.getAttribute(am[1]) === am[2];
          if (/textarea\[placeholder\*='koreksi'/i.test(s)) {
            return node.tagName === "TEXTAREA" && /koreksi/i.test(node.getAttribute("placeholder") || "");
          }
          if (/textarea\[placeholder\*='catatan'/i.test(s)) {
            return node.tagName === "TEXTAREA" && /catatan/i.test(node.getAttribute("placeholder") || "");
          }
          if (/textarea\[placeholder\*='keterangan'/i.test(s)) {
            return node.tagName === "TEXTAREA" && /keterangan/i.test(node.getAttribute("placeholder") || "");
          }
          if (/\[role='dialog'\] textarea/i.test(s)) {
            return node.tagName === "TEXTAREA" && Boolean(node.closest("[role='dialog']"));
          }
          return false;
        };
        const walk = (node) => {
          for (const ch of node.children || []) {
            if (parts.some((p) => matchOne(ch, p))) res.push(ch);
            walk(ch);
          }
        };
        walk(el);
        return res;
      },
      children,
    };
    return el;
  };

  const body = makeNode("BODY", { innerText: "SELESAI - TMS\nVerifikasi oleh DESSY 27-12-2026 18:18 TMS" });
  const head = makeNode("HEAD");
  const byId = new Map();
  const origAppend = body.appendChild.bind(body);
  body.appendChild = (ch) => {
    if (ch?.id) byId.set(ch.id, ch);
    return origAppend(ch);
  };

  // Readonly textarea on page (should NEVER be written to)
  const readonlyTa = makeNode("TEXTAREA", { readOnly: true, value: "Alasan verifikator lama" });
  readonlyTa.setAttribute("placeholder", "Catatan");
  body.appendChild(readonlyTa);

  // Modal Catatan Koreksi (initially absent, mounted asynchronously when KOREKSI is clicked!)
  const dialog = makeNode("DIV");
  dialog.setAttribute("role", "dialog");
  const catatanTa = makeNode("TEXTAREA", { offsetParent: null }); // position:fixed simulation
  catatanTa.setAttribute("placeholder", "Masukkan catatan koreksi...");
  dialog.appendChild(catatanTa);

  let dialogMounted = false;
  const koreksiBtn = makeNode("BUTTON", { innerText: "KOREKSI", textContent: "KOREKSI" });
  koreksiBtn.addEventListener("click", () => {
    setTimeout(() => {
      if (!dialogMounted) {
        dialogMounted = true;
        body.appendChild(dialog);
      }
    }, 30);
  });
  body.appendChild(koreksiBtn);

  const href = "https://verifikasi-sscasn.bkn.go.id/portal/verification/Supervisor/2ebb3c23-e7db-11f1-961f-005056b4b9fa/detail";
  const sandbox = {
    window: null,
    document: {
      title: "SSC-ASN | Verifikasi",
      body,
      head,
      documentElement: makeNode("HTML"),
      createElement: (t) => makeNode(t),
      getElementById: (id) => byId.get(id) || null,
      querySelector: (s) => body.querySelector(s),
      querySelectorAll: (s) => body.querySelectorAll(s),
      addEventListener() {},
    },
    location: { href, pathname: new URL(href).pathname, search: "", hash: "" },
    chrome: {
      runtime: { onMessage: { addListener: (fn) => listeners.push(fn) }, sendMessage: async () => ({}) },
      storage: { local: { get: (_k, cb) => cb?.({}), set() {}, remove() {} }, onChanged: { addListener() {} } },
    },
    navigator: { clipboard: { writeText: async () => {} } },
    MutationObserver: class { observe() {} disconnect() {} },
    Event: class { constructor(t) { this.type = t; } },
    console, setTimeout, clearTimeout, setInterval, clearInterval, URL, Date, RegExp, Map, Set, Array, Object, String, Number, Boolean, Math, Promise, JSON,
  };
  sandbox.window = sandbox;
  sandbox.window.location = sandbox.location;
  sandbox.window.addEventListener = () => {};
  sandbox.window.getComputedStyle = () => ({ display: "block", visibility: "visible", opacity: "1" });
  sandbox.window.HTMLTextAreaElement = class {};
  vm.runInNewContext(readExt("content.js"), sandbox, { filename: "content.js" });

  const send = (msg) => new Promise((resolve) => {
    for (const fn of listeners) fn(msg, {}, resolve);
  });

  await send({
    type: "UPDATE_FLOATING_INSPECTOR",
    applicantKey: "1234567890123456",
    applicantNama: "MOCHAMMAD GHAZI",
    jenjang: "S-1",
    verifikatorStatus: "TMS",
    verifikatorNama: "DESSY",
    verifikatorAlasan: "TRANSKRIP: PRODI TIDAK SESUAI",
    tmsTemplates: [
      { id: "3m", dokumen: "TRANSKRIP / DAFTAR NILAI", alasan: "TRANSKRIP: PRODI TIDAK SESUAI JUKNIS" },
      { id: "3d", dokumen: "TRANSKRIP / DAFTAR NILAI", alasan: "TRANSKRIP: HITAM PUTIH" },
    ],
    docs: {
      transkrip: {
        docType: "transkrip",
        findings: [{ severity: "TMS", title: "Prodi Transkrip TMS", detail: "Tidak cocok", tms_id: "3m" }],
      },
    },
  });

  const card = sandbox.document.getElementById("verdok-pdf-inspector");
  const appendBtn = card.querySelector('[data-verdok-fi-tms-action="append"]');
  assert.ok(appendBtn, "Tulis ke Keterangan button must render on TMS finding");

  // 1st click: clicks KOREKSI, waits for async modal mount, writes into catatanTa (NOT readonlyTa)
  appendBtn.click();
  await new Promise((r) => setTimeout(r, 140));
  assert.equal(koreksiBtn._clicks, 1, "must click KOREKSI exactly once");
  assert.equal(catatanTa.value, "TRANSKRIP: PRODI TIDAK SESUAI JUKNIS");
  assert.equal(readonlyTa.value, "Alasan verifikator lama");
  assert.ok(catatanTa._events.includes("input"));
  assert.ok(catatanTa._events.includes("change"));
  assert.ok(catatanTa._focused >= 1);

  // 2nd click with SAME text: must NOT click KOREKSI again and must NOT duplicate text
  appendBtn.click();
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(koreksiBtn._clicks, 1, "must NOT re-click KOREKSI when modal already open");
  assert.equal(catatanTa.value, "TRANSKRIP: PRODI TIDAK SESUAI JUKNIS");
});

test("Floating Inspector z-index stays above modal backdrop and overlay container", () => {
  const src = readExt("content.js");
  const fiZ = src.match(/#verdok-pdf-inspector\s*\{[^}]*z-index:\s*(\d+)/);
  const dockedZ = src.match(/#verdok-pdf-inspector\.is-sbs-docked\s*\{[^}]*z-index:\s*(\d+)/);
  const backdropZ = src.match(/\.modal-backdrop\s*\{[^}]*z-index:\s*(\d+)/);
  const modalZ = src.match(/\.cdk-overlay-container[\s\S]*?z-index:\s*(\d+)/);
  assert.ok(fiZ && dockedZ && backdropZ && modalZ);
  assert.ok(Number(fiZ[1]) > Number(backdropZ[1]));
  assert.ok(Number(fiZ[1]) > Number(modalZ[1]));
  assert.ok(Number(dockedZ[1]) > Number(backdropZ[1]));
  assert.ok(Number(dockedZ[1]) > Number(modalZ[1]));
});

test("evaluateSupervisiConclusion matches official 3k IPK TMS template and guards unreadable OCR IPK", () => {
  const sandbox = { window: {}, console, Date, RegExp, Map, Set, Array, Object, String, Number, Boolean, Math, JSON };
  sandbox.window = sandbox;
  vm.runInNewContext(readExt("rules_engine.js"), sandbox, { filename: "rules_engine.js" });
  const eng = sandbox.window.VerdokRulesEngine;
  const tms3k =
    "TRANSKRIP NILAI: INDEKS PRESTASI KUMULATIF (IPK) PELAMAR LULUSAN S-2/S-1/D-IV/D-III KURANG DARI 2,75 (SKALA 4,00)";

  const concMatch = eng.evaluateSupervisiConclusion({
    verifikatorStatus: "TMS",
    verifikatorAlasan: tms3k,
    jenjang: "S-1",
    ipkCheck: { severity: "TMS", title: "IPK TMS (2.50 < 2,75)", tms_id: "3k" },
    docs: {
      ktp: { status: "ok", ocrData: { findings: [] } },
      transkrip: { status: "ok", ocrData: { findings: [{ severity: "TMS", title: "IPK Transkrip TMS: 2.50 (< 2,75)", tms_id: "3k" }] } },
      surat_lamaran: { status: "ok", ocrData: { findings: [] } },
    },
  });
  assert.equal(concMatch.action, "SETUJU");
  assert.equal(concMatch.details[0].code, "ipk_below_min");
  assert.equal(concMatch.details[0].status, "match");

  const concContradict = eng.evaluateSupervisiConclusion({
    verifikatorStatus: "TMS",
    verifikatorAlasan: tms3k,
    jenjang: "S-1",
    ipkCheck: { severity: "MS", title: "IPK MS (3.40 ≥ 2,75)", tms_id: "" },
    docs: {
      ktp: { status: "ok", ocrData: { findings: [] } },
      transkrip: { status: "ok", ocrData: { findings: [{ severity: "MS", title: "IPK Transkrip Cocok dengan SSCASN (3.40 ≥ 2,75)", tms_id: "" }] } },
      surat_lamaran: { status: "ok", ocrData: { findings: [] } },
    },
  });
  assert.equal(concContradict.action, "KOREKSI");
  assert.equal(concContradict.details[0].code, "ipk_below_min");
  assert.equal(concContradict.details[0].status, "contradict");

  const concUnreadable = eng.evaluateSupervisiConclusion({
    verifikatorStatus: "TMS",
    verifikatorAlasan: tms3k,
    jenjang: "S-1",
    ipkCheck: { severity: "MS", title: "IPK MS (3.10 ≥ 2,75)", tms_id: "" },
    docs: {
      ktp: { status: "ok", ocrData: { findings: [] } },
      transkrip: { status: "ok", ocrData: { findings: [{ severity: "WARN", title: "IPK Tidak Terbaca Otomatis pada Transkrip", tms_id: "" }] } },
      surat_lamaran: { status: "ok", ocrData: { findings: [] } },
    },
  });
  assert.equal(concUnreadable.action, "CEK_MANUAL");
  assert.equal(concUnreadable.details[0].code, "ipk_below_min");
  assert.equal(concUnreadable.details[0].status, "unverified");

  const concBedaIpkAboveMin = eng.evaluateSupervisiConclusion({
    verifikatorStatus: "TMS",
    verifikatorAlasan: tms3k,
    jenjang: "S-1",
    ipkCheck: { severity: "MS", title: "IPK MS (3.50 ≥ 2,75)", tms_id: "" },
    docs: {
      ktp: { status: "ok", ocrData: { findings: [] } },
      transkrip: {
        status: "ok",
        ocrData: {
          checks: { ipk_found: 3.15 },
          findings: [{ severity: "WARN", title: "Beda IPK: Transkrip 3.15 ≠ SSCASN 3.50", tms_id: "3l" }],
        },
      },
      surat_lamaran: { status: "ok", ocrData: { findings: [] } },
    },
  });
  assert.equal(concBedaIpkAboveMin.action, "KOREKSI");
  assert.equal(concBedaIpkAboveMin.details[0].code, "ipk_below_min");
  assert.equal(concBedaIpkAboveMin.details[0].status, "contradict");

  const neg3l = eng.evaluateSupervisiConclusion({
    verifikatorStatus: "TMS",
    verifikatorAlasan:
      "TRANSKRIP NILAI: TERDAPAT KETIDAKSESUAIAN DATA IPK PADA SSCASN/PDDIKTI DENGAN DOKUMEN TRANSKRIP NILAI RESMI YANG DIUNGGAH",
  });
  assert.notEqual(neg3l.details[0].code, "ipk_below_min");
});

test("5-click on #supTabPoolLabel opens #supPoolBatchInput file picker without triggering early", () => {
  const LIST_URL = "https://verifikasi-sscasn.bkn.go.id/portal/verification/Supervisor/batch-ui";
  const env = loadSupervisiController({ multiTab: true, standbyCount: 2, initialTab: { id: 10, url: LIST_URL, windowId: 1 } });
  const input = env.elements.get("supPoolBatchInput");
  const title = env.elements.get("supAutoTitle");
  let pickerOpens = 0;
  input.value = "stale.txt";
  input.click = () => {
    assert.equal(input.value, "", "file input value should be cleared before opening picker");
    pickerOpens += 1;
  };
  const labelTarget = { closest: (sel) => (sel === "#supTabPoolLabel" ? {} : null) };
  const otherTarget = { closest: () => null };

  // Clicking outside #supTabPoolLabel must not count
  for (let i = 0; i < 6; i += 1) {
    title.dispatchEvent({ type: "click", target: otherTarget });
  }
  assert.equal(pickerOpens, 0);

  // 4 clicks must not open picker yet
  for (let i = 0; i < 4; i += 1) {
    title.dispatchEvent({ type: "click", target: labelTarget });
  }
  assert.equal(pickerOpens, 0);

  // 5th click opens picker immediately
  title.dispatchEvent({ type: "click", target: labelTarget });
  assert.equal(pickerOpens, 1);

  // Counter resets after opening
  for (let i = 0; i < 4; i += 1) {
    title.dispatchEvent({ type: "click", target: labelTarget });
  }
  assert.equal(pickerOpens, 1);
  title.dispatchEvent({ type: "click", target: labelTarget });
  assert.equal(pickerOpens, 2);
});

test("supLoadBatchFile parses txt NIK tokens and deduplicates Excel-wrapped values", async () => {
  const LIST_URL = "https://verifikasi-sscasn.bkn.go.id/portal/verification/Supervisor/batch-parse";
  const env = loadSupervisiController({ multiTab: true, standbyCount: 2, initialTab: { id: 10, url: LIST_URL, windowId: 1 } });
  const sample = `\uFEFF3201000000000001\n="3201000000000002", '3201000000000001\nHEADER_INVALID\n3201000000000003;12345\n`;
  const res = await env.sandbox.supLoadBatchFile({ text: async () => sample });
  assert.equal(res.ok, true);
  assert.equal(res.count, 3);
  const items = env.sandbox.getSupTabBatchItems();
  assert.deepEqual(
    Array.from(items.map((it) => it.nik)),
    ["3201000000000001", "3201000000000002", "3201000000000003"]
  );
  assert.ok(items.every((it) => it.status === "pending"));
});

test("Supervisi Multi-Tab consumes uploaded NIK batch sequentially without duplicate tabs, handles close/retry and missing NIK fallback", async () => {
  const LIST_URL = "https://verifikasi-sscasn.bkn.go.id/portal/verification/Supervisor/batch-test";
  const DETAIL_URL = `${LIST_URL}/detail`;
  const env = loadSupervisiController({
    standbyCount: 2,
    multiTab: true,
    skipClosed: true,
    initialTab: { id: 10, url: LIST_URL, windowId: 1 },
  });

  await env.sandbox.supLoadBatchFile({
    text: async () => "3201000000000001\n3201000000000002\n3201000000000003\n",
  });

  const tabPages = new Map([
    [10, { pageType: "supervisor_list", url: LIST_URL, filterActive: true, rowCount: 0, detailReady: false, applicantKey: "" }],
  ]);
  const applyLog = [];
  const clickLog = [];
  env.setHandler((tabId, msg) => {
    if (msg.type === "SUP_GET_PAGE_STATE") {
      return { ok: true, state: { ...tabPages.get(tabId) } };
    }
    if (msg.type === "SUP_APPLY_FILTER") {
      applyLog.push({ tabId, targetNik: msg.targetNik || "" });
      if (msg.targetNik === "3201000000000001") {
        tabPages.set(tabId, { pageType: "supervisor_list", url: LIST_URL, filterActive: true, rowCount: 1, detailReady: false, applicantKey: "" });
      }
      return { ok: true, nikApplied: true, nikInputFound: true, message: `NIK: ${msg.targetNik} ✓` };
    }
    if (msg.type === "SUP_CLICK_TOP_CEK_ULANG") {
      clickLog.push({ tabId, targetNik: msg.targetNik || "" });
      return { ok: true, nik: msg.targetNik || "9999999999999999", noRegister: "888888888888", nama: "PESERTA" };
    }
    if (msg.type === "EXTRACT_SSCASN_DATA") {
      const st = tabPages.get(tabId);
      return { ok: true, data: st?.pageData || { nik: "", nama: "", formasi: "Umum", docs: [] } };
    }
    return { ok: true };
  });

  // Tick 1 on Tab 10 applies filter for NIK #1
  env.sandbox.supToggleAuto();
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(applyLog, [{ tabId: 10, targetNik: "3201000000000001" }]);
  assert.equal(clickLog.length, 0);

  // Tick 2 finds rowCount=1 and clicks CEK ULANG for NIK #1
  await env.sandbox.supAutoTick();
  assert.deepEqual(clickLog, [{ tabId: 10, targetNik: "3201000000000001" }]);

  // Tick 3 confirms detailReady for NIK #1, marks it done, and spawns Tab 2
  tabPages.set(10, {
    pageType: "supervisor_detail",
    url: DETAIL_URL,
    detailReady: true,
    applicantKey: "3201000000000001",
    pageData: { nik: "3201000000000001", no_register: "888888888888", nama: "PESERTA 1", formasi: "Umum", docs: [] },
  });
  await env.sandbox.supAutoTick();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(env.sandbox.getSupTabBatchItems()[0].status, "done");
  assert.equal(env.createdTabs.length, 1);

  // Tab 2 picks NIK #2 (never NIK #1)
  const tab2Id = env.createdTabs[0].id;
  tabPages.set(tab2Id, { pageType: "supervisor_list", url: LIST_URL, filterActive: true, rowCount: 0, detailReady: false, applicantKey: "" });
  await env.sandbox.supAutoTick();
  assert.deepEqual(applyLog[1], { tabId: tab2Id, targetNik: "3201000000000002" });

  // Closing Tab 2 before opening detail must re-queue NIK #2 as pending
  env.closeTab(tab2Id);
  assert.equal(env.sandbox.getSupTabBatchItems()[1].status, "pending");

  // Replacement Tab 3 retries NIK #2
  await env.sandbox.supAutoTick();
  const tab3Id = env.createdTabs[1].id;
  tabPages.set(tab3Id, { pageType: "supervisor_list", url: LIST_URL, filterActive: true, rowCount: 0, detailReady: false, applicantKey: "" });
  await env.sandbox.supAutoTick();
  assert.deepEqual(applyLog[2], { tabId: tab3Id, targetNik: "3201000000000002" });

  // Simulate cooldown passed with rowCount still 0 twice -> mark NIK #2 missing and move to NIK #3
  const e3 = env.sandbox.supTabPool.get(tab3Id);
  e3.nikApplyCooldownUntil = 0;
  await env.sandbox.supAutoTick(); // missCount 1
  e3.nikApplyCooldownUntil = 0;
  await env.sandbox.supAutoTick(); // missCount 2 -> missing
  assert.equal(env.sandbox.getSupTabBatchItems()[1].status, "missing");

  await env.sandbox.supAutoTick();
  assert.deepEqual(applyLog[3], { tabId: tab3Id, targetNik: "3201000000000003" });
});

test("content.js matches and applies DOM NIK filter without touching passive api_hook.js", async () => {
  const contentSrc = readExt("content.js");
  assert.ok(contentSrc.includes("function findSupervisorNikInput()"));
  assert.ok(contentSrc.includes("function setInputValueNative("));

  // Verify Supervisor NIK filter DOM helper logic directly in isolated VM
  const start = contentSrc.indexOf("  function normalizeTargetNik(val)");
  const end = contentSrc.indexOf("  function findVisibleSupervisorRows(opts = {})");
  assert.ok(start >= 0 && end > start);
  const events = [];
  const nikInput = {
    disabled: false,
    readOnly: false,
    offsetParent: {},
    value: "",
    name: "byNik",
    placeholder: "Masukkan NIK",
    id: "",
    getAttribute: (k) => (k === "formcontrolname" ? "byNik" : ""),
    dispatchEvent: (ev) => events.push(ev.type),
  };
  const ctx = {
    document: { querySelectorAll: () => [nikInput] },
    isInsideVerdokOverlayOrUi: () => false,
    getTriggerContextText: () => "NIK",
    Object,
    String,
    RegExp,
    Array,
    Event,
  };
  vm.createContext(ctx);
  vm.runInContext(contentSrc.slice(start, end), ctx);
  assert.equal(ctx.normalizeTargetNik("3201-0000-0000-0001"), "3201000000000001");
  assert.equal(ctx.normalizeTargetNik("12345"), "");
  assert.equal(ctx.findSupervisorNikInput(), nikInput);
  ctx.setInputValueNative(nikInput, "3201000000000001");
  assert.equal(nikInput.value, "3201000000000001");
  assert.deepEqual(events, ["input", "change"]);
});
