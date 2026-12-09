import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const contentCode = fs.readFileSync(path.join(__dirname, "content.js"), "utf8");
const sidepanelCode = fs.readFileSync(path.join(__dirname, "sidepanel.js"), "utf8");

class StubElement {
  constructor(tagName, attrs = {}) {
    this.tagName = tagName.toUpperCase();
    this.attrs = { ...attrs };
    this.children = [];
    this.parentElement = null;
    this.innerText = attrs.innerText || "";
    this.textContent = attrs.textContent || attrs.innerText || "";
    this.offsetParent = attrs.hidden ? null : {};
    this.disabled = Boolean(attrs.disabled);
    this.classList = {
      _set: new Set((attrs.className || "").split(/\s+/).filter(Boolean)),
      contains(c) { return this._set.has(c); },
      add(c) { this._set.add(c); },
      remove(c) { this._set.delete(c); },
    };
    this.onClick = attrs.onClick || null;
    this.clicks = 0;
  }

  appendChild(child) {
    child.parentElement = this;
    this.children.push(child);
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
    return Object.prototype.hasOwnProperty.call(this.attrs, name) ? this.attrs[name] : null;
  }

  setAttribute(name, val) {
    this.attrs[name] = String(val);
  }

  click() {
    this.clicks += 1;
    if (this.onClick) this.onClick(this);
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
  if (s === "button") return el.tagName === "BUTTON";
  if (s === "svg") return el.tagName === "SVG";
  if (s === "i") return el.tagName === "I";
  if (s === "a") return el.tagName === "A";
  if (s === "canvas") return el.tagName === "CANVAS";
  if (s === "section") return el.tagName === "SECTION";
  if (s === ".card") return el.classList.contains("card");
  if (s === ".MuiPaper-root") return el.classList.contains("MuiPaper-root");
  if (s === 'input[type="checkbox"]') return el.tagName === "INPUT" && el.getAttribute("type") === "checkbox";
  if (s === '[role="switch"]') return el.getAttribute("role") === "switch";
  if (s === '[role="button"]') return el.getAttribute("role") === "button";
  if (s === "iframe[src]") return el.tagName === "IFRAME" && el.getAttribute("src") !== null;
  if (s === "embed[src]") return el.tagName === "EMBED" && el.getAttribute("src") !== null;
  if (s === "object[data]") return el.tagName === "OBJECT" && el.getAttribute("data") !== null;
  return false;
}

function matchesAny(el, selectorList) {
  return selectorList.split(",").some((part) => matchesSingle(el, part));
}

function createHarness(body, blobMap) {
  let listener = null;
  const doc = {
    body,
    head: { appendChild() {} },
    title: "Verifikasi",
    contains(el) {
      return body.contains(el);
    },
    getElementById() { return null; },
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
      location: { href: "https://verifikasi-sscasn.bkn.go.id/portal/verification/verifikator/123/detail" },
      HTMLTextAreaElement: { prototype: {} },
    },
    document: doc,
    FileReader: StubFileReader,
    fetch: async (url) => {
      const entry = blobMap[url];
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

function wrapDeep(leaf, depth) {
  let cur = leaf;
  for (let i = 0; i < depth; i++) {
    const d = new StubElement("div");
    d.appendChild(cur);
    cur = d;
  }
  return cur;
}

test("Card 2 (Surat Lamaran) never grabs Card 1 (Daftar Nilai) PDF when cards are nested >6 levels with role=switch and Card 1 viewer stays open", async () => {
  const body = new StubElement("body");
  const outerSection = new StubElement("section", { className: "card" });
  body.appendChild(outerSection);

  const blobMap = {
    "blob:https://verifikasi-sscasn.bkn.go.id/daftar-nilai-1hal": {
      type: "application/pdf",
      bytes: "%PDF-1.4 DAFTAR_NILAI_1HAL",
    },
    "blob:https://verifikasi-sscasn.bkn.go.id/surat-lamaran-2hal": {
      type: "application/pdf",
      bytes: "%PDF-1.4 SURAT_LAMARAN_2HAL",
    },
  };

  // Card 1: Daftar Nilai (button nested 7 levels deep inside card, uses role="switch", viewer stays open)
  const card1 = new StubElement("div");
  const sw1 = new StubElement("button", { role: "switch", "aria-checked": "true" });
  card1.appendChild(sw1);
  const extLink1 = new StubElement("button", { title: "Buka di tab baru" });
  extLink1.appendChild(new StubElement("svg"));
  const btn1 = new StubElement("button", {
    innerText: "Transkrip atau Daftar Nilai Asli",
    onClick() {
      const wrap = new StubElement("div");
      const iframe = new StubElement("iframe", {
        src: "blob:https://verifikasi-sscasn.bkn.go.id/daftar-nilai-1hal",
      });
      wrap.appendChild(iframe);
      card1.appendChild(wrap);
    },
  });
  const btn1Row = new StubElement("div");
  btn1Row.appendChild(btn1);
  btn1Row.appendChild(extLink1);
  card1.appendChild(wrapDeep(btn1Row, 7));
  outerSection.appendChild(card1);

  // Card 2: Surat Lamaran (button nested 7 levels deep inside card, uses role="switch")
  const card2 = new StubElement("div");
  const sw2 = new StubElement("button", { role: "switch", "aria-checked": "true" });
  card2.appendChild(sw2);
  const btn2 = new StubElement("button", {
    innerText: "Surat Lamaran sesuai format SSCASN",
    onClick() {
      const wrap = new StubElement("div");
      const iframe = new StubElement("iframe", {
        src: "blob:https://verifikasi-sscasn.bkn.go.id/surat-lamaran-2hal",
      });
      wrap.appendChild(iframe);
      card2.appendChild(wrap);
    },
  });
  card2.appendChild(wrapDeep(btn2, 7));
  outerSection.appendChild(card2);

  const dispatch = createHarness(body, blobMap);

  const r1 = await dispatch({
    type: "OPEN_AND_FETCH_DOC_BUTTON",
    buttonText: "Transkrip atau Daftar Nilai Asli",
    autoClose: true,
  });
  assert.equal(r1.ok, true);
  assert.equal(Buffer.from(r1.base64, "base64").toString(), "%PDF-1.4 DAFTAR_NILAI_1HAL");
  assert.equal(r1.sourceUrl, "blob:https://verifikasi-sscasn.bkn.go.id/daftar-nilai-1hal");
  assert.equal(extLink1.clicks, 0, "must never click external-link icon button");

  // Card 1 viewer is still open (no close button rendered on Card 1)!
  // Fetching Card 2 MUST click btn2 and return Surat Lamaran (NOT Daftar Nilai!)
  const r2 = await dispatch({
    type: "OPEN_AND_FETCH_DOC_BUTTON",
    buttonText: "Surat Lamaran sesuai format SSCASN",
    autoClose: true,
    excludeUrls: [r1.sourceUrl],
  });
  assert.equal(r2.ok, true);
  assert.equal(btn2.clicks, 1, "must click Card 2 button");
  assert.equal(Buffer.from(r2.base64, "base64").toString(), "%PDF-1.4 SURAT_LAMARAN_2HAL");
  assert.equal(r2.sourceUrl, "blob:https://verifikasi-sscasn.bkn.go.id/surat-lamaran-2hal");
});

test("closeViewerNear clicks SSCASN pink icon-only SVG close button in viewer wrapper without touching external-link or footer buttons", async () => {
  const body = new StubElement("body");
  const card = new StubElement("div");
  const cb = new StubElement("input", { type: "checkbox" });
  card.appendChild(cb);

  const extLink = new StubElement("button");
  extLink.appendChild(new StubElement("svg"));
  const footerTutup = new StubElement("button", { innerText: "TUTUP" });
  const footerSubmit = new StubElement("button", { innerText: "SUBMIT VERIFIKASI" });
  body.appendChild(footerTutup);
  body.appendChild(footerSubmit);

  let closeClicked = false;
  let viewerWrap = null;
  const btn = new StubElement("button", {
    innerText: "Transkrip atau Daftar Nilai Asli",
    onClick() {
      viewerWrap = new StubElement("div");
      const pinkCloseBtn = new StubElement("button", {
        onClick() {
          closeClicked = true;
          card.removeChild(viewerWrap);
        },
      });
      pinkCloseBtn.appendChild(new StubElement("svg"));
      const iframe = new StubElement("iframe", {
        src: "blob:https://verifikasi-sscasn.bkn.go.id/doc-with-svg-close",
      });
      viewerWrap.appendChild(pinkCloseBtn);
      viewerWrap.appendChild(iframe);
      card.appendChild(viewerWrap);
    },
  });
  const leftCol = new StubElement("div");
  leftCol.appendChild(btn);
  leftCol.appendChild(extLink);
  card.appendChild(leftCol);
  body.appendChild(card);

  const dispatch = createHarness(body, {
    "blob:https://verifikasi-sscasn.bkn.go.id/doc-with-svg-close": {
      type: "application/pdf",
      bytes: "%PDF-1.4 DOC_SVG_CLOSE",
    },
  });

  const resp = await dispatch({
    type: "OPEN_AND_FETCH_DOC_BUTTON",
    buttonText: "Transkrip atau Daftar Nilai Asli",
    autoClose: true,
  });
  assert.equal(resp.ok, true);
  assert.equal(closeClicked, true, "must click icon-only SVG close button inside viewer wrapper");
  assert.equal(extLink.clicks, 0, "must never click external-link button outside viewer wrapper");
  assert.equal(footerTutup.clicks, 0, "must never click footer TUTUP");
  assert.equal(footerSubmit.clicks, 0, "must never click footer SUBMIT");
});

test("Shared portal modal viewer outside cards waits for new blob URL instead of returning Card 1 URL", async () => {
  const body = new StubElement("body");
  const portal = new StubElement("div");
  const sharedIframe = new StubElement("iframe", {
    src: "blob:https://verifikasi-sscasn.bkn.go.id/shared-card1",
  });
  portal.appendChild(sharedIframe);
  body.appendChild(portal);

  const card2 = new StubElement("div");
  card2.appendChild(new StubElement("input", { type: "checkbox" }));
  const btn2 = new StubElement("button", {
    innerText: "Surat Lamaran sesuai format SSCASN",
    onClick() {
      setTimeout(() => {
        sharedIframe.setAttribute("src", "blob:https://verifikasi-sscasn.bkn.go.id/shared-card2");
      }, 35);
    },
  });
  card2.appendChild(btn2);
  body.appendChild(card2);

  const dispatch = createHarness(body, {
    "blob:https://verifikasi-sscasn.bkn.go.id/shared-card1": {
      type: "application/pdf",
      bytes: "%PDF-1.4 SHARED_CARD1",
    },
    "blob:https://verifikasi-sscasn.bkn.go.id/shared-card2": {
      type: "application/pdf",
      bytes: "%PDF-1.4 SHARED_CARD2",
    },
  });

  const r2 = await dispatch({
    type: "OPEN_AND_FETCH_DOC_BUTTON",
    buttonText: "Surat Lamaran sesuai format SSCASN",
    autoClose: false,
    excludeUrls: ["blob:https://verifikasi-sscasn.bkn.go.id/shared-card1"],
  });
  assert.equal(r2.ok, true);
  assert.equal(btn2.clicks, 1);
  assert.equal(Buffer.from(r2.base64, "base64").toString(), "%PDF-1.4 SHARED_CARD2");
});

test("When no single-card toggle container exists (strictScope=null), never grabs another open viewer", async () => {
  const body = new StubElement("body");
  const outer = new StubElement("section", { className: "card" });
  body.appendChild(outer);

  // Card 1 viewer already open inside shared outer section (no checkboxes/switches anywhere)
  outer.appendChild(new StubElement("iframe", { src: "blob:https://verifikasi-sscasn.bkn.go.id/stale-doc" }));

  const btn2 = new StubElement("button", {
    innerText: "Surat Lamaran sesuai format SSCASN",
    onClick() {
      outer.appendChild(new StubElement("iframe", { src: "blob:https://verifikasi-sscasn.bkn.go.id/fresh-doc" }));
    },
  });
  outer.appendChild(btn2);

  const dispatch = createHarness(body, {
    "blob:https://verifikasi-sscasn.bkn.go.id/stale-doc": {
      type: "application/pdf",
      bytes: "%PDF-1.4 STALE_DOC",
    },
    "blob:https://verifikasi-sscasn.bkn.go.id/fresh-doc": {
      type: "application/pdf",
      bytes: "%PDF-1.4 FRESH_DOC",
    },
  });

  const resp = await dispatch({
    type: "OPEN_AND_FETCH_DOC_BUTTON",
    buttonText: "Surat Lamaran sesuai format SSCASN",
    autoClose: false,
  });
  assert.equal(resp.ok, true);
  assert.equal(btn2.clicks, 1);
  assert.equal(Buffer.from(resp.base64, "base64").toString(), "%PDF-1.4 FRESH_DOC");
});

test("Already-open Card 2 viewer is reused directly without grabbing Card 1 viewer or toggling Card 2 closed", async () => {
  const body = new StubElement("body");
  const outer = new StubElement("section");
  body.appendChild(outer);

  const card1 = new StubElement("div");
  card1.appendChild(new StubElement("input", { type: "checkbox" }));
  card1.appendChild(new StubElement("iframe", { src: "blob:https://verifikasi-sscasn.bkn.go.id/card1-open" }));
  outer.appendChild(card1);

  const card2 = new StubElement("div");
  card2.appendChild(new StubElement("input", { type: "checkbox" }));
  const btn2 = new StubElement("button", { innerText: "Surat Lamaran sesuai format SSCASN" });
  card2.appendChild(btn2);
  card2.appendChild(new StubElement("iframe", { src: "blob:https://verifikasi-sscasn.bkn.go.id/card2-open" }));
  outer.appendChild(card2);

  const dispatch = createHarness(body, {
    "blob:https://verifikasi-sscasn.bkn.go.id/card1-open": {
      type: "application/pdf",
      bytes: "%PDF-1.4 CARD1",
    },
    "blob:https://verifikasi-sscasn.bkn.go.id/card2-open": {
      type: "application/pdf",
      bytes: "%PDF-1.4 CARD2",
    },
  });

  const resp = await dispatch({
    type: "OPEN_AND_FETCH_DOC_BUTTON",
    buttonText: "Surat Lamaran sesuai format SSCASN",
    autoClose: false,
    excludeUrls: ["blob:https://verifikasi-sscasn.bkn.go.id/card1-open"],
  });
  assert.equal(resp.ok, true);
  assert.equal(btn2.clicks, 0, "should reuse already-open viewer inside Card 2");
  assert.equal(Buffer.from(resp.base64, "base64").toString(), "%PDF-1.4 CARD2");
});

test("sidepanel.js passes excludeUrls from Daftar Nilai to Surat Lamaran fetch and keeps viewers open (autoClose: false)", () => {
  assert.match(sidepanelCode, /excludeUrls/);
  assert.match(sidepanelCode, /dnBlobResp\.sourceUrl/);
  assert.doesNotMatch(sidepanelCode, /autoClose\s*:\s*true/, "Mode Cepat SLTA must NOT auto-close document viewers so user can visually review them");
  assert.match(sidepanelCode, /autoClose\s*:\s*false/);
});

test("With autoClose: false, both Card 1 and Card 2 viewers stay open (close button untouched) while each fetches its own PDF", async () => {
  const body = new StubElement("body");
  const outer = new StubElement("section");
  body.appendChild(outer);

  const blobMap = {
    "blob:https://verifikasi-sscasn.bkn.go.id/card1-open-stay": {
      type: "application/pdf",
      bytes: "%PDF-1.4 DAFTAR_NILAI_STAY_OPEN",
    },
    "blob:https://verifikasi-sscasn.bkn.go.id/card2-open-stay": {
      type: "application/pdf",
      bytes: "%PDF-1.4 SURAT_LAMARAN_STAY_OPEN",
    },
  };

  let close1Clicks = 0;
  let close2Clicks = 0;

  const card1 = new StubElement("div");
  card1.appendChild(new StubElement("input", { type: "checkbox" }));
  const btn1 = new StubElement("button", {
    innerText: "Transkrip atau Daftar Nilai Asli",
    onClick() {
      const wrap = new StubElement("div");
      const closeBtn = new StubElement("button", {
        onClick() {
          close1Clicks += 1;
          card1.removeChild(wrap);
        },
      });
      closeBtn.appendChild(new StubElement("svg"));
      wrap.appendChild(closeBtn);
      wrap.appendChild(new StubElement("iframe", { src: "blob:https://verifikasi-sscasn.bkn.go.id/card1-open-stay" }));
      card1.appendChild(wrap);
    },
  });
  card1.appendChild(btn1);
  outer.appendChild(card1);

  const card2 = new StubElement("div");
  card2.appendChild(new StubElement("input", { type: "checkbox" }));
  const btn2 = new StubElement("button", {
    innerText: "Surat Lamaran sesuai format SSCASN",
    onClick() {
      const wrap = new StubElement("div");
      const closeBtn = new StubElement("button", {
        onClick() {
          close2Clicks += 1;
          card2.removeChild(wrap);
        },
      });
      closeBtn.appendChild(new StubElement("svg"));
      wrap.appendChild(closeBtn);
      wrap.appendChild(new StubElement("iframe", { src: "blob:https://verifikasi-sscasn.bkn.go.id/card2-open-stay" }));
      card2.appendChild(wrap);
    },
  });
  card2.appendChild(btn2);
  outer.appendChild(card2);

  const dispatch = createHarness(body, blobMap);

  const r1 = await dispatch({
    type: "OPEN_AND_FETCH_DOC_BUTTON",
    buttonText: "Transkrip atau Daftar Nilai Asli",
    autoClose: false,
    excludeUrls: [],
  });
  assert.equal(r1.ok, true);
  assert.equal(Buffer.from(r1.base64, "base64").toString(), "%PDF-1.4 DAFTAR_NILAI_STAY_OPEN");

  const r2 = await dispatch({
    type: "OPEN_AND_FETCH_DOC_BUTTON",
    buttonText: "Surat Lamaran sesuai format SSCASN",
    autoClose: false,
    excludeUrls: [r1.sourceUrl],
  });
  assert.equal(r2.ok, true);
  assert.equal(Buffer.from(r2.base64, "base64").toString(), "%PDF-1.4 SURAT_LAMARAN_STAY_OPEN");

  assert.equal(close1Clicks, 0, "Card 1 viewer must stay open");
  assert.equal(close2Clicks, 0, "Card 2 viewer must stay open");
  assert.ok(card1.querySelector("iframe[src]"), "Card 1 iframe must remain in DOM");
  assert.ok(card2.querySelector("iframe[src]"), "Card 2 iframe must remain in DOM");
});

test("Card 2 (Surat Lamaran) never steals Card 1's re-rendered/new blob: iframe while Card 2 is still loading", async () => {
  const body = new StubElement("body");
  const outer = new StubElement("section");
  body.appendChild(outer);

  const blobMap = {
    "blob:https://verifikasi-sscasn.bkn.go.id/card1-v1": {
      type: "application/pdf",
      bytes: "%PDF-1.4 DAFTAR_NILAI_SAME",
    },
    "blob:https://verifikasi-sscasn.bkn.go.id/card1-v2-rerendered": {
      type: "application/pdf",
      bytes: "%PDF-1.4 DAFTAR_NILAI_SAME",
    },
    "blob:https://verifikasi-sscasn.bkn.go.id/card2-real-sl": {
      type: "application/pdf",
      bytes: "%PDF-1.4 SURAT_LAMARAN_REAL",
    },
  };

  const card1 = new StubElement("div");
  card1.appendChild(new StubElement("input", { type: "checkbox" }));
  const card1Iframe = new StubElement("iframe", { src: "blob:https://verifikasi-sscasn.bkn.go.id/card1-v1" });
  card1.appendChild(new StubElement("button", { innerText: "Transkrip atau Daftar Nilai Asli" }));
  card1.appendChild(card1Iframe);
  outer.appendChild(card1);

  const card2 = new StubElement("div");
  card2.appendChild(new StubElement("input", { type: "checkbox" }));
  const btn2 = new StubElement("button", {
    innerText: "Surat Lamaran sesuai format SSCASN",
    onClick() {
      // Simulate React re-rendering Card 1 with a brand-new blob: URL & new iframe at t=15ms
      // BEFORE Card 2 finishes loading its own Surat Lamaran PDF at t=90ms!
      setTimeout(() => {
        card1Iframe.setAttribute("src", "blob:https://verifikasi-sscasn.bkn.go.id/card1-v2-rerendered");
        card1.appendChild(
          new StubElement("iframe", { src: "blob:https://verifikasi-sscasn.bkn.go.id/card1-v2-rerendered" })
        );
      }, 15);
      setTimeout(() => {
        card2.appendChild(
          new StubElement("iframe", { src: "blob:https://verifikasi-sscasn.bkn.go.id/card2-real-sl" })
        );
      }, 90);
    },
  });
  card2.appendChild(btn2);
  outer.appendChild(card2);

  const dispatch = createHarness(body, blobMap);

  const r2 = await dispatch({
    type: "OPEN_AND_FETCH_DOC_BUTTON",
    buttonText: "Surat Lamaran sesuai format SSCASN",
    autoClose: false,
    excludeUrls: ["blob:https://verifikasi-sscasn.bkn.go.id/card1-v1"],
  });
  assert.equal(r2.ok, true);
  assert.equal(
    Buffer.from(r2.base64, "base64").toString(),
    "%PDF-1.4 SURAT_LAMARAN_REAL",
    "must ignore Card 1's re-rendered blob: URL and wait for Card 2's real Surat Lamaran PDF"
  );
  assert.equal(r2.sourceUrl, "blob:https://verifikasi-sscasn.bkn.go.id/card2-real-sl");
});
