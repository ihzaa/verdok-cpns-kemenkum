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
      if (["innerText", "textContent", "className", "onClick", "style", "hidden", "open", "disabled"].includes(k)) {
        continue;
      }
      this.attrs[k] = String(v);
    }
    this.children = [];
    this.parentElement = null;
    this._ownText = attrs.textContent ?? attrs.innerText ?? "";
    this.style = { ...(attrs.style || {}) };
    this._hidden = Boolean(attrs.hidden);
    this.open = Boolean(attrs.open);
    this.disabled = Boolean(attrs.disabled);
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
    this.clicks = 0;
  }

  get id() { return this.attrs.id || ""; }
  set id(v) { this.attrs.id = String(v); }
  get className() { return Array.from(this.classList._set).join(" "); }
  set className(val) { this.classList._set = new Set(String(val || "").split(/\s+/).filter(Boolean)); }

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
      if (cur._hidden || cur.style?.display === "none") return null;
      if (cur.classList?.contains("hidden") || cur.classList?.contains("d-none")) return null;
      cur = cur.parentElement;
    }
    return {};
  }

  get textContent() {
    const childText = this.children.map((c) => c.textContent).filter(Boolean).join(" ");
    if (this._ownText && childText) return `${this._ownText} ${childText}`;
    return this._ownText || childText;
  }
  set textContent(v) { this._ownText = String(v ?? ""); }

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
  set innerText(v) { this._ownText = String(v ?? ""); }

  appendChild(child) {
    child.parentElement = this;
    this.children.push(child);
    return child;
  }

  getAttribute(name) {
    if (name === "open") return this.open ? "" : null;
    if (name === "hidden") return this._hidden ? "" : null;
    return Object.prototype.hasOwnProperty.call(this.attrs, name) ? this.attrs[name] : null;
  }
  setAttribute(name, val) {
    if (name === "open") this.open = true;
    this.attrs[name] = String(val);
  }
  removeAttribute(name) { delete this.attrs[name]; }
  hasAttribute(name) { return this.getAttribute(name) !== null; }

  click() {
    this.clicks += 1;
    let cur = this;
    while (cur) {
      if (cur.onClick) cur.onClick(cur);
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
  return false;
}

function matchesAny(el, selectorList) {
  return selectorList.split(",").some((part) => matchesSingle(el, part));
}

function makeMatPanel(title, { idSuffix, initiallyExpanded = false, rows = [] } = {}) {
  const panel = new StubElement("mat-expansion-panel", {
    className: `mat-expansion-panel${initiallyExpanded ? " mat-expanded" : ""}`,
  });
  const content = new StubElement("div", {
    id: `cdk-accordion-child-${idSuffix}`,
    role: "region",
    className: "mat-expansion-panel-content",
    style: {
      height: initiallyExpanded ? "auto" : "0px",
      visibility: initiallyExpanded ? "visible" : "hidden",
      overflow: "hidden",
    },
  });
  const panelBody = new StubElement("div", { className: "mat-expansion-panel-body" });
  const table = new StubElement("table");
  for (const [k, v] of rows) {
    const tr = new StubElement("tr");
    tr.appendChild(new StubElement("td", { textContent: k }));
    tr.appendChild(new StubElement("td", { textContent: v }));
    table.appendChild(tr);
  }
  panelBody.appendChild(table);
  content.appendChild(panelBody);

  const header = new StubElement("mat-expansion-panel-header", {
    id: `mat-expansion-panel-header-${idSuffix}`,
    role: "button",
    tabindex: "0",
    className: `mat-expansion-panel-header${initiallyExpanded ? " mat-expanded" : ""}`,
    "aria-expanded": initiallyExpanded ? "true" : "false",
    "aria-controls": `cdk-accordion-child-${idSuffix}`,
    onClick() {
      const opening = header.getAttribute("aria-expanded") !== "true";
      header.setAttribute("aria-expanded", opening ? "true" : "false");
      header.classList.toggle("mat-expanded", opening);
      panel.classList.toggle("mat-expanded", opening);
      content.style.height = opening ? "auto" : "0px";
      content.style.visibility = opening ? "visible" : "hidden";
    },
  });
  const span = new StubElement("span", { className: "mat-content" });
  span.appendChild(new StubElement("mat-panel-title", { textContent: title }));
  header.appendChild(span);
  header.appendChild(new StubElement("span", { className: "mat-expansion-indicator" }));

  panel.appendChild(header);
  panel.appendChild(content);
  return { panel, header, content };
}

function createHarness(body, { url } = {}) {
  let obsCallback = null;
  const timers = new Map();
  let nextTimerId = 1;
  const windowListeners = {};
  const location = {
    href: url || "https://verifikasi-sscasn.bkn.go.id/portal/verification/verifikator/abc/detail",
  };
  const doc = {
    body,
    head: { appendChild() {} },
    title: "Verifikasi",
    contains(el) { return body.contains(el); },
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

  const sandbox = {
    window: {
      location,
      HTMLTextAreaElement: { prototype: {} },
      addEventListener(evt, fn) {
        if (!windowListeners[evt]) windowListeners[evt] = [];
        windowListeners[evt].push(fn);
      },
      getComputedStyle: (el) => ({
        display: el.style?.display || "block",
        visibility: el.style?.visibility || "visible",
        height: el.style?.height || "auto",
        maxHeight: "none",
        overflow: el.style?.overflow || "visible",
        overflowY: el.style?.overflow || "visible",
        cursor: "auto",
      }),
    },
    document: doc,
    chrome: {
      storage: { local: { get(_k, cb) { cb({}); } } },
      runtime: {
        onMessage: { addListener() {} },
        sendMessage() { return Promise.resolve({}); },
      },
    },
    MutationObserver: class {
      constructor(cb) { obsCallback = cb; }
      observe() {}
      disconnect() {}
    },
    setTimeout(fn) {
      const id = nextTimerId++;
      timers.set(id, fn);
      return id;
    },
    clearTimeout(id) {
      timers.delete(id);
    },
    setInterval() { return 0; },
    clearInterval() {},
    URL,
    Event: class {},
    MouseEvent: class {},
    KeyboardEvent: class {},
  };

  vm.runInNewContext(contentCode, sandbox);

  return {
    location,
    flushTimers() {
      const pending = Array.from(timers.entries());
      timers.clear();
      for (const [, fn] of pending) fn();
    },
    triggerMutation(addedNodes = []) {
      obsCallback?.([{ type: "childList", target: body, addedNodes }]);
    },
    emitWindow(evt) {
      for (const fn of windowListeners[evt] || []) fn();
    },
  };
}

test("auto-expands FORMASI DILAMAR and PENDIDIKAN on /detail without touching KTP, Expand All, Collapse All, or Submit", () => {
  const body = new StubElement("body");
  const nikEl = new StubElement("div", { textContent: "NIK : 3174010101000001" });
  const expandAllBtn = new StubElement("button", { textContent: "Expand All" });
  const collapseAllBtn = new StubElement("button", { textContent: "Collapse All" });
  const submitBtn = new StubElement("button", { textContent: "Submit Verifikasi" });

  const accordion = new StubElement("mat-accordion");
  const ktp = makeMatPanel("KARTU TANDA PENDUDUK (KTP)", { idSuffix: 0 });
  const formasi = makeMatPanel("FORMASI DILAMAR", {
    idSuffix: 1,
    rows: [
      ["Jabatan", "Pranata Komputer Ahli Pertama"],
      ["Jenis Formasi", "UMUM"],
      ["Lokasi Formasi", "Kementerian Hukum - Unit Utama"],
      ["Prioritas", "Non Asn Tidak Terdata"],
    ],
  });
  const pendidikan = makeMatPanel("PENDIDIKAN", {
    idSuffix: 2,
    rows: [
      ["Kualifikasi Pendidikan Pada Formasi", "S-1 TEKNIK INFORMATIKA"],
      ["Perguruan Tinggi", "Universitas Bina Nusantara"],
      ["Tahun Lulus", "2023"],
      ["No Ijazah", "552012023014705"],
      ["Tanggal Ijazah", "11-10-2023"],
      ["Keterangan Pendidikan", "-"],
    ],
  });

  accordion.appendChild(ktp.panel);
  accordion.appendChild(formasi.panel);
  accordion.appendChild(pendidikan.panel);
  body.appendChild(nikEl);
  body.appendChild(expandAllBtn);
  body.appendChild(collapseAllBtn);
  body.appendChild(submitBtn);
  body.appendChild(accordion);

  const h = createHarness(body);
  h.flushTimers();

  assert.equal(formasi.header.getAttribute("aria-expanded"), "true");
  assert.equal(formasi.header.clicks, 1);
  assert.equal(pendidikan.header.getAttribute("aria-expanded"), "true");
  assert.equal(pendidikan.header.clicks, 1);
  assert.equal(ktp.header.getAttribute("aria-expanded"), "false");
  assert.equal(ktp.header.clicks, 0);
  assert.equal(expandAllBtn.clicks, 0);
  assert.equal(collapseAllBtn.clicks, 0);
  assert.equal(submitBtn.clicks, 0);

  // User manually collapses FORMASI DILAMAR — subsequent mutation on same applicant must NOT re-open it
  formasi.header.click();
  assert.equal(formasi.header.getAttribute("aria-expanded"), "false");
  assert.equal(formasi.header.clicks, 2);

  h.triggerMutation([new StubElement("div", { textContent: "update" })]);
  h.flushTimers();

  assert.equal(formasi.header.getAttribute("aria-expanded"), "false");
  assert.equal(formasi.header.clicks, 2, "must not fight user manual collapse on same applicant");
  assert.equal(pendidikan.header.clicks, 1);

  // Switching to a different applicant (new NIK on same URL) re-expands collapsed sections
  nikEl.textContent = "NIK : 3174010101000099";
  h.triggerMutation([nikEl]);
  h.flushTimers();

  assert.equal(formasi.header.getAttribute("aria-expanded"), "true");
  assert.equal(formasi.header.clicks, 3);
  assert.equal(pendidikan.header.getAttribute("aria-expanded"), "true");
  assert.equal(pendidikan.header.clicks, 1, "already expanded PENDIDIKAN must not be clicked again");
});

test("never collapses already-expanded FORMASI DILAMAR / PENDIDIKAN and handles lazy-mounted PENDIDIKAN", () => {
  const body = new StubElement("body");
  const accordion = new StubElement("mat-accordion");
  const formasi = makeMatPanel("FORMASI DILAMAR", { idSuffix: 1, initiallyExpanded: true });
  accordion.appendChild(formasi.panel);
  body.appendChild(accordion);

  const h = createHarness(body);
  h.flushTimers();

  assert.equal(formasi.header.getAttribute("aria-expanded"), "true");
  assert.equal(formasi.header.clicks, 0, "must not click already-expanded FORMASI DILAMAR");

  // PENDIDIKAN mounts later via Angular lazy render
  const pendidikan = makeMatPanel("PENDIDIKAN", { idSuffix: 2, initiallyExpanded: false });
  accordion.appendChild(pendidikan.panel);
  h.triggerMutation([pendidikan.panel]);
  h.flushTimers();

  assert.equal(pendidikan.header.getAttribute("aria-expanded"), "true");
  assert.equal(pendidikan.header.clicks, 1);
  assert.equal(formasi.header.clicks, 0);
});

test("does not auto-expand outside /detail or on /supervisor/detail", () => {
  for (const url of [
    "https://verifikasi-sscasn.bkn.go.id/portal/verification/verifikator/abc",
    "https://verifikasi-sscasn.bkn.go.id/portal/verification/supervisor/abc/detail",
  ]) {
    const body = new StubElement("body");
    const accordion = new StubElement("mat-accordion");
    const formasi = makeMatPanel("FORMASI DILAMAR", { idSuffix: 1 });
    const pendidikan = makeMatPanel("PENDIDIKAN", { idSuffix: 2 });
    accordion.appendChild(formasi.panel);
    accordion.appendChild(pendidikan.panel);
    body.appendChild(accordion);

    const h = createHarness(body, { url });
    h.triggerMutation([accordion]);
    h.flushTimers();

    assert.equal(formasi.header.clicks, 0, `must not click FORMASI DILAMAR on ${url}`);
    assert.equal(pendidikan.header.clicks, 0, `must not click PENDIDIKAN on ${url}`);
  }
});

test("resets auto-expand tracking after navigating from /detail -> list -> /detail", () => {
  const body = new StubElement("body");
  const accordion = new StubElement("mat-accordion");
  const formasi = makeMatPanel("FORMASI DILAMAR", { idSuffix: 1 });
  const pendidikan = makeMatPanel("PENDIDIKAN", { idSuffix: 2 });
  accordion.appendChild(formasi.panel);
  accordion.appendChild(pendidikan.panel);
  body.appendChild(accordion);

  const h = createHarness(body, {
    url: "https://verifikasi-sscasn.bkn.go.id/portal/verification/verifikator/abc/detail",
  });
  h.flushTimers();
  assert.equal(formasi.header.clicks, 1);
  assert.equal(pendidikan.header.clicks, 1);

  // Simulate user returning to list page, then opening a new applicant with collapsed panels at same URL
  h.location.href = "https://verifikasi-sscasn.bkn.go.id/portal/verification/verifikator/abc";
  h.emitWindow("popstate");
  formasi.header.click(); // collapse
  pendidikan.header.click(); // collapse
  assert.equal(formasi.header.getAttribute("aria-expanded"), "false");
  assert.equal(pendidikan.header.getAttribute("aria-expanded"), "false");

  h.location.href = "https://verifikasi-sscasn.bkn.go.id/portal/verification/verifikator/abc/detail";
  h.emitWindow("popstate");
  h.flushTimers();

  assert.equal(formasi.header.getAttribute("aria-expanded"), "true");
  assert.equal(pendidikan.header.getAttribute("aria-expanded"), "true");
});
