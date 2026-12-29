import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");
const bundleCode = fs.readFileSync(path.join(rootDir, "dist/webview.js"), "utf8");

function matchesSimpleSelector(el, sel) {
  if (!el || el.nodeType !== 1) return false;
  const trimmed = sel.trim();
  const attrRe = /\[([^\]=]+)(?:="([^"]*)")?\]/g;
  const attrs = [];
  let base = trimmed.replace(attrRe, (_, k, v) => {
    attrs.push([k.trim(), v]);
    return "";
  });
  let tagMatch = null;
  const classes = [];
  const parts = base.split(".");
  if (parts[0]) tagMatch = parts[0].toUpperCase();
  for (let i = 1; i < parts.length; i++) {
    if (parts[i]) classes.push(parts[i]);
  }
  if (tagMatch && el.tagName !== tagMatch) return false;
  for (const c of classes) {
    if (!el.classList.contains(c)) return false;
  }
  for (const [k, rawV] of attrs) {
    const v = rawV === undefined ? undefined : rawV.replace(/\\(.)/g, "$1");
    const actual = el.getAttribute(k);
    if (v === undefined ? actual === null : actual !== v) return false;
  }
  return true;
}

function camelToDataAttr(prop) {
  return "data-" + prop.replace(/[A-Z]/g, (m) => "-" + m.toLowerCase());
}

function createWebviewHarness(initialPersistedState = undefined) {
  let focusedEl = null;
  let persistedState = initialPersistedState;
  const posted = [];
  const docListeners = new Map();
  const winListeners = new Map();
  const rafQueue = new Map();
  let nextRafId = 1;
  const timerQueue = new Map();
  let nextTimerId = 1;

  class ClassList {
    constructor(el) {
      this._el = el;
    }
    _tokens() {
      return (this._el._className || "").split(/\s+/).filter(Boolean);
    }
    _set(tokens) {
      this._el._className = [...new Set(tokens)].join(" ");
    }
    add(...names) {
      this._set([...this._tokens(), ...names]);
    }
    remove(...names) {
      const rem = new Set(names);
      this._set(this._tokens().filter((t) => !rem.has(t)));
    }
    toggle(name, force) {
      const has = this.contains(name);
      const next = force === undefined ? !has : Boolean(force);
      if (next) this.add(name);
      else this.remove(name);
      return next;
    }
    contains(name) {
      return this._tokens().includes(name);
    }
  }

  class MiniNode {
    constructor(nodeType) {
      this.nodeType = nodeType;
      this.parentElement = null;
      this.childNodes = [];
    }
    get textContent() {
      return this.childNodes.map((c) => c.textContent).join("");
    }
    set textContent(v) {
      this.childNodes = v === "" || v === null || v === undefined
        ? []
        : [new MiniText(String(v))];
    }
  }

  class MiniText extends MiniNode {
    constructor(text) {
      super(3);
      this._text = String(text);
    }
    get textContent() {
      return this._text;
    }
    set textContent(v) {
      this._text = String(v);
    }
  }

  class MiniFragment extends MiniNode {
    constructor() {
      super(11);
    }
    appendChild(child) {
      if (child.nodeType === 11) {
        for (const c of child.childNodes) this.appendChild(c);
        child.childNodes = [];
        return child;
      }
      child.parentElement = null;
      this.childNodes.push(child);
      return child;
    }
    append(...nodes) {
      for (const n of nodes) this.appendChild(typeof n === "string" ? new MiniText(n) : n);
    }
  }

  class MiniElement extends MiniNode {
    constructor(tagName) {
      super(1);
      this.tagName = String(tagName).toUpperCase();
      this._className = "";
      this.classList = new ClassList(this);
      this._attrs = new Map();
      this._listeners = new Map();
      this.style = {};
      this.value = "";
      this.checked = false;
      this.disabled = false;
      this.title = "";
      this.type = "";
      this.placeholder = "";
      this.min = "";
      this.step = "";
      this.dataset = new Proxy(
        {},
        {
          get: (_, prop) => this._attrs.get(camelToDataAttr(String(prop))),
          set: (_, prop, val) => {
            this._attrs.set(camelToDataAttr(String(prop)), String(val));
            return true;
          },
        }
      );
    }
    get className() {
      return this._className;
    }
    set className(v) {
      this._className = String(v || "");
    }
    get children() {
      return this.childNodes.filter((c) => c.nodeType === 1);
    }
    get firstElementChild() {
      return this.children[0] ?? null;
    }
    setAttribute(k, v) {
      this._attrs.set(k, String(v));
    }
    getAttribute(k) {
      return this._attrs.has(k) ? this._attrs.get(k) : null;
    }
    appendChild(child) {
      if (child.nodeType === 11) {
        for (const c of [...child.childNodes]) this.appendChild(c);
        child.childNodes = [];
        return child;
      }
      child.parentElement = this;
      this.childNodes.push(child);
      return child;
    }
    append(...nodes) {
      for (const n of nodes) {
        this.appendChild(typeof n === "string" ? new MiniText(n) : n);
      }
    }
    replaceChildren(...nodes) {
      this.childNodes = [];
      this.append(...nodes);
    }
    addEventListener(type, fn) {
      if (!this._listeners.has(type)) this._listeners.set(type, []);
      this._listeners.get(type).push(fn);
    }
    removeEventListener(type, fn) {
      const list = this._listeners.get(type);
      if (!list) return;
      const idx = list.indexOf(fn);
      if (idx >= 0) list.splice(idx, 1);
    }
    dispatchEvent(event) {
      const ev =
        typeof event === "string"
          ? { type: event, target: this, preventDefault() {}, stopPropagation() {} }
          : {
              target: this,
              preventDefault() {},
              stopPropagation() {},
              ...event,
            };
      for (const fn of this._listeners.get(ev.type) ?? []) {
        fn.call(this, ev);
      }
      if (ev.bubbles && this.parentElement) {
        this.parentElement.dispatchEvent(ev);
      }
    }
    click() {
      this.dispatchEvent({ type: "click", target: this, bubbles: true });
    }
    focus() {
      focusedEl = this;
    }
    select() {}
    closest(sel) {
      let cur = this;
      while (cur) {
        if (matchesSimpleSelector(cur, sel)) return cur;
        cur = cur.parentElement;
      }
      return null;
    }
    querySelectorAll(sel) {
      const out = [];
      const walk = (node) => {
        for (const child of node.childNodes) {
          if (child.nodeType === 1) {
            if (matchesSimpleSelector(child, sel)) out.push(child);
            walk(child);
          }
        }
      };
      walk(this);
      return out;
    }
    querySelector(sel) {
      return this.querySelectorAll(sel)[0] ?? null;
    }
  }

  const app = new MiniElement("div");
  app.setAttribute("id", "app");

  const document = {
    createElement: (tag) => new MiniElement(tag),
    createDocumentFragment: () => new MiniFragment(),
    createTextNode: (t) => new MiniText(t),
    getElementById: (id) => (id === "app" ? app : null),
    addEventListener: (type, fn) => {
      if (!docListeners.has(type)) docListeners.set(type, []);
      docListeners.get(type).push(fn);
    },
    dispatchEvent: (ev) => {
      for (const fn of docListeners.get(ev.type) ?? []) {
        fn({ preventDefault() {}, stopPropagation() {}, ...ev });
      }
    },
  };

  const window = {
    addEventListener: (type, fn) => {
      if (!winListeners.has(type)) winListeners.set(type, []);
      winListeners.get(type).push(fn);
    },
    requestAnimationFrame: (cb) => {
      const id = nextRafId++;
      rafQueue.set(id, cb);
      return id;
    },
    cancelAnimationFrame: (id) => {
      rafQueue.delete(id);
    },
    setTimeout: (cb) => {
      const id = nextTimerId++;
      timerQueue.set(id, cb);
      return id;
    },
    clearTimeout: (id) => {
      timerQueue.delete(id);
    },
  };

  const context = {
    document,
    window,
    CSS: { escape: (s) => String(s).replace(/[^a-zA-Z0-9_-]/g, "\\$&") },
    acquireVsCodeApi: () => ({
      postMessage: (msg) => posted.push(msg),
      getState: () => persistedState,
      setState: (next) => {
        persistedState = next;
      },
    }),
    console,
    Map,
    Set,
    Array,
    Object,
    Number,
    String,
    Boolean,
    Proxy,
    RegExp,
    JSON,
    Math,
  };

  vm.runInNewContext(bundleCode, context);

  return {
    app,
    document,
    window,
    posted,
    getFocused: () => focusedEl,
    getPersisted: () => persistedState,
    send: (data) => {
      for (const fn of winListeners.get("message") ?? []) {
        fn({ data });
      }
    },
    flushRaf: () => {
      const callbacks = [...rafQueue.values()];
      rafQueue.clear();
      for (const cb of callbacks) cb(0);
    },
    flushTimers: () => {
      const callbacks = [...timerQueue.values()];
      timerQueue.clear();
      for (const cb of callbacks) cb();
    },
  };
}

const DEFAULT_FORMATS = [
  {
    id: "parquet",
    label: "Parquet",
    extensions: [".parquet"],
    hasPlainText: false,
    defaultEnabled: true,
  },
  {
    id: "sqlite",
    label: "SQLite",
    extensions: [".sqlite"],
    hasPlainText: false,
    defaultEnabled: true,
  },
  {
    id: "json",
    label: "JSON",
    extensions: [".json"],
    hasPlainText: true,
    defaultEnabled: false,
  },
];

function baseInit(overrides = {}) {
  return {
    type: "init",
    defaults: {
      respectGitignore: false,
      searchHidden: false,
      maxMatchesPerFile: 200,
      noText: false,
      allTypes: false,
      searchZip: false,
      excludeFormats: ["json"],
      formats: DEFAULT_FORMATS,
    },
    hasWorkspace: true,
    binaryAvailable: true,
    binaryInfo: "dripgrep 0.8.0",
    dbStatus: { installed: false, connections: [] },
    ...overrides,
  };
}

test("boots with ready, applies init defaults, and round-trips getState/setState persistence", () => {
  const h = createWebviewHarness({
    pattern: "alice",
    matchWholeWord: true,
    scope: "values",
    excludedFormats: ["json", "sqlite"],
  });
  assert.equal(h.posted[0]?.type, "ready");

  h.send(baseInit());
  const searchInput = h.app.querySelector(".search-input");
  assert.equal(searchInput.value, "alice");
  assert.equal(h.getPersisted().pattern, "alice");
  assert.equal(h.getPersisted().matchWholeWord, true);
  assert.deepEqual([...h.getPersisted().excludedFormats], ["json", "sqlite"]);

  // Editing input updates persisted state and sends search with matchWholeWord
  searchInput.value = "bob";
  searchInput.dispatchEvent("input");
  assert.equal(h.getPersisted().pattern, "bob");
  h.flushTimers();
  const req = h.posted.filter((m) => m.type === "search").at(-1)?.request;
  assert.ok(req);
  assert.equal(req.pattern, "bob");
  assert.equal(req.matchWholeWord, true);
});

test("streams flat incremental and multi-table results with multi-byte UTF-8 highlight spans", () => {
  const h = createWebviewHarness();
  h.send(baseInit());

  const searchInput = h.app.querySelector(".search-input");
  searchInput.value = "café";
  searchInput.dispatchEvent("input");
  searchInput.dispatchEvent({ type: "keydown", key: "Enter" });
  const searchId = h.posted.filter((m) => m.type === "search").at(-1).request.searchId;

  h.send({ type: "searchStarted", searchId });
  // "über café" -> "ü"=2 bytes, "ber "=4 bytes, so "café" starts at byte 6, length 5 bytes (é=2)
  h.send({
    type: "searchEvents",
    searchId,
    events: [
      { type: "begin", path: "/data/users.parquet", format: "parquet" },
      {
        type: "match",
        path: "/data/users.parquet",
        table: null,
        kind: "value",
        row: 0,
        column: "note",
        value: "über café",
        spans: [{ start: 6, end: 11 }],
      },
    ],
  });
  h.flushRaf();

  const marks = h.app.querySelectorAll("mark.match-hit");
  assert.equal(marks.length, 1);
  assert.equal(marks[0].textContent, "café");

  // Incremental append on flat file + multi-table grouping on sqlite
  h.send({
    type: "searchEvents",
    searchId,
    events: [
      {
        type: "match",
        path: "/data/users.parquet",
        table: null,
        kind: "value",
        row: 1,
        column: "note",
        value: "café latte",
        spans: [{ start: 0, end: 5 }],
      },
      { type: "begin", path: "/data/app.sqlite", format: "sqlite" },
      {
        type: "match",
        path: "/data/app.sqlite",
        table: "orders",
        kind: "value",
        row: 2,
        column: "item",
        value: "café",
        spans: [{ start: 0, end: 5 }],
      },
    ],
  });
  h.send({
    type: "searchFinished",
    searchId,
    exitCode: 0,
    durationMs: 12,
    cancelled: false,
    stderr: "",
  });

  const statusText = h.app.querySelector(".status-text").textContent;
  assert.match(statusText, /3 results in 2 sources/);
  assert.match(statusText, /12ms/);
  assert.equal(h.app.querySelectorAll(".match-row").length, 3);
  assert.equal(h.app.querySelectorAll(".table-header").length, 1);
});

test("updates banners live on setFolder and binaryStatusUpdated", () => {
  const h = createWebviewHarness();
  h.send(baseInit({ hasWorkspace: false }));
  assert.match(h.app.querySelector(".banner").textContent, /No folder open/);

  h.send({ type: "setFolder", folder: "/mnt/data" });
  assert.equal(h.app.querySelector(".banner").classList.contains("hidden"), true);

  h.send({
    type: "binaryStatusUpdated",
    binaryAvailable: false,
    binaryInfo: "dripgrep binary not found",
  });
  assert.match(h.app.querySelector(".banner").textContent, /not found/);

  h.send({
    type: "binaryStatusUpdated",
    binaryAvailable: true,
    binaryInfo: "dripgrep 0.8.0",
  });
  assert.equal(h.app.querySelector(".banner").classList.contains("hidden"), true);
});

test("DB-only mode marks Values/Meta unavailable and shows quick-switch hint", () => {
  const h = createWebviewHarness({
    pattern: "email",
    scope: "values",
    excludedFormats: ["parquet", "sqlite", "json"],
    excludedDbConnections: [],
  });
  h.send(
    baseInit({
      dbStatus: {
        installed: true,
        connections: [
          {
            id: "db-1",
            name: "Prod PG",
            detail: "localhost:5432",
            format: "postgres",
            uri: "dripdb://db-1",
            defaultEnabled: true,
          },
        ],
      },
    })
  );

  const pills = h.app.querySelectorAll(".scope-pill");
  const valuesPill = pills.find((p) => p.textContent === "Values");
  const metaPill = pills.find((p) => p.textContent === "Meta");
  assert.equal(valuesPill.getAttribute("aria-disabled"), "true");
  assert.equal(metaPill.getAttribute("aria-disabled"), "true");

  valuesPill.click();
  assert.match(h.app.querySelector(".empty-hint").textContent, /Live DBs do not search Values or Meta/);
});

test("handles Formats and SQL popouts ARIA, Escape focus restore, and matchWholeWord propagation", () => {
  const h = createWebviewHarness({
    pattern: "foo",
    matchWholeWord: true,
  });
  h.send(baseInit());

  // Formats popout open/Escape restore
  const formatsBtn = h.app.querySelector(".formats-btn");
  formatsBtn.click();
  assert.equal(formatsBtn.getAttribute("aria-expanded"), "true");
  h.document.dispatchEvent({ type: "keydown", key: "Escape" });
  assert.equal(formatsBtn.getAttribute("aria-expanded"), "false");
  assert.equal(h.getFocused(), formatsBtn);

  // Run search and open SQL popout
  const searchInput = h.app.querySelector(".search-input");
  searchInput.dispatchEvent({ type: "keydown", key: "Enter" });
  const searchId = h.posted.filter((m) => m.type === "search").at(-1).request.searchId;
  h.send({ type: "searchStarted", searchId });
  h.send({
    type: "searchEvents",
    searchId,
    events: [
      { type: "begin", path: "/data/items.parquet", format: "parquet" },
      {
        type: "match",
        path: "/data/items.parquet",
        table: null,
        kind: "value",
        row: 0,
        column: "name",
        value: "foo bar",
        spans: [{ start: 0, end: 3 }],
      },
    ],
  });
  h.flushRaf();

  const sqlTrigger = h.app.querySelector(".sql-popout-trigger");
  assert.ok(sqlTrigger);
  sqlTrigger.click();
  assert.equal(
    h.app.querySelector(".sql-popout-trigger").getAttribute("aria-expanded"),
    "true"
  );

  // Escape closes popout and restores focus to SQL trigger
  h.document.dispatchEvent({ type: "keydown", key: "Escape" });
  const restoredTrigger = h.app.querySelector(".sql-popout-trigger");
  assert.equal(restoredTrigger.getAttribute("aria-expanded"), "false");
  assert.equal(h.getFocused(), restoredTrigger);

  // Re-open and click "Open in Viewer" -> matchWholeWord must propagate
  restoredTrigger.click();
  const openBtn = h.app.querySelectorAll(".popout-btn.primary")[0];
  openBtn.click();
  const openMsg = h.posted.filter((m) => m.type === "openFileMatches").at(-1);
  assert.ok(openMsg);
  assert.equal(openMsg.matchWholeWord, true);
});
