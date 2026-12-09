// Background service worker — opens Side Panel and proxies localhost lookup for content scripts.
// Strictly read-only helper: never submits forms or clicks SSCASN action buttons.

const LOCAL_SERVER = "http://127.0.0.1:8765";

chrome.sidePanel
  .setPanelBehavior({ openPanelOnActionClick: true })
  .catch((err) => console.error("SidePanel setup error:", err));

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg?.type === "LOOKUP_PELAMAR") {
    fetch(`${LOCAL_SERVER}/pelamar/lookup`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        niks: msg.niks || [],
        no_registers: msg.noRegisters || [],
      }),
    })
      .then((r) => r.json())
      .then((data) => sendResponse({ ok: true, ...data }))
      .catch((err) => sendResponse({ ok: false, error: String(err) }));
    return true;
  }

  if (msg?.type === "RENDER_PDF_PAGES") {
    const cleanB64 = String(msg.base64 || "").trim();
    if (!cleanB64) {
      sendResponse({ ok: false, error: "Data PDF kosong." });
      return false;
    }
    try {
      const bin = atob(cleanB64);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) {
        bytes[i] = bin.charCodeAt(i);
      }
      const ctype = String(msg.contentType || "application/pdf");
      const fname = String(msg.filename || "document.pdf");
      const form = new FormData();
      form.append("file", new Blob([bytes], { type: ctype }), fname);
      form.append("dpi", String(Number(msg.dpi) || 180));
      form.append("max_pages", String(Number(msg.maxPages) || 8));

      const timeoutMs = Math.max(2000, Math.min(30000, Number(msg.timeoutMs) || 12000));
      const controller = typeof AbortController === "function" ? new AbortController() : null;
      const timerId = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
      const fetchOpts = { method: "POST", body: form };
      if (controller) fetchOpts.signal = controller.signal;

      fetch(`${LOCAL_SERVER}/render-pdf-pages`, fetchOpts)
        .then(async (r) => {
          if (!r.ok) {
            sendResponse({ ok: false, error: `Server lokal HTTP ${r.status}` });
            return;
          }
          const data = await r.json();
          sendResponse(data && typeof data === "object" ? data : { ok: false, error: "Respons server tidak valid" });
        })
        .catch((err) => {
          const isAbort = err?.name === "AbortError" || /abort/i.test(String(err || ""));
          sendResponse({
            ok: false,
            error: isAbort ? "Timeout: server lokal sibuk (>12 dtk)" : String(err),
          });
        })
        .finally(() => {
          if (timerId !== null) clearTimeout(timerId);
        });
      return true;
    } catch (err) {
      sendResponse({ ok: false, error: String(err) });
      return false;
    }
  }
});
