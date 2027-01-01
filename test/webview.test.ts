import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { test } from "vitest";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");
const bundleCode = fs.readFileSync(path.join(rootDir, "dist/webview.js"), "utf8");

function matchesSimpleSelector(el: MiniElement | null, sel: string): boolean {
  if (!el || el.nodeType !== 1) return false;
  const trimmed = sel.trim();
  const attrRe = /\[([^\]=]+)(?:="([^"]*)")?\]/g;
  const attrs: Array<[string, string | undefined]> = [];
  const base = trimmed.replace(attrRe, (_, k: string, v: string | undefined) => {
    attrs.push([k.trim(), v]);
    return "";
  });
  let tagMatch: string | null = null;
  const classes: string[] = [];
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

function camelToDataAttr(prop: string): string {
  return "data-" + prop.replace(/[A-Z]/g, (m) => "-" + m.toLowerCase());
}

type EventListener = (ev: any) => void;

class ClassList {
  private _el: MiniElement;
  constructor(el: MiniElement) {
    this._el = el;
  }
  private _tokens(): string[] {
    return (this._el._className || "").split(/\s+/).filter(Boolean);
  }
  private _set(tokens: string[]): void {
    this._el._className = [...new Set(tokens)].join(" ");
  }
  add(...names: string[]): void {
    this._set([...this._tokens(), ...names]);
  }
  remove(...names: string[]): void {
    const rem = new Set(names);
    this._set(this._tokens().filter((t) => !rem.has(t)));
  }
  toggle(name: string, force?: boolean): boolean {
    const has = this.contains(name);
    const next = force === undefined ? !has : Boolean(force);
    if (next) this.add(name);
    else this.remove(name);
    return next;
  }
  contains(name: string): boolean {
    return this._tokens().includes(name);
  }
}

class MiniNode {
  nodeType: number;
  parentElement: MiniElement | null = null;
  childNodes: MiniNode[] = [];
  constructor(nodeType: number) {
    this.nodeType = nodeType;
  }
  get textContent(): string {
    return this.childNodes.map((c) => c.textContent).join("");
  }
  set textContent(v: string | null | undefined) {
    this.childNodes =
      v === "" || v === null || v === undefined
        ? []
        : [new MiniText(String(v))];
  }
}

class MiniText extends MiniNode {
  private _text: string;
  constructor(text: string) {
    super(3);
    this._text = String(text);
  }
  override get textContent(): string {
    return this._text;
  }
  override set textContent(v: string) {
    this._text = String(v);
  }
}

class MiniFragment extends MiniNode {
  constructor() {
    super(11);
  }
  appendChild(child: MiniNode): MiniNode {
    if (child.nodeType === 11) {
      for (const c of child.childNodes) this.appendChild(c);
      child.childNodes = [];
      return child;
    }
    child.parentElement = null;
    this.childNodes.push(child);
    return child;
  }
  append(...nodes: Array<MiniNode | string>): void {
    for (const n of nodes) this.appendChild(typeof n === "string" ? new MiniText(n) : n);
  }
}

class MiniElement extends MiniNode {
  tagName: string;
  _className = "";
  classList: ClassList;
  private _attrs = new Map<string, string>();
  private _listeners = new Map<string, EventListener[]>();
  style: Record<string, string> = {};
  value = "";
  checked = false;
  disabled = false;
  title = "";
  type = "";
  placeholder = "";
  min = "";
  step = "";
  dataset: Record<string, string | undefined>;
  private _onFocus?: (el: MiniElement) => void;

  constructor(tagName: string, onFocus?: (el: MiniElement) => void) {
    super(1);
    this.tagName = String(tagName).toUpperCase();
    this.classList = new ClassList(this);
    this._onFocus = onFocus;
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
  get className(): string {
    return this._className;
  }
  set className(v: string) {
    this._className = String(v || "");
  }
  get children(): MiniElement[] {
    return this.childNodes.filter((c): c is MiniElement => c.nodeType === 1);
  }
  get firstElementChild(): MiniElement | null {
    return this.children[0] ?? null;
  }
  setAttribute(k: string, v: string): void {
    this._attrs.set(k, String(v));
  }
  getAttribute(k: string): string | null {
    return this._attrs.has(k) ? (this._attrs.get(k) ?? null) : null;
  }
  appendChild(child: MiniNode): MiniNode {
    if (child.nodeType === 11) {
      for (const c of [...child.childNodes]) this.appendChild(c);
      child.childNodes = [];
      return child;
    }
    child.parentElement = this;
    this.childNodes.push(child);
    return child;
  }
  append(...nodes: Array<MiniNode | string>): void {
    for (const n of nodes) {
      this.appendChild(typeof n === "string" ? new MiniText(n) : n);
    }
  }
  replaceChildren(...nodes: Array<MiniNode | string>): void {
    this.childNodes = [];
    this.append(...nodes);
  }
  addEventListener(type: string, fn: EventListener): void {
    if (!this._listeners.has(type)) this._listeners.set(type, []);
    this._listeners.get(type)!.push(fn);
  }
  removeEventListener(type: string, fn: EventListener): void {
    const list = this._listeners.get(type);
    if (!list) return;
    const idx = list.indexOf(fn);
    if (idx >= 0) list.splice(idx, 1);
  }
  dispatchEvent(event: string | Record<string, any>): void {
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
  click(): void {
    this.dispatchEvent({ type: "click", target: this, bubbles: true });
  }
  focus(): void {
    this._onFocus?.(this);
  }
  select(): void {}
  closest(sel: string): MiniElement | null {
    let cur: MiniElement | null = this;
    while (cur) {
      if (matchesSimpleSelector(cur, sel)) return cur;
      cur = cur.parentElement;
    }
    return null;
  }
  querySelectorAll(sel: string): MiniElement[] {
    const out: MiniElement[] = [];
    const walk = (node: MiniNode) => {
      for (const child of node.childNodes) {
        if (child.nodeType === 1) {
          const el = child as MiniElement;
          if (matchesSimpleSelector(el, sel)) out.push(el);
          walk(el);
        }
      }
    };
    walk(this);
    return out;
  }
  querySelector(sel: string): MiniElement | null {
    return this.querySelectorAll(sel)[0] ?? null;
  }
}

function createWebviewHarness(initialPersistedState: any = undefined) {
  let harnessFocusedEl: MiniElement | null = null;
  let persistedState: any = initialPersistedState;
  const posted: any[] = [];
  const docListeners = new Map<string, EventListener[]>();
  const winListeners = new Map<string, EventListener[]>();
  const rafQueue = new Map<number, (t: number) => void>();
  let nextRafId = 1;
  const timerQueue = new Map<number, () => void>();
  let nextTimerId = 1;

  const setFocused = (el: MiniElement) => {
    harnessFocusedEl = el;
  };

  const app = new MiniElement("div", setFocused);
  app.setAttribute("id", "app");

  const document = {
    createElement: (tag: string) => new MiniElement(tag, setFocused),
    createDocumentFragment: () => new MiniFragment(),
    createTextNode: (t: string) => new MiniText(t),
    getElementById: (id: string) => (id === "app" ? app : null),
    addEventListener: (type: string, fn: EventListener) => {
      if (!docListeners.has(type)) docListeners.set(type, []);
      docListeners.get(type)!.push(fn);
    },
    dispatchEvent: (ev: Record<string, any>) => {
      for (const fn of docListeners.get(ev.type) ?? []) {
        fn({ preventDefault() {}, stopPropagation() {}, ...ev });
      }
    },
  };

  const window = {
    addEventListener: (type: string, fn: EventListener) => {
      if (!winListeners.has(type)) winListeners.set(type, []);
      winListeners.get(type)!.push(fn);
    },
    requestAnimationFrame: (cb: (t: number) => void) => {
      const id = nextRafId++;
      rafQueue.set(id, cb);
      return id;
    },
    cancelAnimationFrame: (id: number) => {
      rafQueue.delete(id);
    },
    setTimeout: (cb: () => void) => {
      const id = nextTimerId++;
      timerQueue.set(id, cb);
      return id;
    },
    clearTimeout: (id: number) => {
      timerQueue.delete(id);
    },
  };

  const context = {
    document,
    window,
    CSS: { escape: (s: string) => String(s).replace(/[^a-zA-Z0-9_-]/g, "\\$&") },
    acquireVsCodeApi: () => ({
      postMessage: (msg: any) => posted.push(msg),
      getState: () => persistedState,
      setState: (next: any) => {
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
    getFocused: () => harnessFocusedEl,
    getPersisted: () => persistedState,
    send: (data: any) => {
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

function baseInit(overrides: Record<string, any> = {}) {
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
  const searchInput = h.app.querySelector(".search-input")!;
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

  const searchInput = h.app.querySelector(".search-input")!;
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

  const statusText = h.app.querySelector(".status-text")!.textContent;
  assert.match(statusText, /3 results in 2 sources/);
  assert.match(statusText, /12ms/);
  assert.equal(h.app.querySelectorAll(".match-row").length, 3);
  assert.equal(h.app.querySelectorAll(".table-header").length, 1);
});

test("updates banners live on setFolder and binaryStatusUpdated", () => {
  const h = createWebviewHarness();
  h.send(baseInit({ hasWorkspace: false }));
  assert.match(h.app.querySelector(".banner")!.textContent, /No folder open/);

  h.send({ type: "setFolder", folder: "/mnt/data" });
  assert.equal(h.app.querySelector(".banner")!.classList.contains("hidden"), true);

  h.send({
    type: "binaryStatusUpdated",
    binaryAvailable: false,
    binaryInfo: "dripgrep binary not found",
  });
  assert.match(h.app.querySelector(".banner")!.textContent, /not found/);

  h.send({
    type: "binaryStatusUpdated",
    binaryAvailable: true,
    binaryInfo: "dripgrep 0.8.0",
  });
  assert.equal(h.app.querySelector(".banner")!.classList.contains("hidden"), true);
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
  const valuesPill = pills.find((p) => p.textContent === "Values")!;
  const metaPill = pills.find((p) => p.textContent === "Meta")!;
  assert.equal(valuesPill.getAttribute("aria-disabled"), "true");
  assert.equal(metaPill.getAttribute("aria-disabled"), "true");

  valuesPill.click();
  assert.match(h.app.querySelector(".empty-hint")!.textContent, /Live DBs do not search Values or Meta/);
});

test("handles Formats and SQL popouts ARIA, Escape focus restore, and matchWholeWord propagation", () => {
  const h = createWebviewHarness({
    pattern: "foo",
    matchWholeWord: true,
  });
  h.send(baseInit());

  // Formats popout open/Escape restore
  const formatsBtn = h.app.querySelector(".formats-btn")!;
  formatsBtn.click();
  assert.equal(formatsBtn.getAttribute("aria-expanded"), "true");
  h.document.dispatchEvent({ type: "keydown", key: "Escape" });
  assert.equal(formatsBtn.getAttribute("aria-expanded"), "false");
  assert.equal(h.getFocused(), formatsBtn);

  // Run search and open SQL popout
  const searchInput = h.app.querySelector(".search-input")!;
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

  const sqlTrigger = h.app.querySelector(".sql-popout-trigger")!;
  assert.ok(sqlTrigger);
  sqlTrigger.click();
  assert.equal(
    h.app.querySelector(".sql-popout-trigger")!.getAttribute("aria-expanded"),
    "true"
  );

  // Escape closes popout and restores focus to SQL trigger
  h.document.dispatchEvent({ type: "keydown", key: "Escape" });
  const restoredTrigger = h.app.querySelector(".sql-popout-trigger")!;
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
