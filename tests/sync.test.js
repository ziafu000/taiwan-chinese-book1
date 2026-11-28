"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const { createSafeStorage, createCloudSync } = require("../js/sync.js");

function createMemoryStorage() {
  const map = new Map();
  return createSafeStorage({
    getItem(k) { return map.has(k) ? map.get(k) : null; },
    setItem(k, v) { map.set(k, String(v)); },
    removeItem(k) { map.delete(k); }
  });
}

function createFakeWindow(search = "") {
  const listeners = new Map();
  const historyCalls = [];
  const win = {
    location: {
      pathname: "/taiwan-chinese-book1/",
      search,
      hash: "#top"
    },
    history: {
      replaceState(state, title, url) {
        historyCalls.push(url);
        const [pathPart, hashPart] = url.split("#");
        const [pathname, queryPart] = pathPart.split("?");
        win.location.pathname = pathname;
        win.location.search = queryPart ? "?" + queryPart : "";
        win.location.hash = hashPart ? "#" + hashPart : "";
      }
    },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      if (listeners.has(type)) listeners.get(type).delete(fn);
    },
    emit(type) {
      if (listeners.has(type)) {
        listeners.get(type).forEach(fn => fn());
      }
    },
    historyCalls
  };
  return win;
}

function createFakeDocument() {
  const listeners = new Map();
  return {
    visibilityState: "visible",
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      if (listeners.has(type)) listeners.get(type).delete(fn);
    },
    emit(type) {
      if (listeners.has(type)) {
        listeners.get(type).forEach(fn => fn());
      }
    }
  };
}

function jsonFetchResponse(obj, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    async text() {
      return JSON.stringify(obj);
    }
  };
}

test("createSafeStorage gracefully falls back to memory when localStorage throws", () => {
  const throwingBackend = {
    getItem() { throw new Error("SecurityError"); },
    setItem() { throw new Error("QuotaExceededError"); },
    removeItem() { throw new Error("SecurityError"); }
  };
  const safe = createSafeStorage(throwingBackend);
  assert.equal(safe.getItem("missing"), null);
  safe.setItem("foo", "bar");
  assert.equal(safe.getItem("foo"), "bar");
  safe.removeItem("foo");
  assert.equal(safe.getItem("foo"), null);
});

test("bootstrapPinFromUrl saves PIN and strips ?pin= from URL bar while keeping other params", () => {
  const storage = createMemoryStorage();
  const win = createFakeWindow("?foo=1&pin=SECRET99&bar=2");
  const sync = createCloudSync({
    storage,
    windowObj: win,
    documentObj: createFakeDocument(),
    navigatorObj: { onLine: true },
    defaultUrl: "https://script.google.com/macros/s/test/exec",
    fetchImpl: async () => jsonFetchResponse({ ok: true, revision: 1, progress: {}, prefs: {} })
  });

  const didBootstrap = sync.bootstrapPinFromUrl();
  assert.equal(didBootstrap, true);
  assert.equal(sync.getConfig().pin, "SECRET99");
  assert.equal(win.location.search, "?foo=1&bar=2");
  assert.equal(win.location.hash, "#top");
  assert.equal(win.historyCalls.length, 1);
  sync.destroy();
});

test("Debounces rapid changes into one batch POST using CORS-safe text/plain;charset=utf-8", async () => {
  const storage = createMemoryStorage();
  const calls = [];
  const sync = createCloudSync({
    storage,
    windowObj: createFakeWindow(),
    documentObj: createFakeDocument(),
    navigatorObj: { onLine: true },
    debounceMs: 30,
    defaultUrl: "https://script.google.com/macros/s/test/exec",
    fetchImpl: async (url, init) => {
      calls.push({ url, init });
      return jsonFetchResponse({ ok: true, revision: 2, updatedAt: "2026-11-28T07:00:00Z", updatedCount: 3 });
    }
  });
  sync.saveConfig({ url: "https://script.google.com/macros/s/test/exec", pin: "1234" });

  sync.queueChange(1, "red");
  sync.queueChange(2, "green");
  sync.queueChange(1, "white"); // supersedes first edit on id=1
  sync.queuePrefs({ showPinyin: false, selectedLessons: ["中文基礎"] });

  assert.equal(sync.getStatus(), "saving");
  await new Promise(r => setTimeout(r, 80));

  assert.equal(calls.length, 1);
  const req = calls[0];
  assert.equal(req.init.method, "POST");
  assert.deepEqual(req.init.headers, { "Content-Type": "text/plain;charset=utf-8" });
  const body = JSON.parse(req.init.body);
  assert.equal(body.action, "patch");
  assert.equal(body.token, "1234");
  assert.deepEqual(body.changes, { "1": "white", "2": "green" });
  assert.deepEqual(body.prefs, { showPinyin: false, selectedLessons: ["中文基礎"] });

  assert.equal(sync.hasPending(), false);
  assert.equal(sync.getStatus(), "synced");
  sync.destroy();
});

test("Offline pendingChanges persist and flush BEFORE pull on online event so offline progress is never overwritten", async () => {
  const storage = createMemoryStorage();
  const win = createFakeWindow();
  const nav = { onLine: false };
  const callOrder = [];

  const sync = createCloudSync({
    storage,
    windowObj: win,
    documentObj: createFakeDocument(),
    navigatorObj: nav,
    debounceMs: 20,
    defaultUrl: "https://script.google.com/macros/s/test/exec",
    fetchImpl: async (url, init) => {
      callOrder.push(init.method);
      if (init.method === "POST") {
        const body = JSON.parse(init.body);
        assert.deepEqual(body.changes, { "44": "green" });
        return jsonFetchResponse({ ok: true, revision: 5, updatedAt: "2026-11-28T07:05:00Z", updatedCount: 1 });
      }
      return jsonFetchResponse({
        ok: true,
        revision: 5,
        updatedAt: "2026-11-28T07:05:00Z",
        progress: { "44": "green" },
        prefs: {}
      });
    }
  });
  sync.saveConfig({ url: "https://script.google.com/macros/s/test/exec", pin: "1234" });
  sync.init();

  sync.queueChange(44, "green");
  assert.equal(sync.getStatus(), "offline");
  assert.equal(sync.hasPending(), true);

  // Pull while offline must fail and keep pending intact
  const offlinePull = await sync.pull();
  assert.equal(offlinePull.ok, false);
  assert.equal(sync.hasPending(), true);

  // Network returns -> online event triggers flush (POST) BEFORE pull (GET)
  let remoteReceived = null;
  sync.onRemoteData(d => { remoteReceived = d; });
  nav.onLine = true;
  win.emit("online");
  await new Promise(r => setTimeout(r, 40));

  assert.deepEqual(callOrder, ["POST", "GET"]);
  assert.equal(sync.hasPending(), false);
  assert.equal(sync.getStatus(), "synced");
  assert.equal(remoteReceived.progress["44"], "green");
  sync.destroy();
});

test("Failed flush aborts pull so local pending edits are never clobbered", async () => {
  const storage = createMemoryStorage();
  let getCalled = false;

  const sync = createCloudSync({
    storage,
    windowObj: createFakeWindow(),
    documentObj: createFakeDocument(),
    navigatorObj: { onLine: true },
    debounceMs: 5000,
    retryBaseMs: 5000,
    defaultUrl: "https://script.google.com/macros/s/test/exec",
    fetchImpl: async (url, init) => {
      if (init.method === "GET") {
        getCalled = true;
        return jsonFetchResponse({ ok: true, progress: { "10": "red" } });
      }
      throw new Error("Network down");
    }
  });
  sync.saveConfig({ url: "https://script.google.com/macros/s/test/exec", pin: "1234" });
  sync.queueChange(10, "green");

  const pullRes = await sync.pull();
  assert.equal(pullRes.ok, false);
  assert.equal(getCalled, false, "GET pull must NOT execute when POST flush failed");
  assert.equal(sync.getPending().changes["10"], "green");
  assert.equal(sync.getStatus(), "offline");
  sync.destroy();
});

test("replaceAll sends full progress payload and supersedes pending incremental changes", async () => {
  const storage = createMemoryStorage();
  const payloads = [];

  const sync = createCloudSync({
    storage,
    windowObj: createFakeWindow(),
    documentObj: createFakeDocument(),
    navigatorObj: { onLine: true },
    debounceMs: 5000,
    defaultUrl: "https://script.google.com/macros/s/test/exec",
    fetchImpl: async (url, init) => {
      payloads.push(JSON.parse(init.body));
      return jsonFetchResponse({ ok: true, revision: 9, updatedAt: "2026-11-28T07:10:00Z" });
    }
  });
  sync.saveConfig({ url: "https://script.google.com/macros/s/test/exec", pin: "1234" });
  sync.queueChange(5, "red");

  const res = await sync.replaceAll({ "1": "green", "5": "white" }, { showPinyin: true, selectedLessons: [] });
  assert.equal(res.ok, true);
  assert.equal(payloads.length, 1);
  assert.equal(payloads[0].action, "replaceAll");
  assert.deepEqual(payloads[0].progress, { "1": "green", "5": "white" });
  assert.equal(sync.hasPending(), false);
  assert.equal(sync.getStatus(), "synced");
  sync.destroy();
});

test("UNAUTHORIZED response transitions status to unauthorized and stops retrying", async () => {
  const storage = createMemoryStorage();
  const sync = createCloudSync({
    storage,
    windowObj: createFakeWindow(),
    documentObj: createFakeDocument(),
    navigatorObj: { onLine: true },
    defaultUrl: "https://script.google.com/macros/s/test/exec",
    fetchImpl: async () => jsonFetchResponse({ ok: false, error: "UNAUTHORIZED" })
  });
  sync.saveConfig({ url: "https://script.google.com/macros/s/test/exec", pin: "WRONG" });

  const res = await sync.pull();
  assert.equal(res.ok, false);
  assert.equal(res.error, "UNAUTHORIZED");
  assert.equal(sync.getStatus(), "unauthorized");
  sync.destroy();
});

test("Stale in-flight pull GET does not overwrite flushed local edits or regress meta.revision", async () => {
  const storage = createMemoryStorage();
  let resolveSlowGet;
  const slowGetPromise = new Promise(resolve => {
    resolveSlowGet = resolve;
  });

  const sync = createCloudSync({
    storage,
    windowObj: createFakeWindow(),
    documentObj: createFakeDocument(),
    navigatorObj: { onLine: true },
    debounceMs: 5000,
    defaultUrl: "https://script.google.com/macros/s/test/exec",
    fetchImpl: async (url, init) => {
      if (init.method === "GET") {
        return slowGetPromise;
      }
      return jsonFetchResponse({
        ok: true,
        revision: 11,
        updatedAt: "2026-11-28T08:01:00Z",
        updatedCount: 1
      });
    }
  });
  sync.saveConfig({ url: "https://script.google.com/macros/s/test/exec", pin: "1234" });

  const remoteEvents = [];
  sync.onRemoteData(payload => remoteEvents.push(payload));

  const pullPromise = sync.pull();
  await new Promise(r => setTimeout(r, 10));

  const replaceRes = await sync.replaceAll({ "1": "green" }, { showPinyin: false, selectedLessons: ["L1"] });
  assert.equal(replaceRes.ok, true);
  assert.equal(sync.getMeta().revision, 11);
  assert.equal(sync.hasPending(), false);

  resolveSlowGet(jsonFetchResponse({
    ok: true,
    revision: 10,
    updatedAt: "2026-11-28T08:00:00Z",
    progress: { "1": "white" },
    prefs: { showPinyin: true, selectedLessons: ["L1", "L2"] }
  }));

  const pullRes = await pullPromise;
  assert.equal(pullRes.ok, true);
  assert.equal(pullRes.stale, true);
  assert.equal(remoteEvents.length, 0);
  assert.equal(sync.getMeta().revision, 11);
  assert.equal(sync.getStatus(), "synced");
  sync.destroy();
});

test("Malformed persisted prefs in SYNC_PENDING_KEY normalize safely without crashing flush()", async () => {
  const { SYNC_PENDING_KEY } = require("../js/sync.js");
  const storage = createMemoryStorage();
  storage.setItem(SYNC_PENDING_KEY, JSON.stringify({
    changes: { "7": "green" },
    prefs: { showPinyin: true },
    replaceAll: null
  }));

  const sentBodies = [];
  const sync = createCloudSync({
    storage,
    windowObj: createFakeWindow(),
    documentObj: createFakeDocument(),
    navigatorObj: { onLine: true },
    defaultUrl: "https://script.google.com/macros/s/test/exec",
    fetchImpl: async (url, init) => {
      sentBodies.push(JSON.parse(init.body));
      return jsonFetchResponse({ ok: true, revision: 2, updatedAt: "2026-11-28T08:05:00Z" });
    }
  });
  sync.saveConfig({ url: "https://script.google.com/macros/s/test/exec", pin: "1234" });

  const res = await sync.flush();
  assert.equal(res.ok, true);
  assert.equal(sentBodies.length, 1);
  assert.deepEqual(sentBodies[0].prefs, { showPinyin: true, selectedLessons: [] });
  assert.equal(sync.hasPending(), false);
  assert.equal(sync.getStatus(), "synced");
  sync.destroy();

  const storage2 = createMemoryStorage();
  storage2.setItem(SYNC_PENDING_KEY, JSON.stringify({
    changes: {},
    prefs: null,
    replaceAll: {
      progress: { "1": "red" },
      prefs: { showPinyin: 1, selectedLessons: "corrupted-non-array" }
    }
  }));
  const sentBodies2 = [];
  const sync2 = createCloudSync({
    storage: storage2,
    windowObj: createFakeWindow(),
    documentObj: createFakeDocument(),
    navigatorObj: { onLine: true },
    defaultUrl: "https://script.google.com/macros/s/test/exec",
    fetchImpl: async (url, init) => {
      sentBodies2.push(JSON.parse(init.body));
      return jsonFetchResponse({ ok: true, revision: 3, updatedAt: "2026-11-28T08:06:00Z" });
    }
  });
  sync2.saveConfig({ url: "https://script.google.com/macros/s/test/exec", pin: "1234" });

  const res2 = await sync2.flush();
  assert.equal(res2.ok, true);
  assert.equal(sentBodies2.length, 1);
  assert.equal(sentBodies2[0].action, "replaceAll");
  assert.deepEqual(sentBodies2[0].prefs, { showPinyin: true, selectedLessons: [] });
  sync2.destroy();
});
