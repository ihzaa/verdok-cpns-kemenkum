import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const bgCode = fs.readFileSync(path.join(__dirname, "background.js"), "utf8");

function loadBackground({ fetchImpl }) {
  let listener = null;
  const sandbox = {
    console,
    atob,
    Uint8Array,
    Blob,
    FormData,
    AbortController,
    setTimeout,
    clearTimeout,
    fetch: fetchImpl,
    chrome: {
      sidePanel: {
        setPanelBehavior: () => Promise.resolve(),
      },
      runtime: {
        onMessage: {
          addListener(fn) {
            listener = fn;
          },
        },
      },
    },
  };
  vm.runInNewContext(bgCode, sandbox, { filename: "background.js" });
  assert.ok(listener, "background.js must register runtime.onMessage listener");

  function dispatch(msg) {
    return new Promise((resolve) => {
      let responded = false;
      let syncResp;
      let keepOpen;
      keepOpen = listener(msg, {}, (resp) => {
        responded = true;
        syncResp = resp;
        if (keepOpen !== undefined) {
          resolve({ keepOpen, resp });
        }
      });
      if (responded) {
        resolve({ keepOpen, resp: syncResp });
      } else if (!keepOpen) {
        resolve({ keepOpen, resp: undefined });
      }
    });
  }

  return { dispatch };
}

test("RENDER_PDF_PAGES proxies base64 PDF as multipart FormData to /render-pdf-pages", async () => {
  const calls = [];
  const { dispatch } = loadBackground({
    async fetchImpl(url, opts) {
      calls.push({ url, opts });
      return {
        ok: true,
        status: 200,
        async json() {
          return {
            ok: true,
            page_count: 1,
            rendered_count: 1,
            truncated: false,
            dpi: 220,
            pages: [{ page: 1, width: 800, height: 1100, mime: "image/jpeg", base64: "AAAA" }],
          };
        },
      };
    },
  });

  const pdfB64 = Buffer.from("%PDF-1.4 TEST").toString("base64");
  const { keepOpen, resp } = await dispatch({
    type: "RENDER_PDF_PAGES",
    base64: pdfB64,
    filename: "transkrip.pdf",
    contentType: "application/pdf",
    dpi: 220,
    maxPages: 8,
  });

  assert.equal(keepOpen, true, "must return true for async sendResponse");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "http://127.0.0.1:8765/render-pdf-pages");
  assert.equal(calls[0].opts.method, "POST");
  assert.ok(calls[0].opts.body instanceof FormData, "body must be FormData");
  assert.equal(calls[0].opts.body.get("dpi"), "220");
  assert.equal(calls[0].opts.body.get("max_pages"), "8");
  const uploaded = calls[0].opts.body.get("file");
  assert.ok(uploaded instanceof Blob, "file field must be Blob/File");
  assert.equal(await uploaded.text(), "%PDF-1.4 TEST");

  assert.equal(resp.ok, true);
  assert.equal(resp.pages.length, 1);
  assert.equal(resp.pages[0].base64, "AAAA");
});

test("RENDER_PDF_PAGES fails closed on empty base64 without calling fetch", async () => {
  let called = false;
  const { dispatch } = loadBackground({
    async fetchImpl() {
      called = true;
      throw new Error("should not fetch");
    },
  });

  const { resp } = await dispatch({ type: "RENDER_PDF_PAGES", base64: "" });
  assert.equal(called, false);
  assert.equal(resp?.ok, false);
  assert.ok(resp?.error);
});

test("RENDER_PDF_PAGES handles HTTP error and network failure cleanly", async () => {
  const { dispatch: dispatchHttpErr } = loadBackground({
    async fetchImpl() {
      return { ok: false, status: 503, async json() { return { detail: "busy" }; } };
    },
  });
  const r1 = await dispatchHttpErr({
    type: "RENDER_PDF_PAGES",
    base64: Buffer.from("%PDF-1.4").toString("base64"),
  });
  assert.equal(r1.resp?.ok, false);
  assert.match(String(r1.resp?.error || ""), /503/);

  const { dispatch: dispatchNetErr } = loadBackground({
    async fetchImpl() {
      throw new Error("Failed to fetch");
    },
  });
  const r2 = await dispatchNetErr({
    type: "RENDER_PDF_PAGES",
    base64: Buffer.from("%PDF-1.4").toString("base64"),
  });
  assert.equal(r2.resp?.ok, false);
  assert.match(String(r2.resp?.error || ""), /Failed to fetch/);
});

test("RENDER_PDF_PAGES aborts cleanly and reports timeout when local server hangs", async () => {
  const { dispatch } = loadBackground({
    async fetchImpl(_url, opts) {
      assert.ok(opts?.signal, "must pass AbortSignal to fetch");
      const abortErr = new Error("The operation was aborted");
      abortErr.name = "AbortError";
      throw abortErr;
    },
  });
  const r = await dispatch({
    type: "RENDER_PDF_PAGES",
    base64: Buffer.from("%PDF-1.4").toString("base64"),
    timeoutMs: 2500,
  });
  assert.equal(r.resp?.ok, false);
  assert.match(String(r.resp?.error || ""), /Timeout/i);
});
