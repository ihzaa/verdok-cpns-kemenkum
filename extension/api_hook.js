/**
 * Verdok CPNS Kemenkum 2026 Co-Pilot — Passive MAIN-world Page Observer
 *
 * Strictly read-only & passive (never initiates network requests or replays responses).
 * Responsibilities:
 * 1. Capture OIDC callback timestamp/error at document_start before keycloak-js strips URL params.
 * 2. Observe SSCASN filter & take-detail responses to forward:
 *    - HTTP auth/gateway status signals (401/403/502/network recovery) for SSO auto-relogin.
 *    - Verifier lock metadata so DOM applicant cards can display lock badges.
 */
(() => {
  if (window.__verdokApiHookInstalled) return;
  window.__verdokApiHookInstalled = true;

  // Capture OIDC callback fragment/query at document_start BEFORE keycloak-js strips
  // #state=...&session_state=...&code=... via history.replaceState during Angular boot.
  try {
    const _locHashAndSearch = `${window.location?.search || ""}${window.location?.hash || ""}`;
    if (/(?:^|[#&?])(?:code|session_state|access_token)=/i.test(_locHashAndSearch)) {
      window.sessionStorage?.setItem("__verdokOidcCallbackAt", String(Date.now()));
    }
    const _errMatch = _locHashAndSearch.match(/(?:^|[#&?])error=([^&#]+)/i);
    if (_errMatch && _errMatch[1]) {
      window.sessionStorage?.setItem("__verdokOidcError", decodeURIComponent(_errMatch[1]));
    }
  } catch {
    // ignore storage errors
  }

  const FILTER_URL_RE = /\/api\/verifikasi\/(?:verifikator|supervisor)\/filter(?:-v\d+)?(?:[/?#]|$)/i;
  const TAKE_DETAIL_URL_RE =
    /\/api\/verifikasi\/(?:supervisi-take-detail|take-detail-supervisi|take-detail)\/([^/?#]+)(?:[/?#]|$)/i;

  const origOpen = XMLHttpRequest.prototype.open;
  const origSend = XMLHttpRequest.prototype.send;
  const origFetch = typeof window.fetch === "function" ? window.fetch.bind(window) : null;

  let itemById = Object.create(null); // id -> { id, nik, noRegister, nama }
  let sawRecentAuthIssue = false;

  function parseJsonSafe(raw) {
    if (!raw || typeof raw !== "string") return null;
    try {
      return JSON.parse(raw);
    } catch {
      return null;
    }
  }

  function extractLockerName(msg) {
    const raw = String(msg || "").replace(/\s+/g, " ").trim();
    if (!raw) return "";
    const m =
      raw.match(/sedang\s+(?:di)?supervisi\s+oleh\s+supervisor\s+lain\s*[,:\-]\s*([^\n\r.;]+)/i) ||
      raw.match(/supervisor\s+lain\s*[,:\-]\s*([^\n\r.;]+)/i) ||
      raw.match(/sedang\s+diverifikasi\s+oleh\s+verifikator\s+lain\s*[,:\-]\s*([^\n\r.;]+)/i) ||
      raw.match(/verifikator\s+lain\s*[,:\-]\s*([^\n\r.;]+)/i) ||
      raw.match(/dikunci\s+oleh\s*[:\-]?\s*([^\n\r.;]+)/i);
    return m ? String(m[1] || "").trim().slice(0, 80) : "";
  }

  function extractListArray(parsed) {
    if (Array.isArray(parsed)) return parsed;
    if (!parsed || typeof parsed !== "object") return null;
    if (Array.isArray(parsed.data)) return parsed.data;
    if (Array.isArray(parsed.content)) return parsed.content;
    if (Array.isArray(parsed.rows)) return parsed.rows;
    if (Array.isArray(parsed.items)) return parsed.items;
    if (Array.isArray(parsed.list)) return parsed.list;
    if (parsed.data && typeof parsed.data === "object") {
      if (Array.isArray(parsed.data.content)) return parsed.data.content;
      if (Array.isArray(parsed.data.rows)) return parsed.data.rows;
      if (Array.isArray(parsed.data.items)) return parsed.data.items;
      if (Array.isArray(parsed.data.list)) return parsed.data.list;
    }
    return null;
  }

  function getItemId(item) {
    if (!item || typeof item !== "object") return "";
    return String(item.id || item.pendaftaranId || item.verifikasiId || "").trim();
  }

  function getItemNik(item) {
    if (!item || typeof item !== "object") return "";
    return String(item.pendaftarId?.nik || item.pendaftar?.nik || item.nik || "").trim();
  }

  function getItemNoRegister(item) {
    if (!item || typeof item !== "object") return "";
    return String(item.noRegister || item.no_register || item.nomorRegistrasi || item.pendaftarId?.noRegister || "").trim();
  }

  function getItemNama(item) {
    if (!item || typeof item !== "object") return "";
    return String(item.pendaftarId?.nama || item.pendaftar?.nama || item.nama || "").trim();
  }

  function getItemLockedBy(item) {
    if (!item || typeof item !== "object") return "";
    const candidates = [
      item.supervisorNama,
      item.namaSupervisor,
      item.sedangDisupervisiOleh,
      item.supervisor?.nama,
      item.supervisorId?.nama,
      typeof item.supervisor === "string" ? item.supervisor : "",
      item.verifikatorNama,
      item.namaVerifikator,
      item.lockedBy,
      item.lockedByName,
      item.userVerif,
      item.sedangDiverifikasiOleh,
      item.verifikator?.nama,
      item.verifikatorId?.nama,
      typeof item.verifikator === "string" ? item.verifikator : "",
    ];
    for (const c of candidates) {
      const s = String(c || "").trim();
      if (s && s.length >= 2 && !/^(?:null|undefined|false|0|-)$/i.test(s)) return s.slice(0, 80);
    }
    return "";
  }

  function emitToContent(type, detail = {}) {
    try {
      window.postMessage({ source: "verdok-api-hook", type, ...detail }, "*");
    } catch {
      // ignore postMessage errors
    }
  }

  function reportApiAuthStatus(status, url, message = "") {
    const st = Number(status) || 0;
    const msg = String(message || "").trim();
    if (st === 200) {
      if (sawRecentAuthIssue) {
        sawRecentAuthIssue = false;
        emitToContent("VERDOK_API_AUTH_OK", { url: String(url || "") });
      }
      return;
    }
    if (st === 401 || st === 403 || st === 502 || (st === 0 && /failed\s+to\s+fetch|network/i.test(msg))) {
      sawRecentAuthIssue = true;
      emitToContent("VERDOK_API_AUTH_ISSUE", {
        status: st,
        url: String(url || ""),
        message: msg,
      });
    }
  }

  function rememberFilterItems(list) {
    if (!Array.isArray(list) || !list.length) return;
    if (Object.keys(itemById).length > 800) {
      itemById = Object.create(null);
    }
    const lockedUpdates = [];
    for (const item of list) {
      const id = getItemId(item);
      const nik = getItemNik(item);
      const noRegister = getItemNoRegister(item);
      const nama = getItemNama(item);
      if (id) {
        itemById[id] = { id, nik, noRegister, nama };
      }
      const lockedBy = getItemLockedBy(item);
      if (lockedBy && (nik || noRegister || id)) {
        lockedUpdates.push({ id, nik, noRegister, nama, lockedBy, message: `Sedang diverifikasi oleh ${lockedBy}` });
      }
    }
    if (lockedUpdates.length > 0) {
      emitToContent("VERDOK_API_CARDS_LOCKED", { items: lockedUpdates });
    }
  }

  XMLHttpRequest.prototype.open = function (method, url) {
    this.__verdokUrl = String(url || "");
    return origOpen.apply(this, arguments);
  };

  XMLHttpRequest.prototype.send = function () {
    const url = this.__verdokUrl || "";
    const tdMatch = url.match(TAKE_DETAIL_URL_RE);
    if (tdMatch) {
      const tdId = String(tdMatch[1] || "").trim();
      let tdAborted = false;
      this.addEventListener("abort", () => {
        tdAborted = true;
      });
      this.addEventListener("loadend", () => {
        if (this.status === 200) {
          reportApiAuthStatus(200, url);
          return;
        }
        if (this.status === 0 && tdAborted) return;
        if (!tdId) return;
        try {
          const raw =
            this.responseType === "json"
              ? JSON.stringify(this.response || {})
              : String(this.responseText || "");
          const parsed = parseJsonSafe(raw);
          const msg = String(parsed?.message || parsed?.error || raw).trim();
          reportApiAuthStatus(this.status, url, msg || (this.status === 0 ? "network error" : ""));
          const lockedBy = extractLockerName(msg);
          if (lockedBy) {
            const known = itemById[tdId] || {};
            emitToContent("VERDOK_API_CARD_LOCKED", {
              id: tdId,
              nik: known.nik || "",
              noRegister: known.noRegister || "",
              nama: known.nama || "",
              lockedBy,
              message: msg,
            });
          }
        } catch {
          // ignore
        }
      });
    } else if (FILTER_URL_RE.test(url)) {
      let filterAborted = false;
      this.addEventListener("abort", () => {
        filterAborted = true;
      });
      this.addEventListener("loadend", () => {
        if (this.status !== 200) {
          if (this.status === 0 && filterAborted) return;
          let errMsg = "";
          try {
            const rawErr =
              this.responseType === "json"
                ? JSON.stringify(this.response || {})
                : String(this.responseText || "");
            const parsedErr = parseJsonSafe(rawErr);
            errMsg = String(parsedErr?.message || parsedErr?.error || rawErr).slice(0, 180);
          } catch {
            // ignore
          }
          reportApiAuthStatus(this.status, url, errMsg || (this.status === 0 ? "network error" : ""));
          return;
        }
        reportApiAuthStatus(200, url);
        try {
          const raw =
            this.responseType === "json"
              ? this.response
              : JSON.parse(this.responseText || "null");
          const list = extractListArray(raw);
          if (list) rememberFilterItems(list);
        } catch {
          // ignore malformed response
        }
      });
    }

    return origSend.apply(this, arguments);
  };

  // Also observe window.fetch in case Angular uses FetchBackend (withFetch)
  if (origFetch && typeof window.fetch === "function") {
    window.fetch = function (input, init) {
      const url = typeof input === "string" ? input : String(input?.url || "");
      const tdMatch = url.match(TAKE_DETAIL_URL_RE);
      const isFilter = FILTER_URL_RE.test(url);
      const promise = origFetch(input, init);
      if (isFilter || tdMatch) {
        promise
          .then((resp) => {
            if (!resp || typeof resp.clone !== "function") return;
            const cloned = resp.clone();
            if (resp.ok) {
              reportApiAuthStatus(200, url);
            }
            if (isFilter && resp.ok) {
              cloned.text().then((txt) => {
                const parsed = parseJsonSafe(txt);
                const list = extractListArray(parsed);
                if (list) rememberFilterItems(list);
              }).catch(() => {});
            } else if (isFilter && !resp.ok) {
              cloned.text().then((txt) => {
                const parsed = parseJsonSafe(txt);
                const msg = String(parsed?.message || parsed?.error || txt).trim().slice(0, 180);
                reportApiAuthStatus(resp.status, url, msg);
              }).catch(() => {
                reportApiAuthStatus(resp.status, url, `HTTP ${resp.status}`);
              });
            } else if (tdMatch && !resp.ok) {
              const tdId = String(tdMatch[1] || "").trim();
              cloned.text().then((txt) => {
                const parsed = parseJsonSafe(txt);
                const msg = String(parsed?.message || parsed?.error || txt).trim();
                reportApiAuthStatus(resp.status, url, msg);
                const lockedBy = extractLockerName(msg);
                if (lockedBy && tdId) {
                  const known = itemById[tdId] || {};
                  emitToContent("VERDOK_API_CARD_LOCKED", {
                    id: tdId,
                    nik: known.nik || "",
                    noRegister: known.noRegister || "",
                    nama: known.nama || "",
                    lockedBy,
                    message: msg,
                  });
                }
              }).catch(() => {});
            }
          })
          .catch((err) => {
            const errMsg = String(err?.message || err || "Failed to fetch");
            if (err?.name === "AbortError" || /\babort(?:ed)?\b|\bcancel(?:ed|led)?\b/i.test(errMsg)) {
              return;
            }
            reportApiAuthStatus(0, url, errMsg);
          });
      }
      return promise;
    };
  }
})();
