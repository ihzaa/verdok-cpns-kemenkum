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
      if (["innerText", "textContent", "className", "onClick", "hidden", "disabled"].includes(k)) continue;
      this.attrs[k] = String(v);
    }
    this.children = [];
    this.parentElement = null;
    this.innerText = attrs.innerText || "";
    this.textContent = attrs.textContent || attrs.innerText || "";
    this.offsetParent = attrs.hidden ? null : {};
    this.disabled = Boolean(attrs.disabled);
    this.dataset = {};
    this.classList = {
      _set: new Set((attrs.className || "").split(/\s+/).filter(Boolean)),
      contains(c) { return this._set.has(c); },
      add(c) { this._set.add(c); },
      remove(c) { this._set.delete(c); },
    };
    this.onClick = attrs.onClick || null;
    this.clicks = 0;
    this.srcHistory = [];
    if (this.attrs.src) this.srcHistory.push(this.attrs.src);
  }

  get id() { return this.attrs.id || ""; }
  set id(v) { this.attrs.id = String(v); }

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
    const s = String(val);
    this.attrs[name] = s;
    if (name === "src" || name === "data") {
      this.srcHistory.push(s);
    }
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
  if (/^[a-z0-9-]+$/i.test(s)) return el.tagName === s.toUpperCase();
  if (s === 'input[type="checkbox"]') return el.tagName === "INPUT" && el.getAttribute("type") === "checkbox";
  if (s === '[role="switch"]') return el.getAttribute("role") === "switch";
  if (s === '[role="button"]') return el.getAttribute("role") === "button";
  if (s === "iframe[src]") return el.tagName === "IFRAME" && el.getAttribute("src") !== null;
  if (s === "embed[src]") return el.tagName === "EMBED" && el.getAttribute("src") !== null;
  if (s === "object[data]") return el.tagName === "OBJECT" && el.getAttribute("data") !== null;
  if (s.startsWith(".")) return el.classList.contains(s.slice(1));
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
    observe() {
      this.active = true;
    }
    disconnect() {
      this.active = false;
    }
  }

  const sandbox = {
    window: {
      location: {
        href: url || "https://verifikasi-sscasn.bkn.go.id/portal/verification/verifikator/123/detail",
      },
      HTMLTextAreaElement: { prototype: {} },
    },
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
    MutationObserver: StubMutationObserver,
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

  return { dispatch, emitMutation, head };
}

test("OPEN_AND_FETCH_DOC_BUTTON auto-frames Transkrip (full page Fit + height) and Surat Lamaran (last page bottom-right) without cross-card interference", async () => {
  const body = new StubElement("body");
  const outer = new StubElement("section");
  body.appendChild(outer);

  const blobMap = {
    "blob:https://verifikasi-sscasn.bkn.go.id/transkrip-1": {
      type: "application/pdf",
      bytes: "%PDF-1.4 TRANSKRIP_1",
    },
    "blob:https://verifikasi-sscasn.bkn.go.id/lamaran-2": {
      type: "application/pdf",
      bytes: "%PDF-1.4 LAMARAN_2",
    },
  };

  // Card 1: Transkrip
  const card1 = new StubElement("div");
  card1.appendChild(new StubElement("input", { type: "checkbox" }));
  let wrap1 = null;
  let iframe1 = null;
  const btn1 = new StubElement("button", {
    innerText: "Transkrip atau Daftar Nilai Asli",
    onClick() {
      wrap1 = new StubElement("div");
      const closeBtn = new StubElement("button");
      closeBtn.appendChild(new StubElement("svg"));
      iframe1 = new StubElement("iframe", {
        src: "blob:https://verifikasi-sscasn.bkn.go.id/transkrip-1",
      });
      wrap1.appendChild(closeBtn);
      wrap1.appendChild(iframe1);
      card1.appendChild(wrap1);
    },
  });
  card1.appendChild(btn1);
  outer.appendChild(card1);

  // Card 2: Surat Lamaran (simulated slow mount after 45ms — spans across Card 1's 30ms about:blank reload!)
  const card2 = new StubElement("div");
  card2.appendChild(new StubElement("input", { type: "checkbox" }));
  let wrap2 = null;
  let iframe2 = null;
  const btn2 = new StubElement("button", {
    innerText: "Surat Lamaran sesuai format SSCASN",
    onClick() {
      setTimeout(() => {
        wrap2 = new StubElement("div");
        iframe2 = new StubElement("iframe", {
          src: "blob:https://verifikasi-sscasn.bkn.go.id/lamaran-2",
        });
        wrap2.appendChild(iframe2);
        card2.appendChild(wrap2);
      }, 45);
    },
  });
  card2.appendChild(btn2);
  outer.appendChild(card2);

  const { dispatch, head } = createHarness(body, { blobMap });

  // 1. Fetch Transkrip (autoClose: false)
  const r1 = await dispatch({
    type: "OPEN_AND_FETCH_DOC_BUTTON",
    buttonText: "Transkrip atau Daftar Nilai Asli",
    autoClose: false,
    excludeUrls: [],
  });
  assert.equal(r1.ok, true);
  assert.equal(r1.sourceUrl, "blob:https://verifikasi-sscasn.bkn.go.id/transkrip-1");
  assert.equal(Buffer.from(r1.base64, "base64").toString(), "%PDF-1.4 TRANSKRIP_1");

  // Immediately fetch Surat Lamaran while Card 1 is mid-reload (about:blank -> 30ms -> #view=Fit)
  const r2 = await dispatch({
    type: "OPEN_AND_FETCH_DOC_BUTTON",
    buttonText: "Surat Lamaran sesuai format SSCASN",
    autoClose: false,
    excludeUrls: [r1.sourceUrl],
  });
  assert.equal(r2.ok, true);
  assert.equal(r2.sourceUrl, "blob:https://verifikasi-sscasn.bkn.go.id/lamaran-2");
  assert.equal(Buffer.from(r2.base64, "base64").toString(), "%PDF-1.4 LAMARAN_2");

  // Wait for 30ms reload timers to complete
  await sleep(60);

  // Transkrip checks: full-page Fit + expanded min-height on viewer & tight wrapper (NOT on card1!)
  assert.equal(
    iframe1.getAttribute("src"),
    "blob:https://verifikasi-sscasn.bkn.go.id/transkrip-1#navpanes=0&page=1&view=Fit"
  );
  assert.deepEqual(iframe1.srcHistory, [
    "blob:https://verifikasi-sscasn.bkn.go.id/transkrip-1",
    "about:blank",
    "blob:https://verifikasi-sscasn.bkn.go.id/transkrip-1#navpanes=0&page=1&view=Fit",
  ]);
  assert.equal(iframe1.classList.contains("verdok-pdf-transkrip-viewer"), true);
  assert.equal(wrap1.classList.contains("verdok-pdf-transkrip-wrap"), true);
  assert.equal(card1.classList.contains("verdok-pdf-transkrip-wrap"), false, "must NOT style outer card");
  assert.ok(head.children.some((el) => el.id === "verdok-copilot-styles"), "must inject PDF styles");

  // Surat Lamaran checks: last-page bottom-right FitH,9999 without Transkrip height class
  assert.equal(
    iframe2.getAttribute("src"),
    "blob:https://verifikasi-sscasn.bkn.go.id/lamaran-2#navpanes=0&page=999&view=FitH,9999"
  );
  assert.deepEqual(iframe2.srcHistory, [
    "blob:https://verifikasi-sscasn.bkn.go.id/lamaran-2",
    "about:blank",
    "blob:https://verifikasi-sscasn.bkn.go.id/lamaran-2#navpanes=0&page=999&view=FitH,9999",
  ]);
  assert.equal(iframe2.classList.contains("verdok-pdf-transkrip-viewer"), false);
  assert.equal(wrap2.classList.contains("verdok-pdf-transkrip-wrap"), false);
});

test("Manual document open via MutationObserver auto-frames Transkrip & Surat Lamaran once per URL and re-applies on new PDF URL", async () => {
  const body = new StubElement("body");

  const card1 = new StubElement("div");
  card1.appendChild(new StubElement("input", { type: "checkbox" }));
  card1.appendChild(new StubElement("button", { innerText: "Transkrip atau Daftar Nilai Asli" }));
  body.appendChild(card1);

  const card2 = new StubElement("div");
  card2.appendChild(new StubElement("input", { type: "checkbox" }));
  card2.appendChild(new StubElement("button", { innerText: "Surat Lamaran sesuai format SSCASN" }));
  body.appendChild(card2);

  const { dispatch, emitMutation } = createHarness(body, {
    blobMap: {
      "blob:https://verifikasi-sscasn.bkn.go.id/manual-tr": {
        type: "application/pdf",
        bytes: "%PDF-1.4 MANUAL_TR",
      },
    },
  });

  // Simulate user manually clicking both buttons on SSCASN
  const wrap1 = new StubElement("div");
  const iframe1 = new StubElement("iframe", {
    src: "blob:https://verifikasi-sscasn.bkn.go.id/manual-tr",
  });
  wrap1.appendChild(iframe1);
  card1.appendChild(wrap1);
  emitMutation({ type: "childList", addedNodes: [wrap1] });

  const wrap2 = new StubElement("div");
  const iframe2 = new StubElement("iframe", {
    src: "blob:https://verifikasi-sscasn.bkn.go.id/manual-sl",
  });
  wrap2.appendChild(iframe2);
  card2.appendChild(wrap2);
  emitMutation({ type: "childList", addedNodes: [wrap2] });

  // Wait for 120ms debounce + 30ms reload timer
  await sleep(190);

  assert.equal(
    iframe1.getAttribute("src"),
    "blob:https://verifikasi-sscasn.bkn.go.id/manual-tr#navpanes=0&page=1&view=Fit"
  );
  assert.equal(
    iframe2.getAttribute("src"),
    "blob:https://verifikasi-sscasn.bkn.go.id/manual-sl#navpanes=0&page=999&view=FitH,9999"
  );
  const trHistoryCount = iframe1.srcHistory.length;

  // Triggering another mutation for the same URL must be idempotent (never resets user's manual zoom/scroll)
  emitMutation({ type: "attributes", target: iframe1 });
  await sleep(160);
  assert.equal(iframe1.srcHistory.length, trHistoryCount, "must NOT reload same URL again");

  // Re-using already-framed viewer in OPEN_AND_FETCH_DOC_BUTTON must still fetch clean baseUrl & return clean sourceUrl
  const r = await dispatch({
    type: "OPEN_AND_FETCH_DOC_BUTTON",
    buttonText: "Transkrip atau Daftar Nilai Asli",
    autoClose: false,
  });
  assert.equal(r.ok, true);
  assert.equal(r.sourceUrl, "blob:https://verifikasi-sscasn.bkn.go.id/manual-tr");
  assert.equal(Buffer.from(r.base64, "base64").toString(), "%PDF-1.4 MANUAL_TR");

  // If SSCASN swaps iframe2 src to a brand-new blob URL, preset MUST re-apply for the new PDF
  iframe2.setAttribute("src", "blob:https://verifikasi-sscasn.bkn.go.id/manual-sl-v2");
  emitMutation({ type: "attributes", target: iframe2 });
  await sleep(190);
  assert.equal(
    iframe2.getAttribute("src"),
    "blob:https://verifikasi-sscasn.bkn.go.id/manual-sl-v2#navpanes=0&page=999&view=FitH,9999"
  );
});

test("autoClose: true does NOT reload viewer before closing, and non-detail pages ignore passive viewer mutations", async () => {
  const body = new StubElement("body");
  const card = new StubElement("div");
  card.appendChild(new StubElement("input", { type: "checkbox" }));
  let iframe = null;
  let closed = false;
  const btn = new StubElement("button", {
    innerText: "Transkrip atau Daftar Nilai Asli",
    onClick() {
      const wrap = new StubElement("div");
      const closeBtn = new StubElement("button", {
        onClick() {
          closed = true;
          card.removeChild(wrap);
        },
      });
      closeBtn.appendChild(new StubElement("svg"));
      iframe = new StubElement("iframe", {
        src: "blob:https://verifikasi-sscasn.bkn.go.id/autoclose-doc",
      });
      wrap.appendChild(closeBtn);
      wrap.appendChild(iframe);
      card.appendChild(wrap);
    },
  });
  card.appendChild(btn);
  body.appendChild(card);

  const { dispatch } = createHarness(body, {
    blobMap: {
      "blob:https://verifikasi-sscasn.bkn.go.id/autoclose-doc": {
        type: "application/pdf",
        bytes: "%PDF-1.4 AUTOCLOSE",
      },
    },
  });

  const r = await dispatch({
    type: "OPEN_AND_FETCH_DOC_BUTTON",
    buttonText: "Transkrip atau Daftar Nilai Asli",
    autoClose: true,
  });
  assert.equal(r.ok, true);
  assert.equal(closed, true);
  assert.deepEqual(iframe.srcHistory, ["blob:https://verifikasi-sscasn.bkn.go.id/autoclose-doc"]);

  // Non-detail URL (list page) must NOT rewrite iframes
  const listBody = new StubElement("body");
  const listCard = new StubElement("div");
  listCard.appendChild(new StubElement("input", { type: "checkbox" }));
  listCard.appendChild(new StubElement("button", { innerText: "Transkrip atau Daftar Nilai Asli" }));
  const listIframe = new StubElement("iframe", {
    src: "blob:https://verifikasi-sscasn.bkn.go.id/list-iframe",
  });
  listCard.appendChild(listIframe);
  listBody.appendChild(listCard);

  const { emitMutation } = createHarness(listBody, {
    url: "https://verifikasi-sscasn.bkn.go.id/portal/verification/verifikator/123",
  });
  emitMutation({ type: "childList", addedNodes: [listIframe] });
  await sleep(180);
  assert.equal(listIframe.getAttribute("src"), "blob:https://verifikasi-sscasn.bkn.go.id/list-iframe");
});

test("Full-card PDF viewer expansion widens viewer, tight wrappers, and doc row for all doc types (incl. Ijazah) and cleans up on close", async () => {
  const body = new StubElement("body");

  // Realistic SSCASN card structure: card > [header(Valid switch), bodyOuter > bodyRow([btnGroup, viewerOuter > viewerInner > iframe])]
  const card = new StubElement("div");
  const header = new StubElement("div");
  header.appendChild(new StubElement("input", { type: "checkbox" }));
  card.appendChild(header);

  const bodyOuter = new StubElement("div");
  const bodyRow = new StubElement("div");
  const btnGroup = new StubElement("div");
  btnGroup.appendChild(new StubElement("button", { innerText: "Ijazah Asli sesuai Kualifikasi Pendidikan" }));
  const extBtn = new StubElement("button");
  extBtn.appendChild(new StubElement("svg"));
  btnGroup.appendChild(extBtn);
  bodyRow.appendChild(btnGroup);

  const viewerOuter = new StubElement("div");
  const viewerInner = new StubElement("div");
  const closeBtn = new StubElement("button");
  closeBtn.appendChild(new StubElement("svg"));
  const iframe = new StubElement("iframe", {
    src: "blob:https://verifikasi-sscasn.bkn.go.id/ijazah-full-card",
  });
  viewerInner.appendChild(closeBtn);
  viewerInner.appendChild(iframe);
  viewerOuter.appendChild(viewerInner);
  bodyRow.appendChild(viewerOuter);

  bodyOuter.appendChild(bodyRow);
  card.appendChild(bodyOuter);
  body.appendChild(card);

  const { emitMutation, head } = createHarness(body);
  emitMutation({ type: "childList", addedNodes: [viewerOuter] });
  await sleep(170);

  assert.equal(iframe.classList.contains("verdok-pdf-full-viewer"), true);
  assert.equal(viewerInner.classList.contains("verdok-pdf-full-wrap"), true);
  assert.equal(viewerOuter.classList.contains("verdok-pdf-full-wrap"), true);
  assert.equal(bodyRow.classList.contains("verdok-pdf-full-row"), true);
  assert.equal(bodyOuter.classList.contains("verdok-pdf-full-ancestor"), true);
  assert.equal(card.classList.contains("verdok-pdf-full-row"), false, "must NOT mutate outer card with switch");
  assert.equal(card.classList.contains("verdok-pdf-full-wrap"), false, "must NOT mutate outer card with switch");
  assert.equal(card.classList.contains("verdok-pdf-full-ancestor"), false, "must NOT mutate outer card with switch");

  const styleEl = head.children.find((el) => el.id === "verdok-copilot-styles");
  assert.ok(styleEl && styleEl.textContent.includes(".verdok-pdf-full-viewer"), "must inject full-card CSS");

  // Simulate user closing PDF viewer via [X]
  bodyRow.removeChild(viewerOuter);
  emitMutation({ type: "childList", removedNodes: [viewerOuter] });
  await sleep(170);

  assert.equal(bodyRow.classList.contains("verdok-pdf-full-row"), false, "must clean up row class when viewer closes");
  assert.equal(bodyOuter.classList.contains("verdok-pdf-full-ancestor"), false, "must clean up ancestor class when viewer closes");
});
