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
});
