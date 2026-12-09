import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const contentCode = fs.readFileSync(path.join(__dirname, "content.js"), "utf8");
const sidepanelCode = fs.readFileSync(path.join(__dirname, "sidepanel.js"), "utf8");
const rulesEngineCode = fs.readFileSync(path.join(__dirname, "rules_engine.js"), "utf8");
const realRulesJson = JSON.parse(fs.readFileSync(path.join(__dirname, "rules_2026.json"), "utf8"));

class StubElement {
  constructor(tagName, attrs = {}) {
    this.tagName = tagName.toUpperCase();
    this.attrs = {};
    for (const [k, v] of Object.entries(attrs)) {
      if (["innerText", "textContent", "className", "onClick", "style", "hidden", "open", "disabled", "naturalWidth", "naturalHeight", "clientWidth", "clientHeight", "checked", "value"].includes(k)) {
        continue;
      }
      this.attrs[k] = String(v);
    }
    this.children = [];
    this.parentElement = null;
    this._ownText = attrs.textContent ?? attrs.innerText ?? "";
    this.style = { ...(attrs.style || {}) };
    this._hidden = Boolean(attrs.hidden);
    if (this._hidden) this.attrs.hidden = "";
    this.open = Boolean(attrs.open);
    if (this.open) this.attrs.open = "";
    this.disabled = Boolean(attrs.disabled);
    this.checked = Boolean(attrs.checked);
    this.value = attrs.value ?? "";
    this.naturalWidth = attrs.naturalWidth ?? (this.tagName === "IMG" ? 600 : 0);
    this.naturalHeight = attrs.naturalHeight ?? (this.tagName === "IMG" ? 380 : 0);
    this.clientWidth = attrs.clientWidth ?? this.naturalWidth;
    this.clientHeight = attrs.clientHeight ?? this.naturalHeight;
    this.classList = {
      _set: new Set((attrs.className || "").split(/\s+/).filter(Boolean)),
      contains(c) { return this._set.has(c); },
      add(c) { this._set.add(c); },
      remove(c) { this._set.delete(c); },
      toggle(c, force) {
        if (force === undefined) {
          if (this._set.has(c)) this._set.delete(c);
          else this._set.add(c);
        } else if (force) {
          this._set.add(c);
        } else {
          this._set.delete(c);
        }
      },
    };
    this.onClick = attrs.onClick || null;
    this.listeners = {};
    this.clicks = 0;
  }

  get src() { return this.attrs.src || ""; }
  set src(v) { this.attrs.src = String(v); }
  get alt() { return this.attrs.alt || ""; }
  set alt(v) { this.attrs.alt = String(v); }
  get id() { return this.attrs.id || ""; }
  set id(v) { this.attrs.id = String(v); }
  get href() { return this.attrs.href || ""; }
  get hidden() { return this._hidden; }
  set hidden(v) {
    this._hidden = Boolean(v);
    if (this._hidden) this.attrs.hidden = "";
    else delete this.attrs.hidden;
  }

  get className() {
    return Array.from(this.classList._set).join(" ");
  }
  set className(val) {
    this.classList._set = new Set(String(val || "").split(/\s+/).filter(Boolean));
  }

  get nextElementSibling() {
    if (!this.parentElement) return null;
    const idx = this.parentElement.children.indexOf(this);
    return idx >= 0 && idx + 1 < this.parentElement.children.length
      ? this.parentElement.children[idx + 1]
      : null;
  }

  get offsetParent() {
    let cur = this;
    while (cur) {
      if (cur._hidden) return null;
      if (cur.style?.display === "none") return null;
      if (cur.classList?.contains("hidden") || cur.classList?.contains("d-none")) return null;
      if (cur.classList?.contains("collapse") && !cur.classList?.contains("show")) return null;
      if (cur.classList?.contains("ant-collapse-content-inactive")) return null;
      cur = cur.parentElement;
    }
    return {};
  }

  get textContent() {
    const childText = this.children.map((c) => c.textContent).filter(Boolean).join(" ");
    if (this._ownText && childText) return `${this._ownText} ${childText}`;
    return this._ownText || childText;
  }
  set textContent(v) {
    this._ownText = String(v ?? "");
  }

  get innerText() {
    if (this.offsetParent === null) return "";
    const childText = this.children
      .filter((c) => c.offsetParent !== null)
      .map((c) => c.innerText)
      .filter(Boolean)
      .join("\n");
    if (this._ownText && childText) return `${this._ownText}\n${childText}`;
    return this._ownText || childText;
  }
  set innerText(v) {
    this._ownText = String(v ?? "");
  }

  appendChild(child) {
    child.parentElement = this;
    this.children.push(child);
    return child;
  }

  prepend(child) {
    child.parentElement = this;
    this.children.unshift(child);
    return child;
  }

  removeChild(child) {
    const idx = this.children.indexOf(child);
    if (idx >= 0) {
      this.children.splice(idx, 1);
      child.parentElement = null;
    }
  }

  getAttribute(name) {
    if (name === "open") return this.open ? "" : null;
    if (name === "hidden") return this._hidden ? "" : null;
    return Object.prototype.hasOwnProperty.call(this.attrs, name) ? this.attrs[name] : null;
  }

  setAttribute(name, val) {
    if (name === "open") this.open = true;
    if (name === "hidden") this._hidden = true;
    this.attrs[name] = String(val);
  }

  removeAttribute(name) {
    if (name === "open") this.open = false;
    if (name === "hidden") this._hidden = false;
    delete this.attrs[name];
  }

  hasAttribute(name) {
    return this.getAttribute(name) !== null;
  }

  addEventListener(evt, fn) {
    if (!this.listeners[evt]) this.listeners[evt] = [];
    this.listeners[evt].push(fn);
  }

  click() {
    this.clicks += 1;
    // Simulate DOM bubbling up through parentElement like a real browser click
    let cur = this;
    while (cur) {
      if (cur.tagName === "SUMMARY" && cur.parentElement?.tagName === "DETAILS") {
        cur.parentElement.open = !cur.parentElement.open;
      }
      if (cur.onClick) cur.onClick(cur);
      for (const fn of cur.listeners.click || []) fn({ target: this, currentTarget: cur });
      cur = cur.parentElement;
    }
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
  if (s.startsWith(".")) {
    return s.slice(1).split(".").every((cls) => el.classList.contains(cls));
  }
  if (s === 'input[type="checkbox"]') return el.tagName === "INPUT" && el.getAttribute("type") === "checkbox";
  if (s === '[role="switch"]') return el.getAttribute("role") === "switch";
  if (s === '[role="button"]') return el.getAttribute("role") === "button";
  if (s === "[aria-expanded]") return el.getAttribute("aria-expanded") !== null;
  if (s === "[aria-controls]") return el.getAttribute("aria-controls") !== null;
  if (s === 'img[alt*="KTP" i]') return el.tagName === "IMG" && /ktp/i.test(el.alt || "");
  if (s === "iframe[src]") return el.tagName === "IFRAME" && el.getAttribute("src") !== null;
  if (s === "embed[src]") return el.tagName === "EMBED" && el.getAttribute("src") !== null;
  if (s === "object[data]") return el.tagName === "OBJECT" && el.getAttribute("data") !== null;
  if (s === "a[href]") return el.tagName === "A" && el.getAttribute("href") !== null;
  return false;
}

function matchesAny(el, selectorList) {
  return selectorList.split(",").some((part) => matchesSingle(el, part));
}

function stubGetComputedStyle(el) {
  const hiddenByCollapse = el.classList?.contains("MuiCollapse-hidden");
  const hiddenByClass =
    el.classList?.contains("hidden") ||
    el.classList?.contains("d-none") ||
    el.classList?.contains("ant-collapse-content-inactive") ||
    (el.classList?.contains("collapse") && !el.classList?.contains("show"));
  return {
    display: el.style?.display || (el._hidden || hiddenByClass ? "none" : "block"),
    visibility: el.style?.visibility || (hiddenByCollapse ? "hidden" : "visible"),
    height: el.style?.height || (hiddenByCollapse ? "0px" : "auto"),
    maxHeight: el.style?.maxHeight || "none",
    overflow: el.style?.overflow || (hiddenByCollapse ? "hidden" : "visible"),
    overflowY: el.style?.overflowY || (hiddenByCollapse ? "hidden" : "visible"),
    cursor: el.style?.cursor || (el.classList?.contains("cursor-pointer") ? "pointer" : "auto"),
  };
}

function createContentHarness(body, { url, blobMap = {} } = {}) {
  let listener = null;
  const doc = {
    body,
    head: { appendChild() {} },
    title: "Verifikasi",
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
      return walk(body);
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

  const sandbox = {
    window: {
      location: {
        href: url || "https://verifikasi-sscasn.bkn.go.id/portal/verification/verifikator/123/detail",
      },
      HTMLTextAreaElement: { prototype: {} },
      getComputedStyle: stubGetComputedStyle,
    },
    getComputedStyle: stubGetComputedStyle,
    document: doc,
    FileReader: StubFileReader,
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
    MutationObserver: class {
      observe() {}
      disconnect() {}
    },
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    URL,
    Event: class {},
    MouseEvent: class {},
    KeyboardEvent: class {},
  };

  vm.runInNewContext(contentCode, sandbox);
  return (msg) =>
    new Promise((resolve) => {
      let responded = false;
      const ret = listener(msg, {}, (resp) => {
        responded = true;
        resolve(resp);
      });
      if (!ret && !responded) resolve(undefined);
    });
}

function buildToolbarAndSiblings(parent) {
  const expandAllBtn = new StubElement("button", { textContent: "Expand All" });
  const collapseAllBtn = new StubElement("button", { textContent: "Collapse All" });
  const submitBtn = new StubElement("button", { textContent: "SUBMIT VERIFIKASI" });
  const formasiSummary = new StubElement("div", {
    className: "MuiAccordionSummary-root",
    role: "button",
    "aria-expanded": "false",
    textContent: "FORMASI DILAMAR",
  });
  const pendidikanSummary = new StubElement("div", {
    className: "MuiAccordionSummary-root",
    role: "button",
    "aria-expanded": "false",
    textContent: "PENDIDIKAN",
  });
  parent.appendChild(expandAllBtn);
  parent.appendChild(collapseAllBtn);
  parent.appendChild(submitBtn);
  return { expandAllBtn, collapseAllBtn, submitBtn, formasiSummary, pendidikanSummary };
}

test("EXPAND_KTP_SECTION expands collapsed MUI KTP accordion without touching Expand All, Collapse All, or sibling sections", async () => {
  const body = new StubElement("body");
  const { expandAllBtn, collapseAllBtn, submitBtn, formasiSummary, pendidikanSummary } =
    buildToolbarAndSiblings(body);

  const list = new StubElement("div", { className: "accordion-list" });
  const ktpAccordion = new StubElement("div", { className: "MuiPaper-root MuiAccordion-root" });
  const ktpCollapse = new StubElement("div", { className: "MuiCollapse-root MuiCollapse-hidden" });
  const ktpDetails = new StubElement("div", { className: "MuiAccordionDetails-root" });
  const ktpImg = new StubElement("img", {
    alt: "KTP Pelamar",
    src: "https://verifikasi-sscasn.bkn.go.id/files/ktp-123.jpg",
  });
  ktpDetails.appendChild(ktpImg);
  ktpCollapse.appendChild(ktpDetails);

  const ktpSummary = new StubElement("div", {
    className: "MuiButtonBase-root MuiAccordionSummary-root",
    role: "button",
    "aria-expanded": "false",
    onClick() {
      const next = ktpSummary.getAttribute("aria-expanded") !== "true";
      ktpSummary.setAttribute("aria-expanded", next ? "true" : "false");
      ktpAccordion.classList.toggle("Mui-expanded", next);
      ktpSummary.classList.toggle("Mui-expanded", next);
      ktpCollapse.classList.toggle("MuiCollapse-hidden", !next);
      ktpCollapse.classList.toggle("MuiCollapse-entered", next);
    },
  });
  const titleWrap = new StubElement("div", { className: "MuiAccordionSummary-content" });
  titleWrap.appendChild(new StubElement("p", { textContent: "KARTU TANDA PENDUDUK (KTP)" }));
  const iconWrap = new StubElement("div", { className: "MuiAccordionSummary-expandIconWrapper" });
  iconWrap.appendChild(new StubElement("svg"));
  ktpSummary.appendChild(titleWrap);
  ktpSummary.appendChild(iconWrap);

  ktpAccordion.appendChild(ktpSummary);
  ktpAccordion.appendChild(ktpCollapse);
  list.appendChild(ktpAccordion);
  list.appendChild(formasiSummary);
  list.appendChild(pendidikanSummary);
  body.appendChild(list);

  const dispatch = createContentHarness(body);
  const resp = await dispatch({ type: "EXPAND_KTP_SECTION" });

  assert.equal(resp?.ok, true);
  assert.equal(resp.expanded, true);
  assert.equal(resp.alreadyExpanded, false);
  assert.equal(resp.ktpImgUrl, "https://verifikasi-sscasn.bkn.go.id/files/ktp-123.jpg");
  assert.equal(ktpSummary.getAttribute("aria-expanded"), "true");
  assert.equal(ktpSummary.clicks, 1);
  assert.equal(expandAllBtn.clicks, 0);
  assert.equal(collapseAllBtn.clicks, 0);
  assert.equal(submitBtn.clicks, 0);
  assert.equal(formasiSummary.clicks, 0);
  assert.equal(pendidikanSummary.clicks, 0);

  // Calling a second time MUST be a no-op (never collapse an already-expanded KTP section!)
  const resp2 = await dispatch({ type: "EXPAND_KTP_SECTION" });
  assert.equal(resp2?.ok, true);
  assert.equal(resp2.expanded, false);
  assert.equal(resp2.alreadyExpanded, true);
  assert.equal(ktpSummary.getAttribute("aria-expanded"), "true");
  assert.equal(ktpSummary.clicks, 1, "must NOT click already-expanded KTP accordion");
});

test("EXPAND_KTP_SECTION handles Bootstrap/native button accordion with aria-expanded and aria-controls", async () => {
  const body = new StubElement("body");
  const item = new StubElement("div", { className: "accordion-item" });
  const h2 = new StubElement("h2", { className: "accordion-header" });
  const panel = new StubElement("div", { id: "ktp-panel", className: "accordion-collapse collapse" });
  panel.appendChild(new StubElement("img", { src: "https://verifikasi-sscasn.bkn.go.id/ktp-bs.png" }));

  const btn = new StubElement("button", {
    className: "accordion-button collapsed",
    "aria-expanded": "false",
    "aria-controls": "ktp-panel",
    textContent: "KARTU TANDA PENDUDUK (KTP)",
    onClick() {
      const opening = btn.getAttribute("aria-expanded") !== "true";
      btn.setAttribute("aria-expanded", opening ? "true" : "false");
      btn.classList.toggle("collapsed", !opening);
      panel.classList.toggle("show", opening);
    },
  });
  h2.appendChild(btn);
  item.appendChild(h2);
  item.appendChild(panel);
  body.appendChild(item);

  const dispatch = createContentHarness(body);
  const r1 = await dispatch({ type: "EXPAND_KTP_SECTION" });
  assert.equal(r1?.ok, true);
  assert.equal(r1.expanded, true);
  assert.equal(r1.ktpImgUrl, "https://verifikasi-sscasn.bkn.go.id/ktp-bs.png");
  assert.equal(panel.classList.contains("show"), true);

  const r2 = await dispatch({ type: "EXPAND_KTP_SECTION" });
  assert.equal(r2?.ok, true);
  assert.equal(r2.alreadyExpanded, true);
  assert.equal(btn.clicks, 1);
});

test("EXPAND_KTP_SECTION expands custom React/Tailwind div accordion (no ARIA) with lazy-mounted KTP image and waits for image when waitForImg=true", async () => {
  const body = new StubElement("body");
  const outer = new StubElement("div");

  // Applicant profile photo ABOVE the accordion — must NEVER be misidentified as KTP!
  const profileHeader = new StubElement("div");
  profileHeader.appendChild(new StubElement("img", { src: "https://verifikasi-sscasn.bkn.go.id/pasfoto.jpg" }));
  outer.appendChild(profileHeader);

  const accordionList = new StubElement("div");
  const ktpItem = new StubElement("div");
  let isOpen = false;
  let bodyNode = null;

  const headerRow = new StubElement("div", {
    className: "flex justify-between cursor-pointer",
    onClick() {
      isOpen = !isOpen;
      if (isOpen) {
        setTimeout(() => {
          bodyNode = new StubElement("div", { className: "p-4" });
          bodyNode.appendChild(new StubElement("img", { src: "https://verifikasi-sscasn.bkn.go.id/lazy-ktp.jpg" }));
          ktpItem.appendChild(bodyNode);
        }, 25);
      } else if (bodyNode) {
        ktpItem.removeChild(bodyNode);
        bodyNode = null;
      }
    },
  });
  headerRow.appendChild(new StubElement("span", { textContent: "KARTU TANDA PENDUDUK (KTP)" }));
  headerRow.appendChild(new StubElement("svg"));
  ktpItem.appendChild(headerRow);

  const formasiItem = new StubElement("div");
  formasiItem.appendChild(new StubElement("span", { textContent: "FORMASI DILAMAR" }));

  accordionList.appendChild(ktpItem);
  accordionList.appendChild(formasiItem);
  outer.appendChild(accordionList);
  body.appendChild(outer);

  const dispatch = createContentHarness(body);

  // While KTP is collapsed & lazy-unmounted, EXTRACT_SSCASN_DATA must NOT climb out and grab pasfoto.jpg!
  const extractedBefore = await dispatch({ type: "EXTRACT_SSCASN_DATA" });
  assert.equal(extractedBefore?.ok, true);
  assert.equal(
    (extractedBefore.data.docs || []).some((d) => d.docType === "ktp"),
    false,
    "must NOT grab applicant pasfoto as KTP when KTP accordion is collapsed and unmounted"
  );

  // Expand KTP with waitForImg: true -> waits for lazy-mounted KTP img and returns its URL
  const r1 = await dispatch({ type: "EXPAND_KTP_SECTION", waitForImg: true });
  assert.equal(r1?.ok, true);
  assert.equal(r1.expanded, true);
  assert.equal(r1.alreadyExpanded, false);
  assert.equal(r1.ktpImgUrl, "https://verifikasi-sscasn.bkn.go.id/lazy-ktp.jpg");
  assert.equal(headerRow.clicks, 1);

  // Second call sees visible mounted KTP image inside ktpItem -> does NOT collapse!
  const r2 = await dispatch({ type: "EXPAND_KTP_SECTION" });
  assert.equal(r2?.ok, true);
  assert.equal(r2.alreadyExpanded, true);
  assert.equal(r2.expanded, false);
  assert.equal(headerRow.clicks, 1);
});

test("EXPAND_KTP_SECTION handles sibling chevron button inside header row without mistaking heading text for expanded body", async () => {
  const body = new StubElement("body");
  const accordionList = new StubElement("div");
  const ktpItem = new StubElement("div");
  const headerRow = new StubElement("div");
  const titleSpan = new StubElement("span", { textContent: "KARTU TANDA PENDUDUK (KTP)" });
  const ktpBody = new StubElement("div", { className: "hidden" });
  ktpBody.appendChild(new StubElement("img", { src: "https://verifikasi-sscasn.bkn.go.id/ktp-chevron.jpg" }));

  const chevronBtn = new StubElement("button", {
    onClick() {
      ktpBody.classList.toggle("hidden");
    },
  });
  chevronBtn.appendChild(new StubElement("svg"));

  headerRow.appendChild(titleSpan);
  headerRow.appendChild(chevronBtn);
  ktpItem.appendChild(headerRow);
  ktpItem.appendChild(ktpBody);

  const formasiItem = new StubElement("div", { textContent: "FORMASI DILAMAR" });
  accordionList.appendChild(ktpItem);
  accordionList.appendChild(formasiItem);
  body.appendChild(accordionList);

  const dispatch = createContentHarness(body);
  const r1 = await dispatch({ type: "EXPAND_KTP_SECTION" });
  assert.equal(r1?.ok, true);
  assert.equal(r1.expanded, true);
  assert.equal(ktpBody.classList.contains("hidden"), false);
  assert.equal(chevronBtn.clicks, 1);

  const r2 = await dispatch({ type: "EXPAND_KTP_SECTION" });
  assert.equal(r2?.ok, true);
  assert.equal(r2.alreadyExpanded, true);
  assert.equal(chevronBtn.clicks, 1);
});

test("EXPAND_KTP_SECTION clicks inner aria-expanded toggle button inside .accordion-header wrapper instead of outer header div", async () => {
  const body = new StubElement("body");
  const item = new StubElement("div", { className: "accordion-item" });
  const headerWrap = new StubElement("div", { className: "accordion-header" });
  const panel = new StubElement("div", { className: "hidden" });
  panel.appendChild(new StubElement("img", { src: "https://verifikasi-sscasn.bkn.go.id/ktp-inner-btn.jpg" }));

  const innerToggle = new StubElement("button", {
    "aria-expanded": "false",
    onClick() {
      const opening = innerToggle.getAttribute("aria-expanded") !== "true";
      innerToggle.setAttribute("aria-expanded", opening ? "true" : "false");
      panel.classList.toggle("hidden", !opening);
    },
  });
  innerToggle.appendChild(new StubElement("svg"));

  headerWrap.appendChild(new StubElement("span", { textContent: "KARTU TANDA PENDUDUK (KTP)" }));
  headerWrap.appendChild(innerToggle);
  item.appendChild(headerWrap);
  item.appendChild(panel);
  body.appendChild(item);

  const dispatch = createContentHarness(body);
  const r1 = await dispatch({ type: "EXPAND_KTP_SECTION" });
  assert.equal(r1?.ok, true);
  assert.equal(r1.expanded, true);
  assert.equal(innerToggle.getAttribute("aria-expanded"), "true");
  assert.equal(innerToggle.clicks, 1);
  assert.equal(panel.classList.contains("hidden"), false);

  const r2 = await dispatch({ type: "EXPAND_KTP_SECTION" });
  assert.equal(r2?.ok, true);
  assert.equal(r2.alreadyExpanded, true);
  assert.equal(innerToggle.clicks, 1);
});

test("EXPAND_KTP_SECTION expands Angular Material <mat-expansion-panel> with <mat-panel-title> (real SSCASN DOM) and stays idempotent", async () => {
  const body = new StubElement("body");
  const { expandAllBtn, collapseAllBtn, submitBtn } = buildToolbarAndSiblings(body);

  const accordion = new StubElement("mat-accordion", { className: "mat-accordion" });

  // Panel 1: KARTU TANDA PENDUDUK (KTP) — collapsed by default with e-KTP img already in DOM
  const ktpPanel = new StubElement("mat-expansion-panel", { className: "mat-expansion-panel" });
  const ktpContent = new StubElement("div", {
    id: "cdk-accordion-child-0",
    role: "region",
    className: "mat-expansion-panel-content",
    style: { height: "0px", visibility: "hidden", overflow: "hidden" },
  });
  const ktpBody = new StubElement("div", { className: "mat-expansion-panel-body" });
  ktpBody.appendChild(
    new StubElement("img", {
      alt: "Foto KTP",
      src: "https://verifikasi-sscasn.bkn.go.id/api/ktp-angular.jpg",
    })
  );
  ktpContent.appendChild(ktpBody);

  const ktpHeader = new StubElement("mat-expansion-panel-header", {
    id: "mat-expansion-panel-header-0",
    role: "button",
    tabindex: "0",
    className: "mat-expansion-panel-header mat-focus-indicator",
    "aria-expanded": "false",
    "aria-controls": "cdk-accordion-child-0",
    "aria-disabled": "false",
    onClick() {
      const opening = ktpHeader.getAttribute("aria-expanded") !== "true";
      ktpHeader.setAttribute("aria-expanded", opening ? "true" : "false");
      ktpHeader.classList.toggle("mat-expanded", opening);
      ktpPanel.classList.toggle("mat-expanded", opening);
      ktpContent.style.height = opening ? "auto" : "0px";
      ktpContent.style.visibility = opening ? "visible" : "hidden";
    },
  });
  const matContentSpan = new StubElement("span", { className: "mat-content" });
  matContentSpan.appendChild(
    new StubElement("mat-panel-title", {
      className: "mat-expansion-panel-header-title",
      textContent: "KARTU TANDA PENDUDUK (KTP)",
    })
  );
  const indicator = new StubElement("span", { className: "mat-expansion-indicator" });
  ktpHeader.appendChild(matContentSpan);
  ktpHeader.appendChild(indicator);
  ktpPanel.appendChild(ktpHeader);
  ktpPanel.appendChild(ktpContent);

  // Panel 2: FORMASI DILAMAR (sibling panel — must NOT be clicked!)
  const formasiPanel = new StubElement("mat-expansion-panel", { className: "mat-expansion-panel" });
  const formasiHeader = new StubElement("mat-expansion-panel-header", {
    role: "button",
    "aria-expanded": "false",
    className: "mat-expansion-panel-header",
  });
  const formasiSpan = new StubElement("span", { className: "mat-content" });
  formasiSpan.appendChild(new StubElement("mat-panel-title", { textContent: "FORMASI DILAMAR" }));
  formasiHeader.appendChild(formasiSpan);
  formasiPanel.appendChild(formasiHeader);

  accordion.appendChild(ktpPanel);
  accordion.appendChild(formasiPanel);
  body.appendChild(accordion);

  const dispatch = createContentHarness(body);
  const r1 = await dispatch({ type: "EXPAND_KTP_SECTION" });

  assert.equal(r1?.ok, true, `expected ok=true, got: ${JSON.stringify(r1)}`);
  assert.equal(r1.expanded, true);
  assert.equal(r1.alreadyExpanded, false);
  assert.equal(r1.ktpImgUrl, "https://verifikasi-sscasn.bkn.go.id/api/ktp-angular.jpg");
  assert.equal(ktpHeader.getAttribute("aria-expanded"), "true");
  assert.equal(ktpPanel.classList.contains("mat-expanded"), true);
  assert.equal(ktpHeader.clicks, 1);
  assert.equal(formasiHeader.clicks, 0);
  assert.equal(expandAllBtn.clicks, 0);
  assert.equal(collapseAllBtn.clicks, 0);
  assert.equal(submitBtn.clicks, 0);

  // Idempotent on second call — must NOT collapse Angular Material panel!
  const r2 = await dispatch({ type: "EXPAND_KTP_SECTION" });
  assert.equal(r2?.ok, true);
  assert.equal(r2.expanded, false);
  assert.equal(r2.alreadyExpanded, true);
  assert.equal(ktpHeader.getAttribute("aria-expanded"), "true");
  assert.equal(ktpHeader.clicks, 1);
});

test("EXPAND_KTP_SECTION handles inherited cursor:pointer on inner text span and clicks sibling chevron button", async () => {
  const body = new StubElement("body");
  const list = new StubElement("div");
  const item = new StubElement("div");
  const header = new StubElement("div", { style: { cursor: "pointer" } });
  // Simulate CSS inheritance: child span also reports cursor: pointer in getComputedStyle
  const titleSpan = new StubElement("span", {
    textContent: "KARTU TANDA PENDUDUK (KTP)",
    style: { cursor: "pointer" },
  });
  const panel = new StubElement("div", { className: "hidden" });
  panel.appendChild(new StubElement("img", { src: "https://verifikasi-sscasn.bkn.go.id/ktp-ptr.jpg" }));

  const chevronBtn = new StubElement("button", {
    onClick() {
      panel.classList.toggle("hidden");
    },
  });
  chevronBtn.appendChild(new StubElement("svg"));

  header.appendChild(titleSpan);
  header.appendChild(chevronBtn);
  item.appendChild(header);
  item.appendChild(panel);
  list.appendChild(item);
  list.appendChild(new StubElement("div", { textContent: "FORMASI DILAMAR" }));
  body.appendChild(list);

  const dispatch = createContentHarness(body);
  const r1 = await dispatch({ type: "EXPAND_KTP_SECTION" });
  assert.equal(r1?.ok, true, `expected ok=true, got: ${JSON.stringify(r1)}`);
  assert.equal(r1.expanded, true);
  assert.equal(chevronBtn.clicks, 1);
  assert.equal(panel.classList.contains("hidden"), false);

  const r2 = await dispatch({ type: "EXPAND_KTP_SECTION" });
  assert.equal(r2?.ok, true);
  assert.equal(r2.alreadyExpanded, true);
  assert.equal(chevronBtn.clicks, 1);
});

test("EXPAND_KTP_SECTION handles HTML5 details/summary and flat-sibling accordions", async () => {
  // 1) HTML5 <details>/<summary>
  const body1 = new StubElement("body");
  const details = new StubElement("details");
  const summary = new StubElement("summary", { textContent: "KARTU TANDA PENDUDUK (KTP)" });
  const detailsBody = new StubElement("div");
  detailsBody.appendChild(new StubElement("img", { src: "https://verifikasi-sscasn.bkn.go.id/ktp-details.jpg" }));
  details.appendChild(summary);
  details.appendChild(detailsBody);
  body1.appendChild(details);

  const dispatch1 = createContentHarness(body1);
  const d1 = await dispatch1({ type: "EXPAND_KTP_SECTION" });
  assert.equal(d1?.ok, true);
  assert.equal(d1.expanded, true);
  assert.equal(details.open, true);

  const d2 = await dispatch1({ type: "EXPAND_KTP_SECTION" });
  assert.equal(d2?.ok, true);
  assert.equal(d2.alreadyExpanded, true);
  assert.equal(details.open, true);

  // 2) Flat-sibling accordion (header + panel siblings directly inside shared wrapper)
  const body2 = new StubElement("body");
  const shared = new StubElement("div");
  const ktpPanel = new StubElement("div", { hidden: true });
  ktpPanel.appendChild(new StubElement("img", { src: "https://verifikasi-sscasn.bkn.go.id/ktp-flat.jpg" }));
  const ktpHeader = new StubElement("div", {
    className: "cursor-pointer",
    onClick() {
      ktpPanel.hidden = !ktpPanel.hidden;
    },
  });
  ktpHeader.appendChild(new StubElement("span", { textContent: "KARTU TANDA PENDUDUK (KTP)" }));
  ktpHeader.appendChild(new StubElement("svg"));
  const formasiHeader = new StubElement("div", { textContent: "FORMASI DILAMAR" });
  shared.appendChild(ktpHeader);
  shared.appendChild(ktpPanel);
  shared.appendChild(formasiHeader);
  body2.appendChild(shared);

  const dispatch2 = createContentHarness(body2);
  const f1 = await dispatch2({ type: "EXPAND_KTP_SECTION" });
  assert.equal(f1?.ok, true);
  assert.equal(f1.expanded, true);
  assert.equal(ktpPanel.hidden, false);
  assert.equal(f1.ktpImgUrl, "https://verifikasi-sscasn.bkn.go.id/ktp-flat.jpg");

  const f2 = await dispatch2({ type: "EXPAND_KTP_SECTION" });
  assert.equal(f2?.ok, true);
  assert.equal(f2.alreadyExpanded, true);
  assert.equal(ktpPanel.hidden, false);
});

test("EXPAND_KTP_SECTION blocks execution outside /detail URL", async () => {
  const body = new StubElement("body");
  const btn = new StubElement("button", {
    "aria-expanded": "false",
    textContent: "KARTU TANDA PENDUDUK (KTP)",
  });
  body.appendChild(btn);

  const dispatch = createContentHarness(body, {
    url: "https://verifikasi-sscasn.bkn.go.id/portal/verification/verifikator/123",
  });
  const resp = await dispatch({ type: "EXPAND_KTP_SECTION" });
  assert.equal(resp?.ok, false);
  assert.equal(btn.clicks, 0);
});

test("Mode Cepat SLTA in sidepanel.js automatically expands KTP section, scans lazy-mounted KTP image, and keeps PDF viewers open", async () => {
  // Build a realistic SSCASN /detail DOM with collapsed lazy-mounted KTP + Daftar Nilai + Surat Lamaran
  const pageBody = new StubElement("body");
  pageBody.appendChild(new StubElement("div", { textContent: "BUDI SANTOSO\n3273010101020001\nBANDUNG, Tgl Lahir Ijazah: 01-01-2002\nTgl Lahir KTP: 01-01-2002" }));

  const accordionList = new StubElement("div");
  const ktpAccordion = new StubElement("div", { className: "MuiAccordion-root" });
  const ktpCollapse = new StubElement("div", { className: "MuiCollapse-root MuiCollapse-hidden" });
  const ktpSummary = new StubElement("div", {
    className: "MuiAccordionSummary-root",
    role: "button",
    "aria-expanded": "false",
    onClick() {
      const next = ktpSummary.getAttribute("aria-expanded") !== "true";
      ktpSummary.setAttribute("aria-expanded", next ? "true" : "false");
      ktpCollapse.classList.toggle("MuiCollapse-hidden", !next);
      ktpCollapse.classList.toggle("MuiCollapse-entered", next);
      if (next && !ktpCollapse.querySelector("img")) {
        ktpCollapse.appendChild(new StubElement("img", {
          alt: "KTP",
          src: "https://verifikasi-sscasn.bkn.go.id/files/ktp-e2e.jpg",
        }));
      }
    },
  });
  ktpSummary.appendChild(new StubElement("p", { textContent: "KARTU TANDA PENDUDUK (KTP)" }));
  ktpAccordion.appendChild(ktpSummary);
  ktpAccordion.appendChild(ktpCollapse);
  accordionList.appendChild(ktpAccordion);
  accordionList.appendChild(new StubElement("div", { textContent: "FORMASI DILAMAR" }));
  pageBody.appendChild(accordionList);

  const card1 = new StubElement("div");
  card1.appendChild(new StubElement("input", { type: "checkbox" }));
  card1.appendChild(new StubElement("button", {
    textContent: "Transkrip atau Daftar Nilai Asli",
    onClick() {
      card1.appendChild(new StubElement("iframe", { src: "blob:https://verifikasi-sscasn.bkn.go.id/e2e-dn" }));
    },
  }));
  const card2 = new StubElement("div");
  card2.appendChild(new StubElement("input", { type: "checkbox" }));
  card2.appendChild(new StubElement("button", {
    textContent: "Surat Lamaran sesuai format SSCASN",
    onClick() {
      card2.appendChild(new StubElement("iframe", { src: "blob:https://verifikasi-sscasn.bkn.go.id/e2e-sl" }));
    },
  }));
  pageBody.appendChild(card1);
  pageBody.appendChild(card2);

  const dispatchContent = createContentHarness(pageBody, {
    blobMap: {
      "https://verifikasi-sscasn.bkn.go.id/files/ktp-e2e.jpg": {
        type: "image/jpeg",
        bytes: "FAKE_JPEG_KTP",
      },
      "blob:https://verifikasi-sscasn.bkn.go.id/e2e-dn": {
        type: "application/pdf",
        bytes: "%PDF-1.4 DN",
      },
      "blob:https://verifikasi-sscasn.bkn.go.id/e2e-sl": {
        type: "application/pdf",
        bytes: "%PDF-1.4 SL",
      },
    },
  });

  // Wire sidepanel.js in a minimal DOM sandbox backed by the REAL content.js listener
  const elements = new Map();
  const getEl = (id) => {
    if (!elements.has(id)) {
      const el = new StubElement("div", { id });
      el.innerHTML = "";
      elements.set(id, el);
    }
    return elements.get(id);
  };
  getEl("inFormasi").value = "Umum";
  getEl("inJenjang").value = "SLTA";
  getEl("chkAutoValidTranskrip").checked = false;
  getEl("chkAutoValidLamaran").checked = false;

  const sentMessages = [];
  const analyzedDocTypes = [];

  class StubFormData {
    constructor() { this.map = new Map(); }
    append(k, v) { this.map.set(k, v); }
    get(k) { return this.map.get(k); }
  }
  class StubFile {
    constructor(parts, name, opts = {}) {
      this.parts = parts;
      this.name = name;
      this.type = opts.type || "";
    }
  }

  const spSandbox = {
    window: {},
    document: {
      getElementById: getEl,
      createElement: (tag) => {
        const el = new StubElement(tag);
        el.innerHTML = "";
        return el;
      },
      querySelectorAll: () => [],
    },
    FormData: StubFormData,
    File: StubFile,
    AbortSignal: { timeout: () => undefined },
    chrome: {
      runtime: { getURL: (p) => p },
      storage: { local: { get: (_k, cb) => cb && cb({}), set: () => {} } },
      tabs: {
        query: async () => [{ id: 77, url: "https://verifikasi-sscasn.bkn.go.id/portal/verification/verifikator/123/detail" }],
        sendMessage: async (_tabId, msg) => {
          sentMessages.push(msg);
          return dispatchContent(msg);
        },
      },
      scripting: { executeScript: async () => {} },
    },
    fetch: async (url, init = {}) => {
      if (url === "rules_2026.json") {
        return {
          ok: true,
          json: async () => realRulesJson,
        };
      }
      if (String(url).startsWith("data:")) {
        return { ok: true, blob: async () => ({ size: 10 }) };
      }
      if (String(url).endsWith("/health")) {
        return { ok: true, json: async () => ({ warmed: true }) };
      }
      if (String(url).endsWith("/pelamar/status")) {
        return { ok: true, json: async () => ({ loaded: false }) };
      }
      if (String(url).endsWith("/pelamar/lookup")) {
        return { ok: true, json: async () => ({ results: {} }) };
      }
      if (String(url).endsWith("/analyze")) {
        const dt = init.body?.get("doc_type");
        analyzedDocTypes.push(dt);
        return {
          ok: true,
          json: async () => ({
            ok: true,
            doc_type: dt,
            page_count: 1,
            identity: { nik: "3273010101020001", nama: "BUDI SANTOSO", tgl_lahir: "2002-01-01" },
            cross_check: { has_mismatch: false, fields: {} },
            findings: [{ severity: "MS", title: "OK", detail: "OK" }],
          }),
        };
      }
      return { ok: false, status: 404, json: async () => ({}) };
    },
    setTimeout,
    clearTimeout,
    setInterval: () => 0,
    clearInterval: () => {},
    performance: { now: () => 0 },
  };

  vm.runInNewContext(rulesEngineCode, spSandbox);
  vm.runInNewContext(sidepanelCode, spSandbox);
  // Wait a tick for async init() to bind listeners
  await new Promise((r) => setTimeout(r, 20));

  const quickClickListeners = getEl("btnQuickSlta").listeners.click || [];
  assert.equal(quickClickListeners.length, 1, "btnQuickSlta click listener should be bound");
  await quickClickListeners[0]();

  assert.ok(
    sentMessages.some((m) => m.type === "EXPAND_KTP_SECTION"),
    "Mode Cepat SLTA must send EXPAND_KTP_SECTION to content script"
  );
  assert.equal(ktpSummary.getAttribute("aria-expanded"), "true", "KTP accordion must be expanded on SSCASN page");
  assert.ok(analyzedDocTypes.includes("ktp"), "Lazy-mounted KTP image must be scanned after expanding KTP accordion");
  assert.ok(analyzedDocTypes.includes("transkrip_slta"), "Daftar Nilai must be scanned");
  assert.ok(analyzedDocTypes.includes("surat_lamaran"), "Surat Lamaran must be scanned");
  assert.ok(card1.querySelector("iframe[src]"), "Daftar Nilai viewer must stay open");
  assert.ok(card2.querySelector("iframe[src]"), "Surat Lamaran viewer must stay open");

  // Running Mode Cepat SLTA again keeps KTP expanded (never collapses)
  await quickClickListeners[0]();
  assert.equal(ktpSummary.getAttribute("aria-expanded"), "true");
  assert.equal(ktpSummary.clicks, 1);
});

test("EXTRACT_SSCASN_DATA never climbs from collapsed KTP card into sibling profile header to grab Pas Foto (even without OTHER_ACCORDION_RE in wrapper)", async () => {
  const body = new StubElement("body");
  const topCard = new StubElement("div", { className: "detail-top-card" });

  const profileRow = new StubElement("div", { className: "profile-header" });
  profileRow.appendChild(
    new StubElement("img", {
      src: "https://verifikasi-sscasn.bkn.go.id/files/photo-profile-1671082501010006.jpg",
      naturalWidth: 160,
      naturalHeight: 160,
    })
  );
  profileRow.appendChild(
    new StubElement("div", {
      textContent:
        "1671082501010006\nPALEMBANG, Tgl Lahir Ijazah :25-01-2001, Tgl Lahir KTP :25-01-2001 Pria\nBELUM_KAWIN__ Domisili : -",
    })
  );
  topCard.appendChild(profileRow);

  const toolbar = new StubElement("div");
  toolbar.appendChild(new StubElement("button", { textContent: "Expand All" }));
  toolbar.appendChild(new StubElement("button", { textContent: "Collapse All" }));
  topCard.appendChild(toolbar);

  const ktpCard = new StubElement("div", { className: "ktp-card" });
  let isOpen = false;
  let ktpBody = null;
  const ktpHeader = new StubElement("div", {
    className: "flex justify-between cursor-pointer",
    onClick() {
      isOpen = !isOpen;
      if (isOpen && !ktpBody) {
        setTimeout(() => {
          ktpBody = new StubElement("div", { className: "ktp-body" });
          ktpBody.appendChild(
            new StubElement("img", {
              src: "https://verifikasi-sscasn.bkn.go.id/files/real-ktp-1671082501010006.jpg",
              naturalWidth: 640,
              naturalHeight: 400,
            })
          );
          ktpCard.appendChild(ktpBody);
        }, 25);
      }
    },
  });
  ktpHeader.appendChild(new StubElement("span", { textContent: "KARTU TANDA PENDUDUK (KTP)" }));
  ktpHeader.appendChild(new StubElement("svg"));
  ktpCard.appendChild(ktpHeader);
  topCard.appendChild(ktpCard);
  body.appendChild(topCard);

  // Sibling section BELOW topCard (so topCard itself does NOT contain FORMASI DILAMAR!)
  const otherSection = new StubElement("div");
  otherSection.appendChild(new StubElement("span", { textContent: "FORMASI DILAMAR" }));
  body.appendChild(otherSection);

  const dispatch = createContentHarness(body);

  // Before expand: must NOT grab profile photo as docType="ktp"
  const before = await dispatch({ type: "EXTRACT_SSCASN_DATA" });
  assert.equal(before?.ok, true);
  assert.equal(
    (before.data.docs || []).some((d) => d.docType === "ktp"),
    false,
    "collapsed KTP card must NOT climb out and grab profile Pas Foto"
  );

  // Expanding with waitForImg=true mounts and returns the real KTP image URL
  const exp = await dispatch({ type: "EXPAND_KTP_SECTION", waitForImg: true });
  assert.equal(exp?.ok, true);
  assert.equal(exp.ktpImgUrl, "https://verifikasi-sscasn.bkn.go.id/files/real-ktp-1671082501010006.jpg");

  // After expand: EXTRACT_SSCASN_DATA finds the real KTP image
  const after = await dispatch({ type: "EXTRACT_SSCASN_DATA" });
  const ktpDoc = (after.data.docs || []).find((d) => d.docType === "ktp");
  assert.equal(ktpDoc?.url, "https://verifikasi-sscasn.bkn.go.id/files/real-ktp-1671082501010006.jpg");
});

test("EXPAND_KTP_SECTION waits for async KTP image even when accordion is alreadyExpanded and ignores spinner/SVG placeholders", async () => {
  const body = new StubElement("body");
  const ktpPanel = new StubElement("div", { className: "MuiAccordion-root Mui-expanded" });
  const ktpHeader = new StubElement("div", {
    className: "MuiAccordionSummary-root Mui-expanded",
    role: "button",
    "aria-expanded": "true",
  });
  ktpHeader.appendChild(new StubElement("span", { textContent: "KARTU TANDA PENDUDUK (KTP)" }));

  const ktpBody = new StubElement("div", { className: "MuiCollapse-root MuiCollapse-entered" });
  const spinnerImg = new StubElement("img", {
    src: "data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=",
    naturalWidth: 32,
    naturalHeight: 32,
  });
  ktpBody.appendChild(spinnerImg);
  ktpPanel.appendChild(ktpHeader);
  ktpPanel.appendChild(ktpBody);
  body.appendChild(ktpPanel);

  // Real KTP image arrives asynchronously 40ms later
  setTimeout(() => {
    ktpBody.removeChild(spinnerImg);
    ktpBody.appendChild(
      new StubElement("img", {
        src: "https://verifikasi-sscasn.bkn.go.id/files/async-ktp.jpg",
        naturalWidth: 640,
        naturalHeight: 400,
      })
    );
  }, 40);

  const dispatch = createContentHarness(body);
  const resp = await dispatch({ type: "EXPAND_KTP_SECTION", waitForImg: true });
  assert.equal(resp?.ok, true);
  assert.equal(resp.alreadyExpanded, true);
  assert.equal(ktpHeader.clicks, 0, "must NOT toggle an already-expanded KTP accordion");
  assert.equal(
    resp.ktpImgUrl,
    "https://verifikasi-sscasn.bkn.go.id/files/async-ktp.jpg",
    "must wait for real async KTP image instead of returning immediately with empty/SVG placeholder"
  );
});

test("Mode Cepat SLTA recovers KTP OCR + dispatches APPLY_KTP_HIGHLIGHTS on first run when prefetched docKtp was stale/placeholder before expand", async () => {
  const pageBody = new StubElement("body");
  pageBody.appendChild(
    new StubElement("div", {
      textContent: "M. FAJAR SIDIQ\n1671082501010006\nPALEMBANG, Tgl Lahir Ijazah: 25-01-2001\nTgl Lahir KTP: 25-01-2001",
    })
  );

  const ktpAccordion = new StubElement("div", { className: "MuiAccordion-root" });
  const ktpCollapse = new StubElement("div", { className: "MuiCollapse-root MuiCollapse-hidden" });
  const ktpSummary = new StubElement("div", {
    className: "MuiAccordionSummary-root",
    role: "button",
    "aria-expanded": "false",
    onClick() {
      const next = ktpSummary.getAttribute("aria-expanded") !== "true";
      ktpSummary.setAttribute("aria-expanded", next ? "true" : "false");
      ktpCollapse.classList.toggle("MuiCollapse-hidden", !next);
      ktpCollapse.classList.toggle("MuiCollapse-entered", next);
      if (next && !ktpCollapse.querySelector("img")) {
        ktpCollapse.appendChild(
          new StubElement("img", {
            alt: "KTP",
            src: "https://verifikasi-sscasn.bkn.go.id/files/real-ktp.jpg",
            naturalWidth: 640,
            naturalHeight: 400,
          })
        );
      }
    },
  });
  ktpSummary.appendChild(new StubElement("p", { textContent: "KARTU TANDA PENDUDUK (KTP)" }));
  ktpAccordion.appendChild(ktpSummary);
  ktpAccordion.appendChild(ktpCollapse);
  pageBody.appendChild(ktpAccordion);

  const card1 = new StubElement("div");
  card1.appendChild(new StubElement("input", { type: "checkbox" }));
  card1.appendChild(
    new StubElement("button", {
      textContent: "Transkrip atau Daftar Nilai Asli",
      onClick() {
        card1.appendChild(new StubElement("iframe", { src: "blob:https://verifikasi-sscasn.bkn.go.id/dn-rec" }));
      },
    })
  );
  const card2 = new StubElement("div");
  card2.appendChild(new StubElement("input", { type: "checkbox" }));
  card2.appendChild(
    new StubElement("button", {
      textContent: "Surat Lamaran sesuai format SSCASN",
      onClick() {
        card2.appendChild(new StubElement("iframe", { src: "blob:https://verifikasi-sscasn.bkn.go.id/sl-rec" }));
      },
    })
  );
  pageBody.appendChild(card1);
  pageBody.appendChild(card2);

  const dispatchContent = createContentHarness(pageBody, {
    blobMap: {
      "https://verifikasi-sscasn.bkn.go.id/files/stale-placeholder.jpg": {
        type: "image/jpeg",
        bytes: "PLACEHOLDER_IMG",
      },
      "https://verifikasi-sscasn.bkn.go.id/files/real-ktp.jpg": {
        type: "image/jpeg",
        bytes: "REAL_KTP_BYTES",
      },
      "blob:https://verifikasi-sscasn.bkn.go.id/dn-rec": {
        type: "application/pdf",
        bytes: "%PDF-1.4 DN",
      },
      "blob:https://verifikasi-sscasn.bkn.go.id/sl-rec": {
        type: "application/pdf",
        bytes: "%PDF-1.4 SL",
      },
    },
  });

  const elements = new Map();
  const getEl = (id) => {
    if (!elements.has(id)) {
      const el = new StubElement("div", { id });
      el.innerHTML = "";
      elements.set(id, el);
    }
    return elements.get(id);
  };
  getEl("inFormasi").value = "Umum";
  getEl("inJenjang").value = "SLTA";
  getEl("chkAutoValidTranskrip").checked = false;
  getEl("chkAutoValidLamaran").checked = false;
  getEl("chkHighlightDocs").checked = true;

  const sentMessages = [];
  let ktpAnalyzeAttempts = 0;

  class StubFormData {
    constructor() { this.map = new Map(); }
    append(k, v) { this.map.set(k, v); }
    get(k) { return this.map.get(k); }
  }
  class StubFile {
    constructor(parts, name, opts = {}) {
      this.parts = parts;
      this.name = name;
      this.type = opts.type || "";
    }
  }

  const spSandbox = {
    window: {},
    document: {
      getElementById: getEl,
      createElement: (tag) => {
        const el = new StubElement(tag);
        el.innerHTML = "";
        return el;
      },
      querySelectorAll: () => [],
    },
    FormData: StubFormData,
    File: StubFile,
    AbortSignal: { timeout: () => undefined },
    chrome: {
      runtime: { getURL: (p) => p },
      storage: { local: { get: (_k, cb) => cb && cb({}), set: () => {} } },
      tabs: {
        query: async () => [{ id: 88, url: "https://verifikasi-sscasn.bkn.go.id/portal/verification/verifikator/123/detail" }],
        sendMessage: async (_tabId, msg) => {
          sentMessages.push(msg);
          if (msg.type === "EXTRACT_SSCASN_DATA") {
            return {
              ok: true,
              data: {
                nik: "1671082501010006",
                nama: "",
                tempat_lahir_ktp: "PALEMBANG",
                tgl_lahir_ktp: "2001-01-25",
                tgl_lahir_ijazah: "2001-01-25",
                formasi: "Umum",
                jabatan: "PENGADMINISTRASI PERKANTORAN",
                docs: [
                  { url: "https://verifikasi-sscasn.bkn.go.id/files/stale-placeholder.jpg", label: "e-KTP", kind: "image", docType: "ktp", mode: "direct" },
                  { buttonText: "Transkrip atau Daftar Nilai Asli", label: "Transkrip", kind: "pdf", docType: "transkrip", mode: "modal_button" },
                  { buttonText: "Surat Lamaran sesuai format SSCASN", label: "Surat Lamaran", kind: "pdf", docType: "surat_lamaran", mode: "modal_button" },
                ],
              },
            };
          }
          return dispatchContent(msg);
        },
      },
      scripting: { executeScript: async () => {} },
    },
    fetch: async (url, init = {}) => {
      if (url === "rules_2026.json") return { ok: true, json: async () => realRulesJson };
      if (String(url).startsWith("data:")) {
        const raw = Buffer.from(String(url).split(",")[1] || "", "base64").toString("utf8");
        return { ok: true, blob: async () => ({ size: raw.length, _raw: raw }) };
      }
      if (String(url).endsWith("/health")) return { ok: true, json: async () => ({ warmed: true }) };
      if (String(url).endsWith("/pelamar/status")) return { ok: true, json: async () => ({ loaded: false }) };
      if (String(url).endsWith("/pelamar/lookup")) return { ok: true, json: async () => ({ results: {} }) };
      if (String(url).endsWith("/analyze")) {
        const dt = init.body?.get("doc_type");
        const f = init.body?.get("file");
        const rawText = f?.parts?.[0]?._raw || "";
        if (dt === "ktp") {
          ktpAnalyzeAttempts += 1;
          if (rawText === "PLACEHOLDER_IMG") {
            return {
              ok: true,
              json: async () => ({
                ok: true,
                doc_type: "ktp",
                page_count: 1,
                identity: { nik: "", nama: "", tempat_lahir: "", tgl_lahir: "" },
                cross_check: { has_mismatch: false, fields: {} },
                findings: [{ severity: "INFO", title: "OCR e-KTP kurang jelas", detail: "placeholder" }],
                highlights: [],
              }),
            };
          }
          return {
            ok: true,
            json: async () => ({
              ok: true,
              doc_type: "ktp",
              page_count: 1,
              identity: { nik: "1671082501010006", nama: "M.FAJAR SIDIQ", tempat_lahir: "PALEMBANG", tgl_lahir: "2001-01-25" },
              cross_check: {
                has_mismatch: false,
                fields: {
                  nik: { status: "match" },
                  tgl_lahir: { status: "match" },
                },
              },
              findings: [{ severity: "MS", title: "OCR e-KTP Terbaca", detail: "OK" }],
              highlights: [
                { key: "nik", label: "OK NIK", severity: "MS", bbox_norm: [0.05, 0.2, 0.6, 0.28] },
                { key: "nama", label: "CEK Nama", severity: "INFO", bbox_norm: [0.05, 0.3, 0.5, 0.36] },
                { key: "tgl_lahir", label: "OK Tgl Lahir", severity: "MS", bbox_norm: [0.05, 0.38, 0.55, 0.44] },
              ],
            }),
          };
        }
        return {
          ok: true,
          json: async () => ({
            ok: true,
            doc_type: dt,
            page_count: 1,
            identity: { nik: "1671082501010006", nama: "M.FAJAR SIDIQ", tgl_lahir: "2001-01-25" },
            cross_check: { has_mismatch: false, fields: {} },
            findings: [{ severity: "MS", title: "OK", detail: "OK" }],
            highlights: [],
          }),
        };
      }
      return { ok: false, status: 404, json: async () => ({}) };
    },
    setTimeout,
    clearTimeout,
    setInterval: () => 0,
    clearInterval: () => {},
    performance: { now: () => 0 },
  };

  vm.runInNewContext(rulesEngineCode, spSandbox);
  vm.runInNewContext(sidepanelCode, spSandbox);
  await new Promise((r) => setTimeout(r, 20));

  // Trigger Mode Cepat SLTA (simulating pre-expand stale/placeholder KTP URL in extracted pageData)
  const quickClickListeners = getEl("btnQuickSlta").listeners.click || [];
  assert.equal(quickClickListeners.length, 1);
  await quickClickListeners[0]();
  await new Promise((r) => setTimeout(r, 30));

  assert.equal(ktpAnalyzeAttempts, 2, "must re-OCR real expanded KTP image after placeholder returned empty identity");
  const hlMsg = sentMessages.find((m) => m.type === "APPLY_KTP_HIGHLIGHTS");
  assert.ok(hlMsg, "must dispatch APPLY_KTP_HIGHLIGHTS on the very first run after recovering real KTP image");
  assert.equal(hlMsg.highlights.length, 3);
  assert.equal(hlMsg.ktpImgUrl, "https://verifikasi-sscasn.bkn.go.id/files/real-ktp.jpg");
});
