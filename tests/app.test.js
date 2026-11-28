"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const { INITIAL_VOCAB, LESSONS } = require("../data/vocab.js");
const { createSafeStorage, SYNC_STATUS_LABELS } = require("../js/sync.js");

const appJsSource = fs.readFileSync(path.resolve(__dirname, "../js/app.js"), "utf8");

function createAppSandbox() {
  const elements = new Map();
  const spoken = [];

  function makeEl(id) {
    return {
      id,
      innerHTML: "",
      textContent: "",
      className: "",
      value: "",
      disabled: false,
      title: "",
      style: {},
      dataset: {},
      classList: {
        add() {},
        remove() {},
        toggle() {}
      },
      contains() { return false; },
      focus() {}
    };
  }

  for (const id of [
    "workspace", "masteryPct", "greenCount", "totalCount",
    "badgeGreen", "badgeRed", "badgeWhite",
    "barGreen", "barRed", "barWhite",
    "globalPinyinBtn", "globalPinyinLabel",
    "lessonChecklistContainer", "lessonPickerSummary",
    "toast", "typingInput"
  ]) {
    elements.set(id, makeEl(id));
  }

  const storageMap = new Map();
  const safeStorage = createSafeStorage({
    getItem(k) { return storageMap.has(k) ? storageMap.get(k) : null; },
    setItem(k, v) { storageMap.set(k, String(v)); },
    removeItem(k) { storageMap.delete(k); }
  });

  const queuedChanges = [];
  const fakeCloudSync = {
    onStatusChange() { return () => {}; },
    onRemoteData() { return () => {}; },
    init() { return { bootstrapped: false, configured: false }; },
    queueChange(id, st) { queuedChanges.push({ id, st }); },
    queueChanges() {},
    queuePrefs() {},
    replaceAll() {},
    getConfig() { return { url: "", pin: "", isConfigured: false }; },
    getMeta() { return { revision: 0, updatedAt: null, lastSyncedAt: null }; }
  };

  function SpeechSynthesisUtterance(text) {
    this.text = text;
    this.lang = "";
    this.rate = 1;
    this.voice = null;
  }

  const sandboxWindow = {
    speechSynthesis: {
      cancel() {},
      getVoices() { return []; },
      speak(utter) { spoken.push(utter.text); },
      onvoiceschanged: null
    }
  };

  const sandbox = {
    INITIAL_VOCAB: INITIAL_VOCAB.map(v => ({ ...v })),
    LESSONS: [...LESSONS],
    SafeStorage: safeStorage,
    CloudSync: fakeCloudSync,
    SYNC_STATUS_LABELS,
    window: sandboxWindow,
    SpeechSynthesisUtterance,
    document: {
      activeElement: null,
      getElementById(id) {
        return elements.get(id) || null;
      },
      querySelectorAll() { return []; },
      addEventListener() {}
    },
    navigator: {},
    setTimeout(fn) { return 0; },
    clearTimeout() {},
    Date,
    Math,
    JSON,
    Set,
    Array,
    Object,
    String,
    Number,
    Boolean
  };

  vm.createContext(sandbox);
  vm.runInContext(appJsSource, sandbox, { filename: "app.js" });

  return { sandbox, elements, spoken, queuedChanges };
}

test("normalizeHanziVariants and speakChinese handle mixed-width parentheses such as 裡（面)", () => {
  const { sandbox, spoken } = createAppSandbox();

  const mixedEntries = INITIAL_VOCAB.filter(v => /[（(].*?[）)]/.test(v.trad));
  assert.ok(mixedEntries.some(v => v.id === 269 && v.trad === "裡（面)"));

  const variants269 = sandbox.normalizeHanziVariants("裡（面)");
  assert.ok(variants269.includes("裡"));
  assert.ok(variants269.includes("裡面"));

  const variantsSimp269 = sandbox.normalizeHanziVariants("里（面)");
  assert.ok(variantsSimp269.includes("里"));
  assert.ok(variantsSimp269.includes("里面"));

  for (const id of [269, 270, 271, 272, 273, 274, 373, 465, 636, 637]) {
    const entry = INITIAL_VOCAB.find(v => v.id === id);
    const shortVariants = sandbox.normalizeHanziVariants(entry.trad);
    const hasUnstrippedBracket = shortVariants.some(s => /[（()]/.test(s));
    assert.equal(hasUnstrippedBracket, false, `Entry ${id} (${entry.trad}) left unstripped brackets`);
    assert.ok(shortVariants.length >= 2, `Entry ${id} (${entry.trad}) should accept both full and short forms`);
  }

  sandbox.speakChinese("裡（面)");
  assert.equal(spoken[spoken.length - 1], "裡");
});

test("Typing Mode auto-green shows answered word in feedback and does not skip the next word", () => {
  const { sandbox, elements, queuedChanges } = createAppSandbox();

  sandbox.switchMode("typing");
  const listBefore = sandbox.getFilteredList();
  const firstWord = listBefore[0];
  const secondWord = listBefore[1];
  assert.ok(firstWord && secondWord);
  assert.notEqual(firstWord.status, "green");

  elements.get("typingInput").value = sandbox.normalizeHanziVariants(firstWord.trad)[0];
  sandbox.checkTypingAnswer();

  assert.equal(firstWord.status, "green");
  assert.equal(queuedChanges.length, 1);
  assert.deepEqual(queuedChanges[0], { id: firstWord.id, st: "green" });

  const wsHtmlAfterAnswer = elements.get("workspace").innerHTML;
  assert.ok(wsHtmlAfterAnswer.includes("feedback-box fb-ok"));
  assert.ok(wsHtmlAfterAnswer.includes(firstWord.trad), "Feedback box must display the answered word");
  assert.ok(!wsHtmlAfterAnswer.includes(secondWord.meaning), "Prompt/feedback must not jump prematurely to the next word");

  // Pressing Enter on empty input while feedback.ok is shown advances cleanly to secondWord
  elements.get("typingInput").value = "";
  sandbox.checkTypingAnswer();

  const wsHtmlAfterNext = elements.get("workspace").innerHTML;
  assert.ok(!wsHtmlAfterNext.includes("feedback-box"));
  assert.ok(wsHtmlAfterNext.includes(secondWord.meaning), "Must land on the next word without skipping it");
});

test("Typing Mode auto-green on the last remaining word keeps feedback visible until nextTyping", () => {
  const { sandbox, elements } = createAppSandbox();

  sandbox.switchMode("typing");
  const list = sandbox.getFilteredList();
  for (let i = 1; i < list.length; i++) {
    list[i].status = "green";
  }
  const onlyWord = sandbox.getFilteredList()[0];
  assert.equal(sandbox.getFilteredList().length, 1);

  elements.get("typingInput").value = sandbox.normalizeHanziVariants(onlyWord.trad)[0];
  sandbox.checkTypingAnswer();

  assert.equal(sandbox.getFilteredList().length, 0);
  const wsHtmlAfterAnswer = elements.get("workspace").innerHTML;
  assert.ok(wsHtmlAfterAnswer.includes("feedback-box fb-ok"));
  assert.ok(wsHtmlAfterAnswer.includes(onlyWord.trad));

  sandbox.nextTyping();
  const wsHtmlAfterNext = elements.get("workspace").innerHTML;
  assert.ok(wsHtmlAfterNext.includes("Không còn từ nào"));
});

test("mobile UX contract: lesson bottom sheet, 16px inputs and scroll lock exist", () => {
  const fs = require("node:fs");
  const css = fs.readFileSync(require("node:path").join(__dirname, "..", "styles.css"), "utf8");
  const html = fs.readFileSync(require("node:path").join(__dirname, "..", "index.html"), "utf8");
  assert.match(html, /id="lessonPopoverBackdrop"/);
  assert.match(css, /max-height: 78dvh/);
  assert.match(css, /safe-area-inset-bottom/);
  assert.match(css, /body\.scroll-locked/);
  assert.match(css, /@media \(max-width: 640px\)[\s\S]*input,\s*select,[\s\S]*font-size: 16px/);
});
