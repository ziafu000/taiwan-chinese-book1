(function (root, factory) {
  const exported = factory();
  if (typeof module !== "undefined" && module.exports) {
    module.exports = exported;
  }
  if (typeof root !== "undefined") {
    root.SafeStorage = exported.safeStorage;
    root.CloudSync = exported.defaultSync;
    root.createCloudSync = exported.createCloudSync;
    root.DEFAULT_SYNC_URL = exported.DEFAULT_SYNC_URL;
    root.SYNC_STATUS_LABELS = exported.SYNC_STATUS_LABELS;
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  // Public Apps Script Web App endpoint. Never hardcode SYNC_PIN here.
  const DEFAULT_SYNC_URL = "https://script.google.com/macros/s/AKfycbwqcHO2xBYi_tuMzwNXiauces4X1bCQGRfXFrNFML9ww6hCgBSg8QpPA042H2qQ-3JPug/exec";

  const SYNC_PIN_KEY = "taiwan_chinese_book1_sync_pin_v1";
  const SYNC_URL_KEY = "taiwan_chinese_book1_sync_url_v1";
  const SYNC_PENDING_KEY = "taiwan_chinese_book1_sync_pending_v1";
  const SYNC_META_KEY = "taiwan_chinese_book1_sync_meta_v1";

  const VALID_STATUSES = new Set(["green", "red", "white"]);

  const SYNC_STATUS_LABELS = {
    disconnected: "🔒 Chưa kết nối Sync",
    saving: "⏳ Đang lưu...",
    synced: "☁️ Đã đồng bộ",
    offline: "⚠️ Chờ mạng",
    unauthorized: "🔒 Sai mã PIN"
  };

  function createSafeStorage(backend) {
    const memoryFallback = new Map();

    function resolveBackend() {
      if (backend) return backend;
      try {
        if (typeof window !== "undefined" && window.localStorage) {
          return window.localStorage;
        }
      } catch (e) {
        // Ignore SecurityError in restricted contexts
      }
      return null;
    }

    return {
      getItem(key) {
        const store = resolveBackend();
        if (store) {
          try {
            const val = store.getItem(key);
            return val === undefined ? null : val;
          } catch (e) {
            // Fall through to memory fallback
          }
        }
        return memoryFallback.has(key) ? memoryFallback.get(key) : null;
      },
      setItem(key, value) {
        const strVal = String(value);
        memoryFallback.set(key, strVal);
        const store = resolveBackend();
        if (store) {
          try {
            store.setItem(key, strVal);
            return true;
          } catch (e) {
            return false;
          }
        }
        return true;
      },
      removeItem(key) {
        memoryFallback.delete(key);
        const store = resolveBackend();
        if (store) {
          try {
            store.removeItem(key);
            return true;
          } catch (e) {
            return false;
          }
        }
        return true;
      }
    };
  }

  function isPlainObject(val) {
    return Boolean(val && typeof val === "object" && !Array.isArray(val));
  }

  function normalizePrefs(raw) {
    if (!isPlainObject(raw)) return null;
    return {
      showPinyin: Boolean(raw.showPinyin),
      selectedLessons: Array.isArray(raw.selectedLessons) ? [...raw.selectedLessons] : []
    };
  }

  function createEmptyPending() {
    return {
      changes: {},
      prefs: null,
      replaceAll: null
    };
  }

  function normalizePending(raw) {
    const out = createEmptyPending();
    if (!isPlainObject(raw)) return out;

    if (isPlainObject(raw.changes)) {
      Object.keys(raw.changes).forEach(k => {
        const st = raw.changes[k];
        if (VALID_STATUSES.has(st)) {
          out.changes[String(k)] = st;
        }
      });
    }

    out.prefs = normalizePrefs(raw.prefs);

    if (isPlainObject(raw.replaceAll) && isPlainObject(raw.replaceAll.progress)) {
      const cleanProgress = {};
      Object.keys(raw.replaceAll.progress).forEach(k => {
        const st = raw.replaceAll.progress[k];
        if (VALID_STATUSES.has(st)) {
          cleanProgress[String(k)] = st;
        }
      });
      out.replaceAll = {
        progress: cleanProgress,
        prefs: normalizePrefs(raw.replaceAll.prefs)
      };
    }

    return out;
  }

  function createCloudSync(options) {
    const opts = options || {};
    const storage = opts.storage || createSafeStorage();
    const fetchImpl = opts.fetchImpl || (typeof fetch === "function" ? fetch.bind(globalThis) : null);
    const windowObj = opts.windowObj !== undefined ? opts.windowObj : (typeof window !== "undefined" ? window : null);
    const documentObj = opts.documentObj !== undefined ? opts.documentObj : (typeof document !== "undefined" ? document : null);
    const navigatorObj = opts.navigatorObj !== undefined ? opts.navigatorObj : (typeof navigator !== "undefined" ? navigator : null);
    const defaultUrl = opts.defaultUrl !== undefined ? opts.defaultUrl : DEFAULT_SYNC_URL;
    const debounceMs = typeof opts.debounceMs === "number" ? opts.debounceMs : 800;
    const visibilityThrottleMs = typeof opts.visibilityThrottleMs === "number" ? opts.visibilityThrottleMs : 15000;
    const retryBaseMs = typeof opts.retryBaseMs === "number" ? opts.retryBaseMs : 2000;
    const retryMaxMs = typeof opts.retryMaxMs === "number" ? opts.retryMaxMs : 30000;

    let status = "disconnected";
    let pending = loadPending();
    let meta = loadMeta();
    let debounceTimer = null;
    let retryTimer = null;
    let retryAttempt = 0;
    let inFlightFlush = null;
    let inFlightPull = null;
    let lastPullAt = 0;
    let configEpoch = 0;
    let mutationSeq = 0;
    let changeSeq = {};
    let prefsSeq = 0;
    let replaceAllSeq = 0;
    let listenersAttached = false;

    const statusListeners = new Set();
    const remoteListeners = new Set();

    function loadPending() {
      const raw = storage.getItem(SYNC_PENDING_KEY);
      if (!raw) return createEmptyPending();
      try {
        return normalizePending(JSON.parse(raw));
      } catch (e) {
        return createEmptyPending();
      }
    }

    function persistPending() {
      if (!hasPending()) {
        storage.removeItem(SYNC_PENDING_KEY);
      } else {
        storage.setItem(SYNC_PENDING_KEY, JSON.stringify(pending));
      }
    }

    function loadMeta() {
      const raw = storage.getItem(SYNC_META_KEY);
      if (!raw) return { revision: 0, updatedAt: null, lastSyncedAt: null };
      try {
        const parsed = JSON.parse(raw);
        return {
          revision: typeof parsed.revision === "number" ? parsed.revision : 0,
          updatedAt: parsed.updatedAt || null,
          lastSyncedAt: parsed.lastSyncedAt || null
        };
      } catch (e) {
        return { revision: 0, updatedAt: null, lastSyncedAt: null };
      }
    }

    function persistMeta(partial) {
      meta = { ...meta, ...partial };
      storage.setItem(SYNC_META_KEY, JSON.stringify(meta));
    }

    function resetMeta() {
      meta = { revision: 0, updatedAt: null, lastSyncedAt: null };
      lastPullAt = 0;
      storage.removeItem(SYNC_META_KEY);
    }

    function isOnline() {
      if (!navigatorObj || typeof navigatorObj.onLine !== "boolean") return true;
      return navigatorObj.onLine;
    }

    function getConfig() {
      const storedUrl = (storage.getItem(SYNC_URL_KEY) || "").trim();
      const storedPin = (storage.getItem(SYNC_PIN_KEY) || "").trim();
      const url = storedUrl || (defaultUrl || "").trim();
      return {
        url,
        pin: storedPin,
        isConfigured: Boolean(url && storedPin)
      };
    }

    function hasPending() {
      return Boolean(
        pending.replaceAll ||
        Object.keys(pending.changes).length > 0 ||
        pending.prefs !== null
      );
    }

    function setStatus(nextStatus, detail) {
      status = nextStatus;
      const payload = {
        status,
        label: SYNC_STATUS_LABELS[status] || status,
        detail: detail || null,
        pendingCount: getPendingCount(),
        meta: { ...meta }
      };
      statusListeners.forEach(fn => {
        try {
          fn(payload);
        } catch (e) {
          // Ignore listener exceptions
        }
      });
    }

    function getPendingCount() {
      if (pending.replaceAll) {
        return Object.keys(pending.replaceAll.progress).length;
      }
      return Object.keys(pending.changes).length + (pending.prefs ? 1 : 0);
    }

    function clearTimers() {
      if (debounceTimer) {
        clearTimeout(debounceTimer);
        debounceTimer = null;
      }
      if (retryTimer) {
        clearTimeout(retryTimer);
        retryTimer = null;
      }
    }

    function scheduleRetry() {
      if (retryTimer || !hasPending()) return;
      const cfg = getConfig();
      if (!cfg.isConfigured || !isOnline()) return;
      const delay = Math.min(retryMaxMs, retryBaseMs * Math.pow(2, retryAttempt));
      retryAttempt = Math.min(retryAttempt + 1, 6);
      retryTimer = setTimeout(() => {
        retryTimer = null;
        flush();
      }, delay);
    }

    function scheduleDebouncedFlush() {
      const cfg = getConfig();
      if (!cfg.isConfigured) {
        setStatus("disconnected");
        return;
      }
      if (!isOnline()) {
        setStatus("offline");
        return;
      }
      setStatus("saving");
      if (debounceTimer) clearTimeout(debounceTimer);
      debounceTimer = setTimeout(() => {
        debounceTimer = null;
        flush();
      }, debounceMs);
    }

    function bootstrapPinFromUrl() {
      if (!windowObj || !windowObj.location || !windowObj.location.search) return false;
      try {
        const params = new URLSearchParams(windowObj.location.search);
        const pinParam = params.get("pin");
        if (!pinParam || !pinParam.trim()) return false;

        storage.setItem(SYNC_PIN_KEY, pinParam.trim());
        params.delete("pin");

        const queryStr = params.toString();
        const pathname = windowObj.location.pathname || "/";
        const hash = windowObj.location.hash || "";
        const cleanUrl = pathname + (queryStr ? "?" + queryStr : "") + hash;

        if (windowObj.history && typeof windowObj.history.replaceState === "function") {
          windowObj.history.replaceState(null, "", cleanUrl);
        }
        return true;
      } catch (e) {
        return false;
      }
    }

    function queueChanges(changesMap) {
      if (!isPlainObject(changesMap)) return;
      let added = 0;
      Object.keys(changesMap).forEach(rawId => {
        const st = changesMap[rawId];
        if (!VALID_STATUSES.has(st)) return;
        const id = String(rawId);
        mutationSeq++;
        if (pending.replaceAll && !inFlightFlush) {
          pending.replaceAll.progress[id] = st;
          delete pending.changes[id];
          delete changeSeq[id];
          replaceAllSeq = mutationSeq;
        } else {
          pending.changes[id] = st;
          changeSeq[id] = mutationSeq;
        }
        added++;
      });
      if (added === 0) return;
      persistPending();
      scheduleDebouncedFlush();
    }

    function queueChange(id, newStatus) {
      queueChanges({ [String(id)]: newStatus });
    }

    function queuePrefs(prefs) {
      const cleanPrefs = normalizePrefs(prefs);
      if (!cleanPrefs) return;
      mutationSeq++;
      if (pending.replaceAll && !inFlightFlush) {
        pending.replaceAll.prefs = cleanPrefs;
        pending.prefs = null;
        prefsSeq = 0;
        replaceAllSeq = mutationSeq;
      } else {
        pending.prefs = cleanPrefs;
        prefsSeq = mutationSeq;
      }
      persistPending();
      scheduleDebouncedFlush();
    }

    function replaceAll(progressMap, prefs) {
      if (!isPlainObject(progressMap)) {
        return Promise.resolve({ ok: false, error: "INVALID_PROGRESS" });
      }
      const cleanProgress = {};
      Object.keys(progressMap).forEach(rawId => {
        const st = progressMap[rawId];
        if (VALID_STATUSES.has(st)) {
          cleanProgress[String(rawId)] = st;
        }
      });
      const cleanPrefs = normalizePrefs(prefs);

      mutationSeq++;
      replaceAllSeq = mutationSeq;
      pending.replaceAll = { progress: cleanProgress, prefs: cleanPrefs };
      pending.changes = {};
      pending.prefs = null;
      changeSeq = {};
      prefsSeq = 0;
      persistPending();

      if (debounceTimer) {
        clearTimeout(debounceTimer);
        debounceTimer = null;
      }
      return flush();
    }

    async function performPost(url, payload) {
      if (!fetchImpl) throw new Error("FETCH_UNAVAILABLE");
      // Strictly use text/plain;charset=utf-8 and no custom headers to avoid CORS preflight OPTIONS
      const res = await fetchImpl(url, {
        method: "POST",
        redirect: "follow",
        headers: {
          "Content-Type": "text/plain;charset=utf-8"
        },
        body: JSON.stringify(payload)
      });
      if (!res.ok) {
        throw new Error("HTTP_" + res.status);
      }
      const text = await res.text();
      let data;
      try {
        data = JSON.parse(text);
      } catch (e) {
        throw new Error("INVALID_JSON_RESPONSE");
      }
      return data;
    }

    async function flush() {
      if (debounceTimer) {
        clearTimeout(debounceTimer);
        debounceTimer = null;
      }
      if (retryTimer) {
        clearTimeout(retryTimer);
        retryTimer = null;
      }

      const cfg = getConfig();
      if (!cfg.isConfigured) {
        setStatus("disconnected");
        return { ok: false, error: "NOT_CONFIGURED" };
      }
      if (!hasPending()) {
        setStatus(isOnline() ? "synced" : "offline");
        return { ok: true, skipped: true };
      }
      if (!isOnline()) {
        setStatus("offline");
        return { ok: false, error: "OFFLINE" };
      }

      if (inFlightFlush) {
        return inFlightFlush;
      }

      inFlightFlush = (async () => {
        let lastData = null;
        while (hasPending()) {
          const liveCfg = getConfig();
          if (!liveCfg.isConfigured) {
            setStatus("disconnected");
            return { ok: false, error: "NOT_CONFIGURED" };
          }
          if (!isOnline()) {
            setStatus("offline");
            return { ok: false, error: "OFFLINE" };
          }

          setStatus("saving");
          const iterEpoch = configEpoch;

          const isReplaceAll = Boolean(pending.replaceAll);
          let payload;
          let snapReplaceSeq = 0;
          let snapChanges = null;
          let snapChangeSeq = null;
          let snapPrefsSeq = 0;

          if (isReplaceAll) {
            snapReplaceSeq = replaceAllSeq;
            payload = {
              action: "replaceAll",
              token: liveCfg.pin,
              progress: { ...pending.replaceAll.progress }
            };
            if (pending.replaceAll.prefs) {
              payload.prefs = normalizePrefs(pending.replaceAll.prefs);
            }
          } else {
            snapChanges = { ...pending.changes };
            snapChangeSeq = {};
            Object.keys(snapChanges).forEach(k => {
              snapChangeSeq[k] = changeSeq[k] || 0;
            });
            snapPrefsSeq = prefsSeq;
            payload = {
              action: "patch",
              token: liveCfg.pin,
              changes: snapChanges
            };
            if (pending.prefs) {
              payload.prefs = normalizePrefs(pending.prefs);
            }
          }

          try {
            const data = await performPost(liveCfg.url, payload);
            const postCfg = getConfig();
            if (!postCfg.isConfigured) {
              return { ok: false, error: "NOT_CONFIGURED" };
            }
            if (configEpoch !== iterEpoch && postCfg.url !== liveCfg.url) {
              continue;
            }
            if (!data || data.ok === false) {
              const errCode = (data && data.error) || "SYNC_ERROR";
              if (errCode === "UNAUTHORIZED") {
                if (configEpoch !== iterEpoch) {
                  continue;
                }
                setStatus("unauthorized", "Mã PIN không chính xác.");
                return { ok: false, error: "UNAUTHORIZED" };
              }
              throw new Error(errCode);
            }

            if (isReplaceAll) {
              if (replaceAllSeq === snapReplaceSeq) {
                pending.replaceAll = null;
              }
            } else {
              Object.keys(snapChanges).forEach(k => {
                if ((changeSeq[k] || 0) === snapChangeSeq[k] && pending.changes[k] === snapChanges[k]) {
                  delete pending.changes[k];
                  delete changeSeq[k];
                }
              });
              if (prefsSeq === snapPrefsSeq) {
                pending.prefs = null;
              }
            }

            persistPending();
            retryAttempt = 0;
            lastData = data;
            persistMeta({
              revision: (typeof data.revision === "number" && data.revision >= meta.revision) ? data.revision : meta.revision,
              updatedAt: data.updatedAt || meta.updatedAt,
              lastSyncedAt: new Date().toISOString()
            });
          } catch (err) {
            if (!getConfig().isConfigured) {
              return { ok: false, error: "NOT_CONFIGURED" };
            }
            if (configEpoch !== iterEpoch) {
              continue;
            }
            setStatus("offline", err && err.message ? err.message : "NETWORK_ERROR");
            scheduleRetry();
            return { ok: false, error: err && err.message ? err.message : "NETWORK_ERROR" };
          }
        }

        setStatus(isOnline() ? "synced" : "offline");
        return { ok: true, data: lastData };
      })();

      try {
        return await inFlightFlush;
      } finally {
        inFlightFlush = null;
      }
    }

    async function pull() {
      const cfg = getConfig();
      if (!cfg.isConfigured) {
        setStatus("disconnected");
        return { ok: false, error: "NOT_CONFIGURED" };
      }
      if (!isOnline()) {
        setStatus("offline");
        return { ok: false, error: "OFFLINE" };
      }

      // CRITICAL: Always flush pending local changes BEFORE pulling so offline progress is never overwritten.
      if (hasPending()) {
        const flushRes = await flush();
        if (!flushRes.ok || hasPending()) {
          return { ok: false, error: flushRes.error || "PENDING_FLUSH_FAILED" };
        }
      }

      if (inFlightPull) {
        return inFlightPull;
      }

      const pullPromise = (async () => {
        const liveCfg = getConfig();
        if (!liveCfg.isConfigured) {
          setStatus("disconnected");
          return { ok: false, error: "NOT_CONFIGURED" };
        }
        const pullStartEpoch = configEpoch;
        setStatus("saving");
        try {
          if (!fetchImpl) throw new Error("FETCH_UNAVAILABLE");
          const pullStartSeq = mutationSeq;
          const sep = liveCfg.url.includes("?") ? "&" : "?";
          const pullUrl = `${liveCfg.url}${sep}action=pull&token=${encodeURIComponent(liveCfg.pin)}`;
          const res = await fetchImpl(pullUrl, {
            method: "GET",
            redirect: "follow"
          });
          if (!res.ok) {
            throw new Error("HTTP_" + res.status);
          }
          const text = await res.text();
          let data;
          try {
            data = JSON.parse(text);
          } catch (e) {
            throw new Error("INVALID_JSON_RESPONSE");
          }

          if (configEpoch !== pullStartEpoch || !getConfig().isConfigured) {
            return { ok: false, error: getConfig().isConfigured ? "CONFIG_CHANGED" : "NOT_CONFIGURED" };
          }

          if (!data || data.ok === false) {
            const errCode = (data && data.error) || "PULL_ERROR";
            if (errCode === "UNAUTHORIZED") {
              setStatus("unauthorized", "Mã PIN không chính xác.");
              return { ok: false, error: "UNAUTHORIZED" };
            }
            throw new Error(errCode);
          }

          if (mutationSeq !== pullStartSeq || (typeof data.revision === "number" && data.revision < meta.revision)) {
            if (status !== "unauthorized") {
              if (!isOnline()) {
                setStatus("offline");
              } else if (hasPending()) {
                setStatus((inFlightFlush || debounceTimer) ? "saving" : "offline");
              } else {
                setStatus("synced");
              }
            }
            return {
              ok: true,
              stale: true,
              data: {
                revision: meta.revision,
                updatedAt: meta.updatedAt,
                progress: {},
                prefs: null,
                skippedBecausePending: true
              }
            };
          }

          const safeProgress = {};
          const rawProgress = isPlainObject(data.progress) ? data.progress : {};
          Object.keys(rawProgress).forEach(k => {
            if (VALID_STATUSES.has(rawProgress[k])) {
              safeProgress[String(k)] = rawProgress[k];
            }
          });

          const safePrefs = isPlainObject(data.prefs) ? data.prefs : null;

          lastPullAt = Date.now();
          persistMeta({
            revision: typeof data.revision === "number" ? data.revision : meta.revision,
            updatedAt: data.updatedAt || meta.updatedAt,
            lastSyncedAt: new Date().toISOString()
          });

          const remotePayload = {
            revision: typeof data.revision === "number" ? data.revision : 0,
            updatedAt: data.updatedAt || null,
            progress: safeProgress,
            prefs: safePrefs,
            skippedBecausePending: false
          };

          remoteListeners.forEach(fn => {
            try {
              fn(remotePayload);
            } catch (e) {
              // Ignore listener exceptions
            }
          });

          setStatus(isOnline() ? "synced" : "offline");
          return { ok: true, data: remotePayload };
        } catch (err) {
          if (configEpoch !== pullStartEpoch || !getConfig().isConfigured) {
            return { ok: false, error: getConfig().isConfigured ? "CONFIG_CHANGED" : "NOT_CONFIGURED" };
          }
          setStatus("offline", err && err.message ? err.message : "NETWORK_ERROR");
          return { ok: false, error: err && err.message ? err.message : "NETWORK_ERROR" };
        }
      })();

      inFlightPull = pullPromise;
      try {
        return await pullPromise;
      } finally {
        if (inFlightPull === pullPromise) {
          inFlightPull = null;
        }
      }
    }

    async function syncNow() {
      return pull();
    }

    function saveConfig(nextCfg) {
      const prevCfg = getConfig();
      const url = typeof nextCfg.url === "string" ? nextCfg.url.trim() : "";
      const pin = typeof nextCfg.pin === "string" ? nextCfg.pin.trim() : "";
      if (url) {
        storage.setItem(SYNC_URL_KEY, url);
      } else {
        storage.removeItem(SYNC_URL_KEY);
      }
      if (pin) {
        storage.setItem(SYNC_PIN_KEY, pin);
      } else {
        storage.removeItem(SYNC_PIN_KEY);
      }
      const cfg = getConfig();
      if (cfg.url !== prevCfg.url || cfg.pin !== prevCfg.pin) {
        configEpoch++;
        inFlightPull = null;
      }
      if (cfg.url !== prevCfg.url || !cfg.isConfigured) {
        resetMeta();
      }
      retryAttempt = 0;
      clearTimers();
      setStatus(cfg.isConfigured ? (isOnline() ? "saving" : "offline") : "disconnected");
      return cfg;
    }

    function disconnect() {
      configEpoch++;
      inFlightPull = null;
      clearTimers();
      storage.removeItem(SYNC_PIN_KEY);
      resetMeta();
      retryAttempt = 0;
      setStatus("disconnected");
    }

    function onStatusChange(fn) {
      if (typeof fn === "function") statusListeners.add(fn);
      return () => statusListeners.delete(fn);
    }

    function onRemoteData(fn) {
      if (typeof fn === "function") remoteListeners.add(fn);
      return () => remoteListeners.delete(fn);
    }

    function handleOnline() {
      retryAttempt = 0;
      if (retryTimer) {
        clearTimeout(retryTimer);
        retryTimer = null;
      }
      if (getConfig().isConfigured) {
        syncNow();
      }
    }

    function handleOffline() {
      if (getConfig().isConfigured) {
        setStatus("offline");
      }
    }

    function handleVisibilityChange() {
      if (!documentObj || documentObj.visibilityState !== "visible") return;
      if (!getConfig().isConfigured) return;
      if (hasPending()) {
        syncNow();
        return;
      }
      if (Date.now() - lastPullAt >= visibilityThrottleMs) {
        syncNow();
      }
    }

    function init() {
      const bootstrapped = bootstrapPinFromUrl();
      if (!listenersAttached && windowObj && typeof windowObj.addEventListener === "function") {
        windowObj.addEventListener("online", handleOnline);
        windowObj.addEventListener("offline", handleOffline);
        if (documentObj && typeof documentObj.addEventListener === "function") {
          documentObj.addEventListener("visibilitychange", handleVisibilityChange);
        }
        listenersAttached = true;
      }

      const cfg = getConfig();
      if (!cfg.isConfigured) {
        setStatus("disconnected");
        return { bootstrapped, configured: false };
      }

      if (!isOnline()) {
        setStatus("offline");
        return { bootstrapped, configured: true };
      }

      syncNow();
      return { bootstrapped, configured: true };
    }

    function destroy() {
      clearTimers();
      if (listenersAttached && windowObj && typeof windowObj.removeEventListener === "function") {
        windowObj.removeEventListener("online", handleOnline);
        windowObj.removeEventListener("offline", handleOffline);
        if (documentObj && typeof documentObj.removeEventListener === "function") {
          documentObj.removeEventListener("visibilitychange", handleVisibilityChange);
        }
        listenersAttached = false;
      }
    }

    return {
      init,
      destroy,
      bootstrapPinFromUrl,
      getConfig,
      saveConfig,
      disconnect,
      getStatus: () => status,
      getMeta: () => ({ ...meta }),
      getPending: () => ({
        changes: { ...pending.changes },
        prefs: normalizePrefs(pending.prefs),
        replaceAll: pending.replaceAll ? {
          progress: { ...pending.replaceAll.progress },
          prefs: normalizePrefs(pending.replaceAll.prefs)
        } : null
      }),
      hasPending,
      queueChange,
      queueChanges,
      queuePrefs,
      replaceAll,
      flush,
      pull,
      syncNow,
      onStatusChange,
      onRemoteData
    };
  }

  const safeStorage = createSafeStorage();
  const defaultSync = createCloudSync({ storage: safeStorage });

  return {
    DEFAULT_SYNC_URL,
    SYNC_STATUS_LABELS,
    SYNC_PIN_KEY,
    SYNC_URL_KEY,
    SYNC_PENDING_KEY,
    SYNC_META_KEY,
    createSafeStorage,
    createCloudSync,
    safeStorage,
    defaultSync
  };
});
