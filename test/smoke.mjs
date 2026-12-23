/* dsh-model-organizer smoke test.
 *
 * The plugin is a browser bundle with no build step, so this runs it headlessly:
 * a stub React with real hook slots and a tiny resolver (child components are
 * invoked, so the DragList rows are part of the resolved tree), a stub DOM, and a
 * fake host that records settings mutations and credential writes. It proves the
 * three seat registrations still happen, the organizer page renders its three
 * states, and its controls actually write:
 *
 *   - the provider rail and the model list are drag-ordered (the rows ARE the drag
 *     surface; there is no inline grip any more),
 *   - built-in routes are listed as read-only rows that hand the Models row back,
 *   - a model row is one line (dot + name + chips, no inline inputs, no footer Save), and
 *     a click opens the portaled details dialog,
 *   - the details dialog's Save writes models[] through ONE settings mutation, and an
 *     empty model id is refused on the dialog before any write,
 *   - the fetch picker adopts candidates through that same single write,
 *   - Base URL and protocol write their own fields,
 *   - the API key is written through the credentials service, never read back,
 *   - the footer panel keeps its header (and the way back) with < 2 providers.
 *
 *   node test/smoke.mjs        # or npm test
 *
 * Exit code is non-zero on the first failed expectation.
 */
import fs from "node:fs";
import { fileURLToPath } from "node:url";

/* --------------------------- stub React --------------------------- */
const noop = () => {};
function createElement(type, props, ...children) {
  const p = Object.assign({}, props);
  if (children.length === 1) p.children = children[0];
  else if (children.length > 1) p.children = children;
  return { type, props: p, __el: true };
}
const hookSlots = new Map();      // path -> hook slots
const hookCursor = new Map();     // path -> next hook index (reset per render)
const effectSlots = new Map();    // path#index -> deps
const cleanups = [];

function slot(path, index, init) {
  const key = path + "#" + index;
  if (!hookSlots.has(key)) hookSlots.set(key, init());
  return hookSlots.get(key);
}
function runEffect(path, index, fn, deps) {
  const key = path + "#" + index;
  const previous = effectSlots.get(key);
  if (previous !== undefined) {
    if (deps === undefined) return;
    if (deps.length === previous.length && deps.every((value, at) => Object.is(value, previous[at]))) return;
  }
  effectSlots.set(key, deps === undefined ? null : deps);
  const cleanup = fn();
  if (typeof cleanup === "function") cleanups.push(cleanup);
}
let hookPath = "";
function hookIndex() { return hookCursor.get(hookPath) ?? 0; }
function bumpIndex() { hookCursor.set(hookPath, hookIndex() + 1); }
function withHooks(path, render) {
  hookCursor.set(path, 0);
  hookPath = path;
  return render();
}

const React = {
  createElement,
  Fragment: "Fragment",
  Component: class { constructor(props) { this.props = props; } setState() {} },
  useState(init) {
    const index = hookIndex(); bumpIndex();
    const owner = hookPath;   // the setter belongs to the component that asked for it
    const set = (value) => {
      const key = owner + "#" + index;
      hookSlots.set(key, typeof value === "function" ? value(hookSlots.get(key)) : value);
    };
    return [slot(owner, index, () => (typeof init === "function" ? init() : init)), set];
  },
  useRef(init) {
    const index = hookIndex(); bumpIndex();
    return slot(hookPath, index, () => ({ current: init === undefined ? null : init }));
  },
  useMemo(fn) { bumpIndex(); return fn(); },
  useCallback(fn) { bumpIndex(); return fn; },
  useEffect(fn, deps) { const index = hookIndex(); bumpIndex(); runEffect(hookPath, index, fn, deps); },
  useLayoutEffect(fn, deps) { const index = hookIndex(); bumpIndex(); runEffect(hookPath, index, fn, deps); },
  useSyncExternalStore(sub, get) { bumpIndex(); return get(); }
};

/* ----------------------------- stub DOM ---------------------------- */
function el(tag) {
  return {
    tagName: tag, children: [], style: {}, dataset: {}, hidden: false,
    setAttribute(k, v) { this[k] = v; },
    getAttribute(k) { return this[k]; },
    appendChild(child) { this.children.push(child); return child; },
    querySelector() { return null; },
    querySelectorAll() { return []; },
    addEventListener() {}, removeEventListener() {},
    getBoundingClientRect() { return { left: 0, top: 0, width: 0, height: 0 }; }
  };
}
const store = new Map();
/* A resolved shipped stylesheet: the plugin's class resolution walks selectorText, so
   these four anchors + the optionCopy validation are what make it take the branch a
   real browser takes (shipped classes, no inline row styles). */
const SHEET_PREFIX = "wq12jW";
const sheetSelectors = ["triggerEffort", "optionCopy", "chevronOpen", "cellValue", "searchRow", "cell", "option", "modelName", "check"]
  .map((suffix) => "." + SHEET_PREFIX + "_" + suffix);
const fakeDocument = {
  body: el("body"), head: el("head"), createElement: el,
  querySelector: () => null, querySelectorAll: () => [], getElementById: () => null,
  styleSheets: [{ cssRules: sheetSelectors.map((selectorText) => ({ selectorText })) }],
  addEventListener() {}, removeEventListener() {}
};
const fakeWindow = {
  innerWidth: 1200, innerHeight: 800, __ModuleLoader__: null,
  addEventListener() {}, removeEventListener() {},
  localStorage: {
    getItem: (key) => (store.has(key) ? store.get(key) : null),
    setItem: (key, value) => { store.set(key, String(value)); },
    removeItem: (key) => { store.delete(key); }
  }
};
globalThis.window = fakeWindow;
globalThis.document = fakeDocument;
/* Browser odds and ends the panel touches (it measures and mirrors its own DOM). */
globalThis.requestAnimationFrame = (fn) => setTimeout(() => fn(Date.now()), 0);
globalThis.cancelAnimationFrame = (id) => clearTimeout(id);
globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
/* Fired by hand in the tests: the settings nav does not exist until the panel opens, so
   the plugin's watcher is what keeps the spare row hidden. */
const observers = [];
globalThis.MutationObserver = class {
  constructor(cb) { this.cb = cb; this.disconnected = false; observers.push(this); }
  observe() {}
  disconnect() { this.disconnected = true; }
};
globalThis.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
globalThis.getComputedStyle = () => ({ getPropertyValue: () => "" });

/* ------------------------- load the bundle ------------------------- */
const entry = fileURLToPath(new URL("../lib/client.js", import.meta.url));
let factory = null;
fakeWindow.__ModuleLoader__ = { load(spec) { factory = spec.factory; } };
new Function(fs.readFileSync(entry, "utf8"))();
/* The app registers this module in its loader table; the plugin reaches the shipped icon
   kit through it, exactly like the official pages do. The stub keeps the icon identity on
   the component so assertions can tell which glyph a button asked for. */
const iconStub = (id) => {
  const IconStub = function IconStub(props) {
    return React.createElement("svg", { "data-icon": id, width: props && props.size, height: props && props.size });
  };
  IconStub.__dshIcon = id;
  return IconStub;
};
const primitivesStub = {
  IconTrashOutlineRegular: iconStub("trash"),
  IconPlayOutlineRegular: iconStub("play"),
  IconLinkOutlineRegular: iconStub("link"),
  IconLoadingOutlineRegular: iconStub("loading"),
  IconCheckOutlineRegular: iconStub("check"),
  IconWarningTriangleOutlineRegular: iconStub("warn"),
  IconCloseOutlineRegular: iconStub("close")
};
const plugin = factory((name) => {
  if (name === "react") return React;
  if (name === "react-dom") return { createPortal: (node) => node };
  if (name === "@deepseek-ai/dsh-client-ui-primitives") return primitivesStub;
  throw new Error("module not available in this harness: " + name);
});

/* ---------------------------- fake host ---------------------------- */
let officialPriority = 0;   /* the shipped entry sits at 0 in this harness by default */
let snapshot;
const registrations = [];
const dictionaries = {};
const mutations = [];
const credentialWrites = [];
const credentialClears = [];
/* Reasoning-repair fixtures: sessions pin their selection through the modelSelection
   projection, exactly like the shipped composer reads it. */
const pinnedSelections = new Map();
const mainViewSessions = new Set();
const selectModelCalls = [];
const sessionListListeners = new Set();
const remoteEventHandlers = new Map();
const modelCatalog = { groups: [] };
const discovered = [];
const directory = { describe: async (refs) => ({ ok: true, value: Object.fromEntries(refs.map((ref) => [ref, { configured: ref === "GATEWAYA_API_KEY", writable: true }])) }) };
const storeFace = { subscribe: () => () => {}, getSnapshot: () => snapshot, ensure() {} };
const scope = {
  slots: {
    inject(name, cb) { return cb(); },
    register(opts, comp) { registrations.push({ opts, comp }); return () => {}; },
    /* The raw view (what the nav reads): both the shipped row and, while the takeover is
       off, our additive one. The winner per cell is what entriesOfSlot reports. */
    entries: () => [
      { options: { id: "general", order: 0, label: () => "通用设置" } },
      { options: { id: "models", order: 10, priority: officialPriority, label: () => "模型" } },
      { options: { id: "model-organizer", order: 11, label: () => "模型管理页" } },
      { options: { id: "plugins", order: 15, label: () => "内置插件" } }
    ],
    /* The shipped shell reads its nav rows from here; the plugin resolves the target's
       label through it so the switch matches in any language. */
    entriesOfSlot: (name) => (name === "settings.section" ? [{ options: { id: "models", order: 10, label: () => "模型" } }] : []),
    spec: () => undefined, getVersion: () => 1, subscribe: () => () => {}
  },
  configForms: { describe: () => storeFace },
  settingsScope: { describe: () => storeFace },
  remote: {
    /* The repair path: capability lookup + the official selection write. */
    $on: (event, handler) => {
      if (!remoteEventHandlers.has(event)) remoteEventHandlers.set(event, new Set());
      remoteEventHandlers.get(event).add(handler);
      return () => { const set = remoteEventHandlers.get(event); if (set) set.delete(handler); };
    },
    session: {
      modelCatalog: async () => ({ ok: true, value: modelCatalog }),
      selectModel: async (request) => {
        selectModelCalls.push(request);
        pinnedSelections.set(request.sessionId, Object.assign(
          { provider: request.provider, model: request.model },
          request.reasoningEffort === undefined ? {} : { reasoningEffort: request.reasoningEffort }
        ));
        return { ok: true, value: {} };
      }
    },
    /* The plugin wraps the namespace in its own mutate(ops, revision) face, so the
       host call is (namespace, ops, revision) — record it the same way. */
    settings: { mutate: async (ns, ops, revision) => { mutations.push({ ns, ops, revision }); return { ok: true }; } },
    credentials: {
      describe: directory.describe,
      set: async (ref, value) => { credentialWrites.push({ ref, value }); return { ok: true }; },
      unset: async (ref) => { credentialClears.push(ref); return { ok: true }; }
    },
    llm: {
      /* The shipped discovery face: catalog routes answer from the installed catalog,
         gateways over the wire; this fake returns one model the draft already holds and
         one it does not. */
      discoverModels: async (ns, request) => {
        discovered.push({ ns, request });
        return {
          ok: true,
          value: [
            { id: "DeepSeek-V4-Flash", contextWindow: 1000000, maxTokens: 384000, inputModalities: ["text", "image"] },
            { id: "brand-new-from-host", contextWindow: 128000, inputModalities: ["text", "image"] }
          ]
        };
      },
      listConfigurableProviders: async () => ({
        ok: true,
        value: [
          /* No settingsPath: a route the shipped catalog owns. The rail must list it
             read-only, because this page could never edit its settings. */
          { provider: "deepseek-official", displayName: "DeepSeek 官方", settingsNs: "llm-deepseek", settingsPath: [], declared: true },
          { provider: "deepseek-account", displayName: "DeepSeek 账户", settingsNs: "", settingsPath: [], declared: true },
          { provider: "gatewayA", displayName: "gatewayA", settingsNs: "llm-pi-ai", settingsPath: ["providers", "gatewayA"], declared: true },
          { provider: "presetA", displayName: "预设 A", settingsNs: "llm-pi-ai", settingsPath: ["providers", "presetA"], declared: false },
          /* Declared by the shipped catalog, not configured yet: the third-party preset. */
          { provider: "presetB", displayName: "Preset B", settingsNs: "llm-pi-ai", settingsPath: ["providers", "presetB"], declared: false, defaultBaseURL: "https://catalog.example.com/v1" }
        ]
      })
    }
  },
  modelDirectories: { directoryFor: () => ({ store: scope.settingsScope.describe(), load: async () => {}, select: async () => ({ ok: true }) }) },
  sessions: {
    subagentAddress: () => undefined,
    /* The client Session service: `list` feeds the repair sweep, `binding` exposes the
       modelSelection projection, `retainInfo` distinguishes the visible conversation. */
    list: {
      getSnapshot: () => ({
        phase: "ready",
        ids: [...pinnedSelections.keys()],
        byId: Object.fromEntries([...pinnedSelections.keys()].map((id) => [id, { id }]))
      }),
      subscribe: (fn) => { sessionListListeners.add(fn); return () => sessionListListeners.delete(fn); }
    },
    binding: (id) => ({
      session: { projections: { faceOf: () => ({ getSnapshot: () => ({ next: pinnedSelections.get(id) }) }) } }
    }),
    retainInfo: (id) => ({ getSnapshot: () => ({ retainedBy: { mainView: mainViewSessions.has(id) ? 1 : 0 } }) })
  },
  logger: { warn: () => {}, info: () => {} }
};
const bind = (ns) => (key, params) => {
  const dict = dictionaries[ns] || {};
  let text = dict[key] === undefined ? key : dict[key];
  if (params) for (const name in params) text = text.replace("{" + name + "}", String(params[name]));
  return text;
};
const ctx = {
  effect(fn) { const dispose = fn(); return typeof dispose === "function" ? dispose : () => {}; },
  inject(names, cb) { cb(scope); },
  locale: { register(ns, dicts) { dictionaries[ns] = dicts.zh; return () => {}; }, bind, getSnapshot: () => ({ revision: 1 }) },
  logger: { warn: () => {}, info: () => {} }
};
plugin.apply(ctx);

/* ------------------------- tiny tree resolver ---------------------- */
function resolve(node, path) {
  if (node === null || node === undefined || typeof node !== "object") return node;
  if (Array.isArray(node)) return node.map((child, at) => resolve(child, path + ":" + at));
  if (!node.__el) return node;
  const children = node.props ? node.props.children : undefined;
  if (typeof node.type === "function") {
    /* Class components (the plugin's PanelBoundary) cannot be called as functions. */
    const isClass = typeof node.type.prototype === "object" && node.type.prototype !== null && typeof node.type.prototype.render === "function";
    const rendered = isClass
      ? new node.type(node.props || {}).render()
      : withHooks(path, () => node.type(node.props || {}));
    return resolve(rendered, path + "/");
  }
  const next = Object.assign({}, node.props);
  if (children !== undefined) next.children = resolve(children, path + "/c");
  return { __el: true, type: node.type, props: next };
}
function flattenText(node, out = []) {
  if (node === null || node === undefined || node === false || node === true) return out;
  if (typeof node === "string" || typeof node === "number") { out.push(String(node)); return out; }
  if (Array.isArray(node)) { node.forEach((child) => flattenText(child, out)); return out; }
  if (node.__el) flattenText(node.props ? node.props.children : null, out);
  return out;
}
function collect(node, predicate, out = []) {
  if (node === null || node === undefined || node === false) return out;
  if (Array.isArray(node)) { node.forEach((child) => collect(child, predicate, out)); return out; }
  if (node.__el) {
    if (predicate(node)) out.push(node);
    collect(node.props ? node.props.children : null, predicate, out);
  }
  return out;
}
const byAttr = (value) => (node) => node.props && node.props["data-mo"] === value;
function parentOf(node, predicate, current = null) {
  if (node === null || node === undefined || node === false) return undefined;
  if (Array.isArray(node)) {
    for (const child of node) { const hit = parentOf(child, predicate, current); if (hit !== undefined) return hit; }
    return undefined;
  }
  if (!node.__el) return undefined;
  if (predicate(node)) return current;
  const children = node.props ? node.props.children : null;
  return parentOf(children, predicate, node);
}

/* --------------------------- render helpers ------------------------ */
const section = () => registrations.filter((row) => row.opts.name === "settings.section").pop();
function render(overrides) {
  const props = Object.assign({ close: () => {} }, section().opts.inject(), overrides || {});
  const guarded = section().comp(props);
  return resolve(guarded.props.children, "page");
}
const tick = () => new Promise((done) => setTimeout(done, 0));

/* ------------------------------ fixtures --------------------------- */
const providerA = {
  displayName: "示例网关 A", baseURL: "https://gatewayA.example.com/v1", api: "openai-completions", apiKeyEnv: "GATEWAYA_API_KEY",
  models: [
    { id: "DeepSeek-V4-Flash", contextWindow: 1000000, maxTokens: 384000, input: ["text", "image"], reasoningEfforts: { off: null, high: "high" } },
    { id: "glm-4.6", contextWindow: 200000, input: ["text"] }
  ]
};
const providerB = { displayName: "示例网关 B", baseURL: "https://gatewayB.example.com/v1", api: "openai-completions", models: [] };

/* ------------------------------ checks ----------------------------- */
const failures = [];
const expect = (condition, message) => { if (!condition) failures.push(message); };

const names = registrations.map((row) => row.opts.name).sort();
expect(registrations.length === 4, "expected 3 seat registrations + the bundle config slot, got " + names.join(","));
for (const name of ["conversation.input.model", "settings.models.footer", "settings.section", "plugins.bundle.config"]) {
  expect(names.indexOf(name) !== -1, "seat is no longer registered: " + name);
}
/* Takeover is ON by default, and that is a REGISTRATION decision: the section entry uses
   the shipped id at a lower priority, which is what makes our component the winner for
   that cell. The shipped entry stays registered underneath. */
expect(section().opts.id === "models", "by default the section shadows the shipped id, got " + section().opts.id);
expect(section().opts.order === 10, "the shadow sits where the shipped page sits");
expect(section().opts.priority === -1, "a lower priority is what wins the cell");
expect(section().opts.label() === "模型管理页", "our label is the handle for hiding the spare nav cell, got " + String(section().opts.label()));

/* state: loading / empty / populated */
snapshot = undefined;
let tree = render();
expect(flattenText(tree).join(" ").indexOf("正在读取配置") !== -1, "loading state must render");

snapshot = { view: { writable: true, revision: 4, namespaces: [] } };
tree = render();
expect(flattenText(tree).join(" ").indexOf("还没有配置任何供应商") !== -1, "empty state must render");

const providerC = { displayName: "预设 A", baseURL: "https://catalog-a.example.com/api/paas/v4", api: "openai-completions", apiKeyEnv: "ZHIPU_API_KEY", models: [{ id: "glm-4.5", contextWindow: 128000, input: ["text"] }] };
snapshot = { view: { writable: true, revision: 4, namespaces: [
    { ns: "llm-pi-ai", revision: 4, user: null, value: { providers: { gatewayA: providerA, gatewayB: providerB, presetA: providerC } } },
    { ns: "llm-deepseek", revision: 4, value: { baseURL: "https://api.deepseek.com/anthropic", apiKeyEnv: "DEEPSEEK_API_KEY", models: [
      { id: "deepseek-flash", name: "DeepSeek-Flash", contextWindow: 1048576, maxTokens: 131072, inputModalities: ["text", "image"], systemPromptUpdate: "in-history", imagePixelBudget: "low", imageTargetBytes: 204800 },
      { id: "deepseek-v4-pro", name: "DeepSeek-Pro", contextWindow: 1048576, inputModalities: ["text"] }
    ] } }
  ] } };
store.set("dsh-model-organizer.providerOrder", JSON.stringify(["gatewayA", "gatewayB", "presetA"]));
/* No unmount simulation here: running the collected effect cleanups would flip the
   page's own liveness flags and the directory answer would be dropped. */
tree = render();
await tick();          // the provider directory answers on a microtask
tree = render();
let text = flattenText(tree).join(" ");
expect(text.indexOf("示例网关") !== -1, "provider rail must list the provider");
/* The capacities ride the row's own chip line now; the dialog below is where they are
   edited. Nothing inline spells them any more. */
const modelRowText = collect(tree, byAttr("page-model")).map((row) => flattenText(row).join(" "));
expect(modelRowText.some((line) => line.indexOf("1M") !== -1 && line.indexOf("↑384K") !== -1 && line.indexOf("图片") !== -1),
  "the first model row must spell context, max tokens and vision, got " + JSON.stringify(modelRowText));
expect(modelRowText.some((line) => line.indexOf("200K") !== -1), "the second model row must spell its context window");
expect(text.indexOf("Chat Completions") !== -1, "protocol must be spelled");
expect(text.indexOf("已配置") !== -1, "key status must render after describe resolves");

/* drag affordances: rail rows carry the HTML5 drag handlers, and the list keeps the
   shipped grab-cursor class the panel already relies on. */
const railRows = collect(tree, byAttr("page-provider"));
const officialRows = railRows.filter((row) => row.props["data-mo-official"] === "true");
const editableRows = railRows.filter((row) => row.props["data-mo-official"] !== "true");
expect(editableRows.length === 3, "rail must render one editable row per provider, got " + editableRows.length);
expect(officialRows.length === 2, "both namespace-level routes must render as official rows, got " + officialRows.length);

/* The API-key route carries a settings namespace and is editable here; the account
   route has none and keeps the one-click handoff. Neither is draggable. */
const apiOfficialRow = officialRows.find((row) => row.props["data-mo-id"] === "deepseek-official");
const accountOfficialRow = officialRows.find((row) => row.props["data-mo-id"] === "deepseek-account");
expect(apiOfficialRow !== undefined && accountOfficialRow !== undefined, "both built-in rows must render");
expect(apiOfficialRow.props["data-mo-editable"] === "true", "the API-key route must be marked editable");
expect(accountOfficialRow.props["data-mo-editable"] === "false", "the account route must stay read-only");
expect(collect(accountOfficialRow, (node) => node.type === "input").length === 0,
  "the read-only account row must not hold an input");
expect(apiOfficialRow.props.draggable !== true && typeof apiOfficialRow.props.onDragStart !== "function",
  "a built-in route must not be draggable: its order is the shipped one");
expect(String(accountOfficialRow.props.title).indexOf("官方模型页") !== -1,
  "the account row must say where it is edited");
/* The rows no longer draw a badge or a trailing arrow: they show the model count
   like every third-party provider. The badge lives in the detail header. */
const arrowSpans = (row) => collect(row, (node) => node.type === "span" && (node.props.children === "›" || node.props.children === "↗"));
expect(arrowSpans(apiOfficialRow).length === 0 && arrowSpans(accountOfficialRow).length === 0,
  "official rows must not carry the old trailing arrow glyph");
expect(collect(apiOfficialRow, byAttr("official-open")).length === 0
  && collect(accountOfficialRow, byAttr("official-open")).length === 0,
  "the handoff button must not live in the rail rows any more");
const apiStyle = JSON.stringify(apiOfficialRow.props.style);
const accountStyle = JSON.stringify(accountOfficialRow.props.style);
expect(flattenText(apiOfficialRow).join(" ").indexOf("2 个模型") !== -1
  && flattenText(accountOfficialRow).join(" ").indexOf("个模型") !== -1,
  "both official rows must show a model count");
const takeoverCalls = [];
let officialTree = render({ setTakeover: function (on) { takeoverCalls.push(on); } });
const clickedApi = collect(officialTree, (node) => node.props && node.props["data-mo"] === "page-provider" && node.props["data-mo-id"] === "deepseek-official")[0];
clickedApi.props.onClick();
expect(takeoverCalls.length === 0, "an editable built-in route must not hand the row back");
officialTree = render();
const apiRowAfter = collect(officialTree, (node) => node.props && node.props["data-mo"] === "page-provider" && node.props["data-mo-id"] === "deepseek-official")[0];
const apiActive = apiRowAfter.props.style || {};
const apiBase = JSON.parse(apiStyle || "null") || {};
expect(String(apiActive.boxShadow).indexOf("inset 2px 0 0") !== -1,
  "the selected API-key row must show the shipped left indicator");
expect(apiActive.color === apiBase.color && apiActive.opacity === apiBase.opacity,
  "selecting the API-key row must not change its font style");
expect(collect(officialTree, byAttr("official-detail")).length === 1, "clicking it must render the namespace editor");
expect(collect(officialTree, byAttr("official-base-url")).length === 1 && collect(officialTree, byAttr("official-model")).length === 2,
  "the namespace editor must show the endpoint and the stored models");
officialTree = render({ setTakeover: function (on) { takeoverCalls.push(on); } });
const apiDetailBadge = collect(collect(officialTree, byAttr("official-detail"))[0], byAttr("official-open"))[0];
expect(apiDetailBadge !== undefined, "the API-key detail header needs the Official handoff button");
apiDetailBadge.props.onClick({ stopPropagation() {} });
expect(takeoverCalls.length === 1 && takeoverCalls[0] === false, "the API-key badge must hand the cell back");

/* the account row selects and explains; its detail badge is what hands the cell back */
officialTree = render({ setTakeover: function (on) { takeoverCalls.push(on); } });
const clickedAccount = collect(officialTree, (node) => node.props && node.props["data-mo"] === "page-provider" && node.props["data-mo-id"] === "deepseek-account")[0];
clickedAccount.props.onClick();
expect(takeoverCalls.length === 1, "the account row itself must select, not navigate");
officialTree = render();
const accountRowAfter = collect(officialTree, (node) => node.props && node.props["data-mo"] === "page-provider" && node.props["data-mo-id"] === "deepseek-account")[0];
const accountActive = accountRowAfter.props.style || {};
const accountBase = JSON.parse(accountStyle || "null") || {};
expect(String(accountActive.boxShadow).indexOf("inset 2px 0 0") !== -1,
  "the selected account row must show the shipped left indicator");
expect(accountActive.color === accountBase.color && accountActive.opacity === accountBase.opacity,
  "selecting the account row must not change its read-only font style");
expect(collect(officialTree, byAttr("official-account-detail")).length === 1,
  "the account row must render its read-only hint pane");
expect(flattenText(officialTree).join(" ").indexOf("账户登录态") !== -1,
  "the account pane must explain why it is read-only");
const accountBadge = collect(collect(officialTree, byAttr("official-account-detail"))[0], byAttr("official-open"))[0];
expect(accountBadge !== undefined, "the account detail header needs the Official handoff button");
officialTree = render({ setTakeover: function (on) { takeoverCalls.push(on); } });
const accountBadge2 = collect(collect(officialTree, byAttr("official-account-detail"))[0], byAttr("official-open"))[0];
accountBadge2.props.onClick({ stopPropagation() {} });
expect(takeoverCalls.length === 2 && takeoverCalls[1] === false,
  "clicking the account badge must hand the cell back (setTakeover(false)), got " + JSON.stringify(takeoverCalls));

/* Back to a pi-ai route for the rest of the page checks. */

/* ---- editing a built-in (namespace-level) route ---------------------------
   The API-key route exposes its own settings namespace, so this page writes
   endpoint/key/models at the namespace root; the account route has no namespace and
   keeps the shipped handoff (asserted above). */
{
  const officialSnapshot = snapshot;
  tree = render();
  const openOfficial = collect(tree, (node) => node.props && node.props["data-mo"] === "page-provider" && node.props["data-mo-id"] === "deepseek-official")[0];
  openOfficial.props.onClick();
  tree = render();

  /* endpoint: namespace root, not providers/<route>/baseURL */
  const beforeBase = mutations.length;
  const base = collect(tree, byAttr("official-base-url"))[0];
  expect(base !== undefined && base.props.value === "https://api.deepseek.com/anthropic",
    "the namespace editor must load the stored endpoint");
  base.props.onChange({ target: { value: "https://proxy.example.com/anthropic" } });
  tree = render();
  collect(tree, byAttr("official-base-url"))[0].props.onBlur();
  tree = render();
  expect(collect(tree, byAttr("page-model-test"))[0].props.disabled === true,
    "the per-model test must wait while the namespace save is in flight");
  await tick();
  tree = render();
  const baseWrite = mutations[mutations.length - 1];
  expect(mutations.length === beforeBase + 1 && baseWrite.ns === "llm-deepseek"
    && baseWrite.ops.length === 1 && baseWrite.ops[0].op === "set"
    && baseWrite.ops[0].path.join("/") === "baseURL"
    && baseWrite.ops[0].value === "https://proxy.example.com/anthropic",
    "the endpoint must be written at the namespace root: " + JSON.stringify(baseWrite));

  /* key: the namespace's apiKeyEnv (default DEEPSEEK_API_KEY), credentials only */
  tree = render();
  collect(tree, byAttr("official-api-key"))[0].props.onChange({ target: { value: "sk-official-1" } });
  tree = render();
  const writesBeforeKey = credentialWrites.length;
  collect(tree, byAttr("official-key-save"))[0].props.onClick();
  await tick();
  expect(credentialWrites.length === writesBeforeKey + 1
    && credentialWrites[credentialWrites.length - 1].ref === "DEEPSEEK_API_KEY"
    && credentialWrites[credentialWrites.length - 1].value === "sk-official-1",
    "the built-in key must go to the namespace's credential reference: " + JSON.stringify(credentialWrites.slice(-1)));

  /* add a model: the wire shape is inputModalities, and existing rows are preserved */
  tree = render();
  const beforeAdd = mutations.length;
  collect(tree, byAttr("official-model-add"))[0].props.onClick();
  tree = render();
  expect(collect(tree, byAttr("official-model-dialog")).length === 1, "adding a built-in model must open its dialog");
  collect(tree, byAttr("official-model-id"))[0].props.onChange({ target: { value: "deepseek-new" } });
  tree = render();
  collect(tree, byAttr("official-model-name"))[0].props.onChange({ target: { value: "DeepSeek-New" } });
  tree = render();
  collect(tree, byAttr("official-model-context"))[0].props.onChange({ target: { value: "64K" } });
  tree = render();
  collect(tree, byAttr("official-model-save"))[0].props.onClick();
  await tick();
  const addWrite = mutations[mutations.length - 1];
  expect(mutations.length === beforeAdd + 1 && addWrite.ns === "llm-deepseek"
    && addWrite.ops[0].op === "set" && addWrite.ops[0].path.join("/") === "models",
    "adding a model must set the namespace models array: " + JSON.stringify(addWrite));
  const added = addWrite.ops[0].value;
  expect(added.length === 3 && added.some((model) => model.id === "deepseek-new"
    && model.name === "DeepSeek-New" && model.contextWindow === 64000
    && model.inputModalities.join("+") === "text"),
    "the new row must be appended with its own fields: " + JSON.stringify(added));

  /* edit an existing row: fields this page does not show must survive the rewrite */
  tree = render();
  collect(tree, (node) => node.props && node.props["data-mo"] === "official-model" && node.props["data-mo-id"] === "deepseek-flash")[0].props.onClick();
  tree = render();
  const beforeEdit = mutations.length;
  collect(tree, byAttr("official-model-name"))[0].props.onChange({ target: { value: "DeepSeek-Flash-2" } });
  tree = render();
  const vision = collect(tree, byAttr("official-model-vision"))[0];
  vision.props.onChange({ target: { checked: false } });
  tree = render();
  collect(tree, byAttr("official-model-save"))[0].props.onClick();
  await tick();
  const editWrite = mutations[mutations.length - 1];
  const edited = editWrite.ops[0].value.filter((model) => model.id === "deepseek-flash")[0];
  expect(mutations.length === beforeEdit + 1 && edited !== undefined
    && edited.name === "DeepSeek-Flash-2" && edited.systemPromptUpdate === "in-history"
    && edited.inputModalities.join("+") === "text"
    && edited.contextWindow === 1048576 && edited.maxTokens === 131072
    && edited.imagePixelBudget === undefined && !("imageTargetBytes" in edited),
    "editing must preserve hidden fields/exact capacities and drop image limits when vision is turned off: " + JSON.stringify(edited));

  /* per-model test: the host half registers discovery for this namespace, so the
     button asks the official adapter to list its models (its own key check). */
  tree = render();
  const beforeTest = discovered.length;
  const officialTestButton = collect(tree, (node) => node.props && node.props["data-mo"] === "page-model-test" && node.props["data-mo-id"] === "deepseek-flash")[0];
  expect(officialTestButton !== undefined, "the built-in model row needs its test button");
  officialTestButton.props.onClick({ stopPropagation() {} });
  expect(discovered.length === beforeTest + 1
    && discovered[discovered.length - 1].ns === "llm-deepseek"
    && discovered[discovered.length - 1].request.provider === "deepseek-official"
    && discovered[discovered.length - 1].request.baseURL === undefined,
    "the built-in test must ask its own namespace, provider only: " + JSON.stringify(discovered.slice(-1)));
  await new Promise((done) => setTimeout(done, 500));

  /* delete a model: same namespace root, one row fewer */
  tree = render();
  const beforeDelete = mutations.length;
  collect(tree, (node) => node.props && node.props["data-mo"] === "official-model-delete" && node.props["data-mo-id"] === "deepseek-flash")[0].props.onClick({ stopPropagation() {} });
  await tick();
  const deleteWrite = mutations[mutations.length - 1];
  expect(mutations.length === beforeDelete + 1 && deleteWrite.ops[0].path.join("/") === "models"
    && deleteWrite.ops[0].value.every((model) => model.id !== "deepseek-flash"),
    "deleting must rewrite the models array without that row: " + JSON.stringify(deleteWrite));

  /* the handoff lives on the rail badge, not in the detail header */
  tree = render();
  const railBadge = collect(tree, (node) => node.props && node.props["data-mo"] === "official-open" && node.props["data-mo-id"] === "deepseek-official")[0];
  expect(railBadge !== undefined, "the namespace editor must keep the shipped-page handoff on its rail badge");

  /* The namespace can be absent (host without the settings service). The editor must
     not pretend a save could work: every control is disabled and the hint says why. */
  snapshot = { view: { writable: true, revision: 4, namespaces: [
    { ns: "llm-pi-ai", revision: 4, value: { providers: { gatewayA: providerA } } }
  ] } };
  tree = render();
  await tick();
  tree = render();
  collect(tree, (node) => node.props && node.props["data-mo"] === "page-provider" && node.props["data-mo-id"] === "deepseek-official")[0].props.onClick();
  tree = render();
  expect(collect(tree, byAttr("official-base-url"))[0].props.disabled === true,
    "a built-in route without its namespace must not accept edits");
  expect(flattenText(tree).join(" ").indexOf("没有可写的设置命名空间") !== -1,
    "the missing namespace must be explained on the pane");
  snapshot = officialSnapshot;
  tree = render();
  await tick();
  tree = render();

  /* Back to the pi-ai route for the blocks below. */
  tree = render();
  collect(tree, (node) => node.props && node.props["data-mo"] === "page-provider" && node.props["data-mo-id"] === "gatewayA")[0].props.onClick();
  tree = render();
}
tree = render();
collect(tree, (node) => node.props && node.props["data-mo"] === "page-provider" && node.props["data-mo-id"] === "gatewayA")[0].props.onClick();
tree = render();

const draggableRows = editableRows.filter((row) => row.props.draggable === true);
expect(draggableRows.length === 3, "every editable rail row must be draggable");
/* The regression that mattered: an inline cursor/background on a row beats the shipped
   :hover and the .dsh-mo-list .dsh-mo-head grab rule, so the panel's pointer feedback
   disappears. With a resolved sheet the rows must carry NO inline style at all. */
const inlineStyled = editableRows.filter((row) => row.props.style !== undefined);
expect(inlineStyled.length === 1, "only the current row may carry an inline marker (box-shadow), got " + inlineStyled.length);
expect(inlineStyled.every((row) => row.props.style.background === undefined && row.props.style.cursor === undefined),
  "row markers must not set an inline background or cursor");
expect(railRows.every((row) => typeof row.props.className === "string" && row.props.className.indexOf("dsh-mo-head") !== -1 && row.props.className.indexOf(SHEET_PREFIX + "_cell") !== -1),
  "rail rows must keep the shipped cell class together with dsh-mo-head");
expect(flattenText(tree).join(" ").indexOf("自定义供应商") !== -1, "hand-declared routes must group under 自定义供应商");
expect(flattenText(tree).join(" ").indexOf("官方目录") !== -1, "catalog routes must group under 官方目录");
expect(flattenText(tree).join(" ").indexOf("官方（内置）" ) !== -1, "built-in routes must group under 官方（内置）");
const railHandlers = editableRows.every((row) => typeof row.props.onDragStart === "function" && typeof row.props.onDrop === "function" && typeof row.props.onDragOver === "function");
expect(railHandlers, "editable rail rows must wire drag start/over/drop");
const grabLists = collect(tree, (node) => typeof node.props.className === "string" && node.props.className.split(/\s+/).indexOf("dsh-mo-list") !== -1);
expect(grabLists.length >= 2, "drag lists must keep the exact dsh-mo-list class (grab cursor / hover suppression), got " + grabLists.length);
/* A model row is ONE line now: the ROW is the drag surface (no inline grip) and it opens
   the details dialog. The inline editor and its footer Save are gone for good. */
expect(collect(tree, byAttr("page-model-handle")).length === 0, "the inline drag grip must be gone");
expect(collect(tree, byAttr("page-models-save")).length === 0, "the page footer must no longer carry a Save button");
for (const marker of ["page-model-id", "page-model-context", "page-model-max", "page-model-vision", "page-model-switch", "page-model-name"]) {
  expect(collect(tree, byAttr(marker)).length === 0, "the inline field must be gone: " + marker);
}
const modelRows = collect(tree, byAttr("page-model"));
expect(modelRows.length === 2, "one row per model — no inline editor and no duplicated list, got " + modelRows.length);
expect(modelRows.every((row) => row.props.role === "button" && row.props.draggable === true),
  "each model row must be a clickable, draggable button");
expect(modelRows.every((row) => typeof row.props.className === "string" && row.props.className.indexOf("dsh-mo-head") !== -1 && row.props.className.indexOf(SHEET_PREFIX + "_cell") !== -1),
  "model rows must keep the shipped cell class together with dsh-mo-head");
expect(modelRows.every((row) => row.props.style === undefined), "an enabled model row must not inline a background that would beat the hover rule");
expect(modelRows.every((row) => typeof row.props.onDragStart === "function" && typeof row.props.onDrop === "function" && typeof row.props.onDragOver === "function"),
  "each model row must wire drag start/over/drop");
expect(modelRows.every((row) => Array.isArray(row.props.children) && row.props.children.length === 4),
  "each model row must be one line: dot, name, chips, actions");
expect(modelRows.every((row) => collect(row, byAttr("page-model-test")).length === 1 && collect(row, byAttr("page-model-delete")).length === 1),
  "each model row must carry a test button and a delete button");
expect(modelRows.every((row) => collect(row, (node) => node.type === "input").length === 0),
  "no input may live inside a model row");
const rowDots = collect(tree, byAttr("page-model-dot"));
expect(rowDots.length === 2 && rowDots.every((dot) => dot.props["data-mo-on"] === "true"),
  "each model row needs its enable dot, on by default, got " + JSON.stringify(rowDots.map((dot) => dot.props["data-mo-on"])));
const baseField = parentOf(tree, byAttr("page-base-url"));
expect(baseField !== undefined && baseField.props.style.flexDirection === "column", "detail fields must stack label above control");
const injected = fakeDocument.head.children.map((node) => node.textContent || "").join("\n");
expect(injected.indexOf(".dsh-mo-pagerow") === -1 && injected.indexOf(".dsh-mo-grip") === -1,
  "retired inline-editor classes must not stay in the injected sheet");
for (const rule of [".dsh-mo-list .dsh-mo-head{cursor:grab;}", ".dsh-mo-head:hover{", ".dsh-mo-list{display:flex;flex-direction:column;gap:2px;margin-top:2px;}"]) {
  expect(injected.indexOf(rule) !== -1, "the injected sheet must keep " + rule);
}
for (const rule of [
  ".dsh-mo-select option{background-color:#1f1f22;color:#ececf0;}",
  ".dsh-mo-select optgroup{background-color:#1f1f22;color:#ececf0;}",
  "body:not([data-ds-dark-theme]) .dsh-mo-select option{background-color:#fff;color:#1c1c1e;}",
  "body:not([data-ds-dark-theme]) .dsh-mo-select optgroup{background-color:#fff;color:#1c1c1e;}"
]) {
  expect(injected.indexOf(rule) !== -1, "the native select needs explicit dark and light option colours: " + rule);
}

/* Hover is a sheet concern here: the resting paint is inline, so these rules are the
   only place the pointer state can live. Every button surface — the page, each dialog
   and the footer panel — must be in the scope, and the paint must be allowed to outrank
   the inline resting style (otherwise the rule silently does nothing). */
const hoverScope = ':where([data-mo="page"] button,[data-mo="panel"] button,'
  + '[data-mo="fetch-dialog"] button,[data-mo="add-dialog"] button,'
  + '[data-mo="model-dialog"] button,[data-mo="provider-delete-dialog"] button)';
expect(injected.indexOf(hoverScope + ":not([role='switch']):not(:disabled):hover{background:") !== -1,
  "every button in the page, its dialogs and the panel needs a hover background");
for (const marker of ["fetch-dialog", "add-dialog", "model-dialog", "provider-delete-dialog"]) {
  expect(hoverScope.indexOf('[data-mo="' + marker + '"] button') !== -1,
    "the hover scope must include the " + marker + " buttons");
}
expect(injected.indexOf("[data-mo='page-provider-delete']") !== -1
  && injected.indexOf("[data-mo='page-model-delete']") !== -1,
  "the two trash buttons need their own hover treatment");
expect(injected.indexOf(":where([data-mo='page-key-save']") !== -1
  && injected.indexOf("[data-mo='model-dialog-save']") !== -1,
  "primary actions must keep their accent fill on hover, not turn grey");
expect(injected.indexOf(":is([role='switch']):not(:disabled):hover{box-shadow:") !== -1,
  "a switch must hover with a ring instead of repainting its on/off fill");
expect(injected.indexOf(":not([role='switch'])") !== -1,
  "the generic hover rule must exclude switches, or hovering would fake a state change");
expect(injected.indexOf("!important") !== -1,
  "the hover paint must be able to outrank the inline resting paint");
expect(injected.indexOf("[data-mo='official-open']") !== -1,
  "the Official badge must get its own hover rule");

/* the switches: plugin-only visibility, stored next to the provider order */
const editableRailRows = () => collect(tree, byAttr("page-provider")).filter((row) => row.props["data-mo-official"] !== "true");
let providerSwitch = collect(tree, byAttr("page-provider-switch"))[0];
expect(providerSwitch !== undefined && providerSwitch.props.role === "switch", "the route header needs a switch");
expect(providerSwitch.props["aria-checked"] === "true", "a route starts enabled");
expect(String(providerSwitch.props.title).indexOf("DSH 配置原样保留") !== -1, "the switch must state that the config is untouched: " + String(providerSwitch.props.title));
/* The editable row's dot IS the plugin's enable state now (it used to mean "configured"). */
expect(editableRailRows().every((row) => {
  const dot = collect(row, byAttr("page-provider-dot"))[0];
  return dot !== undefined && dot.props["data-mo-on"] === "true";
}), "an enabled route's dot must carry data-mo-on=true");
providerSwitch.props.onClick({ stopPropagation: function () {} });
tree = render();
providerSwitch = collect(tree, byAttr("page-provider-switch"))[0];
expect(providerSwitch.props["aria-checked"] === "false", "clicking must turn the route off");
expect(JSON.parse(store.get("dsh-model-organizer.hiddenProviders") || "{}").gatewayA === true, "the off route must persist in the plugin's own store");
expect(editableRailRows().some((row) => row.props.style && row.props.style.opacity === 0.5), "a disabled route must be dimmed in the rail");
expect(editableRailRows().some((row) => {
  const dot = collect(row, byAttr("page-provider-dot"))[0];
  return dot !== undefined && dot.props["data-mo-on"] === "false";
}), "the disabled route's dot must flip to data-mo-on=false");
providerSwitch.props.onClick({ stopPropagation: function () {} });
tree = render();
expect(JSON.parse(store.get("dsh-model-organizer.hiddenProviders") || "{}").gatewayA === undefined, "clicking again must clear the route flag");
expect(editableRailRows().every((row) => row.props.style === undefined || row.props.style.opacity === undefined), "the rail must undim");

/* A click on a model row opens the details dialog (portaled to body, so it rides the
   same resolved tree the harness walks). Every field lives there now. */
const modelRow = collect(tree, byAttr("page-model")).filter((row) => row.props["data-mo-id"] === "DeepSeek-V4-Flash")[0];
expect(modelRow !== undefined, "the model row must be clickable");
modelRow.props.onClick();
tree = render();
const dialogNodes = [];
collect(tree, (node) => node.props && typeof node.props["data-mo"] === "string" && node.props["data-mo"].indexOf("model-dialog") === 0, dialogNodes);
const dialogMarkers = dialogNodes.map((node) => node.props["data-mo"]);
expect(dialogMarkers[0] === "model-dialog" && dialogMarkers[1] === "model-dialog-card",
  "the dialog container must wrap its card, got " + dialogMarkers.slice(0, 3).join(","));
for (const marker of ["model-dialog", "model-dialog-card", "model-dialog-close", "model-dialog-id", "model-dialog-name",
  "model-dialog-context", "model-dialog-max", "model-dialog-input", "model-dialog-input-option", "model-dialog-input-hint",
  "model-dialog-reasoning-option", "model-dialog-level", "model-dialog-level-value", "model-dialog-level-add", "model-dialog-level-remove",
  "model-dialog-switch", "model-dialog-delete", "model-dialog-cancel", "model-dialog-save"]) {
  expect(dialogMarkers.indexOf(marker) !== -1, "the details dialog must render " + marker);
}
expect(dialogMarkers.filter((marker) => marker === "model-dialog-reasoning-option").length === 3,
  "the reasoning control must offer exactly three modes");
expect(collect(tree, byAttr("model-dialog-reasoning-option")).map((node) => node.props["data-mo-id"]).join(",") === "inherit,none,custom",
  "the reasoning options must be inherit, none, custom");
expect(collect(tree, byAttr("model-dialog-id"))[0].props.value === "DeepSeek-V4-Flash", "the dialog must load the row's id");
expect(collect(tree, byAttr("model-dialog-name"))[0].props.value === "", "an unnamed model must open with an empty display name");
expect(collect(tree, byAttr("model-dialog-context"))[0].props.value === "1M", "the dialog must spell the context window");
expect(collect(tree, byAttr("model-dialog-max"))[0].props.value === "384K", "the dialog must spell the max tokens");
expect(collect(tree, byAttr("model-dialog-id"))[0].props.style.boxSizing === "border-box", "the dialog's controls must use border-box");
const inputOptions = collect(tree, byAttr("model-dialog-input-option"));
expect(inputOptions.length === 3 && inputOptions.map((node) => node.props["data-mo-id"]).join(",") === "inherit,text,image",
  "the input-modality control must offer inherit, text-only and text+image");
expect(inputOptions.filter((node) => node.props["aria-checked"] === "true").map((node) => node.props["data-mo-id"]).join(",") === "image",
  "the stored explicit image capability must select text+image");
expect(flattenText(collect(tree, byAttr("model-dialog-input-hint"))[0]).join(" ").indexOf("继承") !== -1,
  "the dialog must explain what Inherit means");
expect(collect(tree, byAttr("model-dialog-switch"))[0].props["data-mo-id"] === "DeepSeek-V4-Flash", "the dialog's enable switch belongs to its row");
expect(collect(tree, byAttr("model-dialog-delete")).length === 1, "editing an existing model offers delete");

/* The dialog's own enable switch rides the plugin's hidden list; the row dot follows. */
collect(tree, byAttr("model-dialog-switch"))[0].props.onClick({ stopPropagation: function () {} });
tree = render();
expect(JSON.parse(store.get("dsh-model-organizer.hiddenModels") || "{}")["gatewayA/DeepSeek-V4-Flash"] === true, "the off model must persist under provider/id");
expect(collect(tree, byAttr("page-model")).filter((row) => row.props["data-mo-id"] === "DeepSeek-V4-Flash").every((row) => row.props.style && row.props.style.opacity === 0.5),
  "a disabled model must be dimmed");
expect(collect(tree, byAttr("page-model-dot")).filter((dot) => dot.props["data-mo-on"] === "false").length === 1,
  "the disabled model's dot must flip to data-mo-on=false");
collect(tree, byAttr("model-dialog-switch"))[0].props.onClick({ stopPropagation: function () {} });
tree = render();
expect(JSON.parse(store.get("dsh-model-organizer.hiddenModels") || "{}")["gatewayA/DeepSeek-V4-Flash"] === undefined, "clicking again must clear the model flag");
expect(collect(tree, byAttr("page-model")).every((row) => row.props.style === undefined), "clicking again must undim the row");
expect(collect(tree, byAttr("model-dialog")).length === 1, "the dialog stays open while its switch is toggled");

/* 取消 changes nothing */
const beforeCancel = mutations.length;
collect(tree, byAttr("model-dialog-cancel"))[0].props.onClick();
tree = render();
expect(collect(tree, byAttr("model-dialog")).length === 0, "取消 must close the details dialog");
expect(mutations.length === beforeCancel, "取消 must not write");

/* Add model opens the (empty) details dialog in its new-model mode; Save is ONE mutate
   straight to the store — there is no page-level draft and no footer Save any more. */
await tick();
let addButton = collect(tree, byAttr("page-model-add"))[0];
expect(addButton !== undefined, "Add model button must exist");
addButton.props.onClick();
tree = render();
expect(collect(tree, byAttr("model-dialog")).length === 1, "Add model must open the details dialog");
expect(flattenText(collect(tree, byAttr("model-dialog-card"))[0]).join(" ").indexOf("添加模型") !== -1,
  "the new-model dialog must carry its own title");
expect(collect(tree, byAttr("model-dialog-id"))[0].props.value === "", "the new-model dialog must start empty");
expect(collect(tree, byAttr("model-dialog-input-option")).filter((node) => node.props["aria-checked"] === "true").map((node) => node.props["data-mo-id"]).join(",") === "inherit",
  "a brand-new model with no reported capabilities must start as Inherit");
expect(collect(tree, byAttr("model-dialog-delete")).length === 0, "a model that does not exist yet must not offer delete");

/* an empty id is refused on the dialog before any write */
const beforeEmpty = mutations.length;
collect(tree, byAttr("model-dialog-save"))[0].props.onClick();
await tick();
tree = render();
expect(mutations.length === beforeEmpty, "an empty model id must not reach the host");
expect(collect(tree, byAttr("model-dialog")).length === 1, "the refusal must keep the dialog open");
expect(flattenText(collect(tree, byAttr("model-dialog-error"))[0]).join(" ").indexOf("模型 ID 不能为空") !== -1,
  "the refusal must be explained on the dialog");

/* fill it in: id, display name, capacities, vision, and a custom reasoning level list */
collect(tree, byAttr("model-dialog-id"))[0].props.onChange({ target: { value: "brand-new" } });
tree = render();
collect(tree, byAttr("model-dialog-name"))[0].props.onChange({ target: { value: "全新模型" } });
tree = render();
collect(tree, byAttr("model-dialog-context"))[0].props.onChange({ target: { value: "64K" } });
tree = render();
collect(tree, byAttr("model-dialog-max"))[0].props.onChange({ target: { value: "8K" } });
tree = render();
collect(tree, byAttr("model-dialog-input-option")).filter((node) => node.props["data-mo-id"] === "image")[0].props.onClick();
tree = render();
expect(collect(tree, byAttr("model-dialog-input-option")).filter((node) => node.props["aria-checked"] === "true").map((node) => node.props["data-mo-id"]).join(",") === "image",
  "choosing text+image must become the active input mode");
expect(collect(tree, byAttr("model-dialog-name"))[0].props.value === "全新模型", "typing must reach the dialog row");
collect(tree, byAttr("model-dialog-reasoning-option")).filter((node) => node.props["data-mo-id"] === "custom")[0].props.onClick();
tree = render();
expect(collect(tree, byAttr("model-dialog-level")).length === 0, "a fresh custom mode starts with no level");
collect(tree, byAttr("model-dialog-level-add"))[0].props.onClick();
tree = render();
collect(tree, byAttr("model-dialog-level"))[0].props.onChange({ target: { value: "high" } });
tree = render();
collect(tree, byAttr("model-dialog-level-value"))[0].props.onChange({ target: { value: "high" } });
tree = render();

const beforeSave = mutations.length;
collect(tree, byAttr("model-dialog-save"))[0].props.onClick();
await tick();
tree = render();
const modelWrites = mutations.slice(beforeSave);
expect(modelWrites.length === 1, "Save must issue exactly ONE mutate, got " + modelWrites.length);
const modelWrite = modelWrites[0];
expect(modelWrite !== undefined, "Save model must write providers.<route>.models");
if (modelWrite) {
  expect(modelWrite.ns === "llm-pi-ai", "writes must target the llm-pi-ai namespace, got " + modelWrite.ns);
  expect(modelWrite.ops.length === 1 && modelWrite.ops[0].op === "set" && modelWrite.ops[0].path.join("/") === "providers/gatewayA/models",
    "the single op must set providers.<route>.models, got " + JSON.stringify(modelWrite.ops));
  const written = modelWrite.ops[0].value;
  expect(written.length === 3 && written[2].id === "brand-new", "the written array must carry the new model");
  expect(written[2].name === "全新模型", "the dialog's display name must be written, got " + JSON.stringify(written[2]));
  expect(written[2].input.join(",") === "text,image", "choosing text+image must write image input");
  expect(written[2].contextWindow === 64000 && written[2].maxTokens === 8000, "the capacities must be parsed: " + JSON.stringify(written[2]));
  expect(JSON.stringify(written[2].reasoningEfforts) === JSON.stringify({ high: "high" }),
    "the custom level must be written: " + JSON.stringify(written[2].reasoningEfforts));
}
expect(collect(tree, byAttr("model-dialog")).length === 0, "a successful save must close the dialog");

/* "Fetch models" opens the picker; adopting is a WRITE, not a draft — the picked rows
   join the config immediately through the same single mutate. */
tree = render();
expect(collect(tree, byAttr("page-model-name")).length === 0, "the model row must not keep a separate name input");
const fetchButton = collect(tree, byAttr("page-models-fetch"))[0];
expect(fetchButton !== undefined, "the model list header needs a fetch action");
const modelIds = () => collect(tree, byAttr("page-model")).map((row) => row.props["data-mo-id"]);
const idsBeforeFetch = modelIds().join("|");
const writesBeforeFetch = mutations.length;
fetchButton.props.onClick();
await tick();
tree = render();
expect(collect(tree, byAttr("fetch-dialog")).length === 1, "fetch must open the picker dialog");
const dialogCard = collect(tree, (node) => node.props && node.props.role === "dialog")[0];
expect(dialogCard !== undefined, "the picker must render a dialog card");
expect(String(dialogCard.props.style.backdropFilter).indexOf("--dsw-menu-backdrop-filter") !== -1,
  "the dialog card must carry the panel's backdrop blur (frost), got " + String(dialogCard.props.style.backdropFilter));
expect(String(dialogCard.props.style.background).indexOf("color-mix") !== -1,
  "the dialog background must be mixed toward transparent, otherwise the token alone reads see-through");
let items = collect(tree, byAttr("fetch-item"));
expect(items.length === 1 && items[0].props["data-mo-id"] === "brand-new-from-host",
  "only models the list lacks are offered, got [" + items.map((item) => item.props["data-mo-id"]).join(",") + "]");
const boxOf = (item) => (Array.isArray(item.props.children) ? item.props.children[0] : item.props.children);
expect(boxOf(items[0]).props.checked === true, "candidates start checked");
expect(modelIds().join("|") === idsBeforeFetch && mutations.length === writesBeforeFetch, "opening the picker must not touch the list");
expect(flattenText(tree).join(" ").indexOf("选择要添加的模型") !== -1, "the dialog keeps the shipped wording");
expect(discovered.length >= 1 && discovered[discovered.length - 1].ns === "llm-pi-ai" && discovered[discovered.length - 1].request.provider === "gatewayA"
  && discovered[discovered.length - 1].request.baseURL === "https://gatewayA.example.com/v1",
  "fetch must ask the host for the selected route: " + JSON.stringify(discovered[discovered.length - 1] || null));

/* search filters the candidate list */
collect(tree, byAttr("fetch-search"))[0].props.onChange({ target: { value: "zzz" } });
tree = render();
expect(collect(tree, byAttr("fetch-item")).length === 0, "the search must filter the candidates");
expect(flattenText(tree).join(" ").indexOf("没有匹配的模型") !== -1, "an empty result must explain itself");
collect(tree, byAttr("fetch-search"))[0].props.onChange({ target: { value: "" } });
tree = render();
expect(collect(tree, byAttr("fetch-item")).length === 1, "clearing the search must restore the candidates");

/* 取消 changes nothing */
boxOf(collect(tree, byAttr("fetch-item"))[0]).props.onChange({ target: { checked: false } });
tree = render();
expect(boxOf(collect(tree, byAttr("fetch-item"))[0]).props.checked === false, "unchecking must stick");
collect(tree, byAttr("fetch-cancel"))[0].props.onClick();
tree = render();
expect(collect(tree, byAttr("fetch-dialog")).length === 0, "取消 must close the picker");
expect(modelIds().join("|") === idsBeforeFetch && mutations.length === writesBeforeFetch, "取消 must not write");

/* an unchecked candidate is never adopted */
collect(tree, byAttr("page-models-fetch"))[0].props.onClick();
await tick();
tree = render();
boxOf(collect(tree, byAttr("fetch-item"))[0]).props.onChange({ target: { checked: false } });
tree = render();
const writesBeforeAdopt = mutations.length;
collect(tree, byAttr("fetch-adopt"))[0].props.onClick();
await tick();
tree = render();
expect(mutations.length === writesBeforeAdopt, "an unchecked candidate must not be adopted");
expect(collect(tree, byAttr("fetch-dialog")).length === 0, "添加所选 must close the picker even when nothing is picked");

/* 添加所选 writes exactly the checked rows through ONE mutate */
collect(tree, byAttr("page-models-fetch"))[0].props.onClick();
await tick();
tree = render();
const writesBeforeAdopt2 = mutations.length;
collect(tree, byAttr("fetch-adopt"))[0].props.onClick();
await tick();
tree = render();
const adoptWrites = mutations.slice(writesBeforeAdopt2);
expect(adoptWrites.length === 1, "adopting must issue exactly ONE mutate, got " + adoptWrites.length);
if (adoptWrites.length === 1) {
  const adoptedOp = adoptWrites[0].ops[0];
  expect(adoptedOp.op === "set" && adoptedOp.path.join("/") === "providers/gatewayA/models",
    "the adopt write must set providers/<route>/models, got " + JSON.stringify(adoptWrites[0].ops));
  const adopted = adoptedOp.value;
  expect(adopted.some((model) => model.id === "brand-new-from-host"), "添加所选 must append the checked model");
  expect(adopted.filter((model) => model.id === "DeepSeek-V4-Flash").length === 1, "an already-listed model must not be duplicated");
  const incoming = adopted.filter((model) => model.id === "brand-new-from-host")[0];
  expect(incoming.contextWindow === 128000, "the discovered context window must be written: " + JSON.stringify(incoming));
  expect(Array.isArray(incoming.input) && incoming.input.indexOf("image") !== -1, "the discovered vision capability must be written");
}
expect(collect(tree, byAttr("fetch-dialog")).length === 0, "添加所选 must close the picker");

/* an empty id is still refused before any write — now on the dialog, and 取消 leaves the
   list exactly as it was. */
tree = render();
collect(tree, byAttr("page-model-add"))[0].props.onClick();
tree = render();
const before = mutations.length;
collect(tree, byAttr("model-dialog-save"))[0].props.onClick();
await tick();
tree = render();
expect(mutations.length === before, "an empty model id must not reach the host");
expect(flattenText(tree).join(" ").indexOf("模型 ID 不能为空") !== -1, "the refusal must be explained on the dialog");
expect(collect(tree, byAttr("model-dialog-error")).length === 1, "the dialog must show the error slot");
collect(tree, byAttr("model-dialog-cancel"))[0].props.onClick();
tree = render();
expect(collect(tree, byAttr("model-dialog")).length === 0 && mutations.length === before, "取消 must close the refused dialog without a write");

/* provider fields write their own paths */
tree = render();
const baseInput = collect(tree, byAttr("page-base-url"))[0];
baseInput.props.onChange({ target: { value: "https://api.example.com/v1" } });
tree = render();
collect(tree, byAttr("page-base-url"))[0].props.onBlur();
await tick();
expect(mutations.some((row) => row.ops[0].op === "set" && row.ops[0].path.join("/") === "providers/gatewayA/baseURL" && row.ops[0].value === "https://api.example.com/v1"),
  "Base URL must write providers.<route>.baseURL");

tree = render();
const apiOptions = collect(tree, byAttr("page-api-option"));
expect(apiOptions.length === 3, "the protocol control must offer the adapter's three protocols, got " + apiOptions.length);
expect(collect(tree, (node) => node.props && node.props["data-mo"] === "page-api" && node.type === "select").length === 0,
  "the protocol control must not be a native select — the platform paints that popup white-on-white in this theme");
expect(apiOptions.filter((node) => node.props["aria-checked"] === "true").length === 1, "exactly one protocol may be marked as current");
apiOptions.filter((node) => node.props["data-mo-id"] === "anthropic-messages")[0].props.onClick();
await tick();
expect(mutations.some((row) => row.ops[0].path.join("/") === "providers/gatewayA/api" && row.ops[0].value === "anthropic-messages"),
  "protocol must write providers.<route>.api");
/* width:100% plus padding and border overflowed the settings column (the screenshot's
   first red box) — every sized control must opt into border-box. */
const sizedControls = ["page-base-url", "page-api-key"].map((marker) => collect(tree, byAttr(marker))[0]).concat(apiOptions);
expect(sizedControls.every((node) => node !== undefined && node.props.style.boxSizing === "border-box"),
  "every sized control must use border-box, otherwise padding pushes it past its column");

/* the key goes to the credentials service only */
tree = render();
collect(tree, byAttr("page-api-key"))[0].props.onChange({ target: { value: "sk-placeholder-1" } });
tree = render();
collect(tree, byAttr("page-key-save"))[0].props.onClick();
await tick();
expect(credentialWrites.length >= 1 && credentialWrites[credentialWrites.length - 1].ref === "GATEWAYA_API_KEY" && credentialWrites[credentialWrites.length - 1].value === "sk-placeholder-1",
  "Save key must call credentials.set with the derived reference");

/* a hand-declared route gets an editable display name; its id stays fixed */
tree = render();
const nameInput = collect(tree, byAttr("page-display-name"))[0];
expect(nameInput !== undefined, "a custom provider needs an editable display name");
nameInput.props.onChange({ target: { value: "改名后的网关" } });
tree = render();
const nameWrites = mutations.length;
collect(tree, byAttr("page-display-name"))[0].props.onBlur();
await tick();
const nameWrite = mutations[mutations.length - 1];
expect(mutations.length === nameWrites + 1 && nameWrite.ops.length === 1
  && nameWrite.ops[0].op === "set" && nameWrite.ops[0].path.join("/") === "providers/gatewayA/displayName"
  && nameWrite.ops[0].value === "改名后的网关",
  "the display name must write providers.<route>.displayName: " + JSON.stringify(nameWrite));
/* clearing it removes the field, so the rail falls back to the route id */
tree = render();
collect(tree, byAttr("page-display-name"))[0].props.onChange({ target: { value: "" } });
tree = render();
collect(tree, byAttr("page-display-name"))[0].props.onBlur();
await tick();
const clearName = mutations[mutations.length - 1];
expect(clearName.ops[0].op === "unset" && clearName.ops[0].path.join("/") === "providers/gatewayA/displayName",
  "an empty display name must unset the field: " + JSON.stringify(clearName));
/* catalog-served routes keep the shipped name: no field */
tree = render();
collect(tree, (node) => node.props && node.props["data-mo"] === "page-provider" && node.props["data-mo-id"] === "presetA")[0].props.onClick();
tree = render();
expect(collect(tree, byAttr("page-display-name")).length === 0,
  "a catalog-served route must not expose a display-name editor");
collect(tree, (node) => node.props && node.props["data-mo"] === "page-provider" && node.props["data-mo-id"] === "gatewayA")[0].props.onClick();
tree = render();

/* The switch semantics, pinned directly: this harness does not render the composer
   menu, so the pure filter the menu uses is exercised instead. */
const pickerFilter = plugin.__test && plugin.__test.visibleGroupsFor;
expect(typeof pickerFilter === "function", "the plugin must expose the picker filter for this check");
const groupsFixture = [
  { id: "gatewayA", models: [{ id: "a" }, { id: "b" }] },
  { id: "gatewayB", models: [{ id: "c" }] }
];
const afterSwitch = pickerFilter(groupsFixture, { provider: "gatewayA", id: "a" }, { providers: { gatewayB: true }, models: { "gatewayA/b": true } });
expect(afterSwitch.length === 1 && afterSwitch[0].id === "gatewayA", "a disabled route must leave the picker");
expect(afterSwitch[0].models.length === 1 && afterSwitch[0].models[0].id === "a", "a disabled model must leave the picker");
const keepsCurrent = pickerFilter(groupsFixture, { provider: "gatewayB", id: "c" }, { providers: { gatewayB: true }, models: {} });
expect(keepsCurrent.some((group) => group.id === "gatewayB" && group.models.some((model) => model.id === "c")),
  "the active model must never disappear underneath the selection, got [" + keepsCurrent.map((group) => group.id).join(",") + "]");
const allHidden = pickerFilter(groupsFixture, null, { providers: { gatewayA: true, gatewayB: true }, models: {} });
expect(allHidden.length === 2, "an all-disabled picker must fall back to the full list, never render empty");

/* the dashed add-provider affordance and its dialog */
tree = render();
const addProviderButton = collect(tree, byAttr("page-provider-add"))[0];
expect(addProviderButton !== undefined, "the rail needs the add-provider affordance");
expect(addProviderButton.props.style.borderStyle === "dashed", "the add affordance must be a dashed box, like the shipped page");
expect(flattenText(addProviderButton).join(" ").indexOf("添加模型提供商") !== -1, "the affordance must be labelled");
const opsBefore = mutations.length;
addProviderButton.props.onClick();
tree = render();
expect(collect(tree, byAttr("add-dialog")).length === 1, "clicking must open the create dialog");
/* dialogs move by their header and never close on a backdrop click */
const addCard = collect(tree, byAttr("add-dialog"))[0];
expect(addCard.props.onMouseDown === undefined, "the backdrop must not close the dialog any more");
const head = collect(addCard, (node) => node.props && node.props["data-mo-drag"] === "true");
expect(head.length === 1 && head[0].props.style.cursor === "move", "each dialog header must be the drag handle");
const addCardInner = collect(addCard, (node) => node.props && node.props.role === "dialog")[0];
expect(addCardInner !== undefined && typeof addCardInner.props.onMouseDown === "function", "the card must carry the drag handler");
expect(String(addCardInner.props.style.transform).indexOf("translate(0px, 0px)") !== -1, "drag starts at the resting offset");
collect(tree, byAttr("add-submit"))[0].props.onClick();
await tick();
tree = render();
/* the manual-entry control must sit BESIDE its input, not wrap under it */
const modelIdRow = parentOf(tree, byAttr("add-model-add"));
expect(modelIdRow !== undefined && modelIdRow.props.style.flexWrap === "nowrap",
  "the add-by-id control must stay on the same line as its input");
expect(collect(modelIdRow, byAttr("add-models"))[0].props.style.width === "auto"
  && collect(modelIdRow, byAttr("add-models"))[0].props.style.flex === "1 1 auto",
  "the id input must grow instead of taking the whole row");
expect(mutations.length === opsBefore, "an empty route must not reach the host");
expect(flattenText(tree).join(" ").indexOf("路由 ID 不能为空") !== -1, "the refusal must be explained");
collect(tree, byAttr("add-route"))[0].props.onChange({ target: { value: "gatewayA" } });
tree = render();
collect(tree, byAttr("add-submit"))[0].props.onClick();
await tick();
tree = render();
expect(mutations.length === opsBefore, "an existing route must not be overwritten");
expect(flattenText(tree).join(" ").indexOf("该路由已存在") !== -1, "the clash must be explained");
collect(tree, byAttr("add-route"))[0].props.onChange({ target: { value: "my-gateway" } });
tree = render();
collect(tree, byAttr("add-display-name"))[0].props.onChange({ target: { value: "我的网关" } });
tree = render();
collect(tree, byAttr("add-base-url"))[0].props.onChange({ target: { value: "https://gw.example.com/v1" } });
tree = render();
collect(tree, byAttr("add-api-option")).filter((node) => node.props["data-mo-id"] === "anthropic-messages")[0].props.onClick();
tree = render();
collect(tree, byAttr("add-key"))[0].props.onChange({ target: { value: "sk-placeholder-2" } });
tree = render();

/* The dialog can pull the ids from the gateway before the route exists (the discovery
   seam takes a draft), and it refuses to create a route with no models at all — a
   hand-declared route with an empty models list cannot resolve on the host. */
/* 「获取可用模型」opens the same picker; picking fills this dialog only — nothing is
   written before Create, which is what keeps the mandatory models rule honest. */
collect(tree, byAttr("add-fetch"))[0].props.onClick();
await tick();
tree = render();
expect(collect(tree, byAttr("fetch-dialog")).length === 1, "the create dialog must reuse the shared picker");
expect(collect(tree, byAttr("fetch-item")).length >= 2, "the picker must list what the gateway advertised");
collect(tree, byAttr("fetch-adopt"))[0].props.onClick();
tree = render();
const adopted = collect(tree, byAttr("add-model-item")).map((node) => node.props["data-mo-id"]);
expect(adopted.indexOf("DeepSeek-V4-Flash") !== -1, "adopting must fill the create dialog list, got " + JSON.stringify(adopted));
expect(mutations.length === opsBefore, "picking models must not write anything before Create");
/* emptying the list is refused with the same sentence the list page uses */
for (const id of adopted.slice().reverse()) {
  collect(tree, byAttr("add-model-remove")).filter((node) => node.props["data-mo-id"] === id)[0].props.onClick();
  tree = render();
}
expect(collect(tree, byAttr("add-model-item")).length === 0, "removing must clear the draft list");
collect(tree, byAttr("add-submit"))[0].props.onClick();
await tick();
tree = render();
expect(mutations.length === opsBefore, "a declared route with no models must not reach the host");
expect(flattenText(tree).join(" ").indexOf("至少要填一个模型 ID") !== -1, "the missing models must be explained");
collect(tree, byAttr("add-models"))[0].props.onChange({ target: { value: "glm-4.6, qwen-max" } });
tree = render();
collect(tree, byAttr("add-model-add"))[0].props.onClick();
tree = render();
expect(collect(tree, byAttr("add-model-item")).length === 2, "manual ids must join the draft list");
collect(tree, byAttr("add-submit"))[0].props.onClick();
await tick();
tree = render();
const created = mutations[mutations.length - 1];
expect(created !== undefined && created.ops.length === 2, "creating a route with a key must be one mutate carrying both ops");
if (created !== undefined && created.ops.length === 2) {
  expect(created.ops[0].path.join("/") === "providers/my-gateway", "the profile must be written under its own route");
  expect(created.ops[0].value.api === "anthropic-messages" && created.ops[0].value.displayName === "我的网关" && created.ops[0].value.baseURL === "https://gw.example.com/v1",
    "the profile must carry exactly what was typed: " + JSON.stringify(created.ops[0].value));
  expect(created.ops[1].path.join("/") === "providers/my-gateway/apiKeyEnv" && created.ops[1].value === "MY_GATEWAY_API_KEY",
    "the key reference must be derived from the route: " + JSON.stringify(created.ops[1]));
  const createdModels = created.ops[0].value.models;
  expect(Array.isArray(createdModels) && createdModels.length === 2 && createdModels[0].id === "glm-4.6" && createdModels[1].id === "qwen-max",
    "the profile must list the typed models: " + JSON.stringify(createdModels));
}
expect(credentialWrites.some((row) => row.ref === "MY_GATEWAY_API_KEY" && row.value === "sk-placeholder-2"), "the secret must go to the credentials service");
expect(collect(tree, byAttr("add-dialog")).length === 0, "a successful create must close the dialog");

/* third-party presets: the same dialog offers the shipped catalog, and creating one
   writes an EMPTY profile — its address, protocol and models come from the catalog. */
collect(tree, byAttr("page-provider-add"))[0].props.onClick();
tree = render();
expect(collect(tree, byAttr("add-preset")).length === 0, "the custom body must not render the preset select");
const modeOptions = collect(tree, byAttr("add-mode-option"));
expect(modeOptions.length === 2, "the create dialog must offer both modes when presets exist, got " + modeOptions.length);
modeOptions.filter((node) => node.props["data-mo-id"] === "catalog")[0].props.onClick();
tree = render();
expect(collect(tree, byAttr("add-dialog")).length === 1, "both modes must live in one dialog, not two");
expect(collect(tree, byAttr("add-route")).length === 0 && collect(tree, byAttr("add-models")).length === 0,
  "the preset body must hide the custom-only fields");
const presetSelect = collect(tree, byAttr("add-preset"))[0];
expect(presetSelect !== undefined, "the preset mode needs a provider select");
const presetIds = (presetSelect.props.children || []).map((option) => option.props.value).filter((value) => value !== "");
expect(presetIds.indexOf("presetB") !== -1, "the select must list the unconfigured catalog provider, got " + JSON.stringify(presetIds));
const opsBeforePreset = mutations.length;
collect(tree, byAttr("add-preset"))[0].props.onChange({ target: { value: "presetB" } });
tree = render();
collect(tree, byAttr("add-submit"))[0].props.onClick();
await tick();
tree = render();
const presetWrite = mutations[mutations.length - 1];
expect(mutations.length === opsBeforePreset + 1 && presetWrite.ops.length === 1 && presetWrite.ops[0].path.join("/") === "providers/presetB",
  "creating a preset must set exactly that profile: " + JSON.stringify(presetWrite));
expect(presetWrite.ops[0].value.models === undefined,
  "a preset profile must not list models (the catalog supplies them): " + JSON.stringify(presetWrite.ops[0].value));
expect(collect(tree, byAttr("add-dialog")).length === 0, "a successful preset create must close the dialog");

/* a route the document leaves empty still serves models: they come from the catalog and
   are shown read-only, never as editable rows. */
{
  const before = discovered.length;
  snapshot = { view: { writable: true, revision: 7, namespaces: [{ ns: "llm-pi-ai", revision: 7, value: { providers: { bare: { baseURL: "https://gatewayBare.example.com/v1" } } } }] } };
  tree = render();
  await tick();
  await tick();
  tree = render();
  const inherited = collect(tree, byAttr("page-model-inherited"));
  expect(discovered.length === before + 1 && inherited.length >= 2,
    "a catalog-served route must list the catalog models, got " + inherited.length + " rows");
  /* The fallback asks about the route too, and must carry its endpoint: the host refuses a
     catalog-less route without one, which is what emptied this list before 0.5.20. */
  const inheritedRequest = discovered[discovered.length - 1];
  expect(inheritedRequest.request.provider === "bare" && inheritedRequest.request.baseURL === "https://gatewayBare.example.com/v1",
    "the catalog fallback must carry the route's baseURL: " + JSON.stringify(inheritedRequest.request));
  expect(collect(tree, byAttr("page-inherited-hint")).length === 1, "the inherited rows must say where they come from");
  expect(collect(tree, byAttr("page-model")).length === 0, "inherited rows must not be editable rows");
}

/* B3: crossing to the shipped Models page happens through the settings nav, because
   the shell keeps `openSection` private and its cells carry no id — only a label. */
tree = render();
const openOfficial = collect(tree, byAttr("page-open-official"))[0];
expect(openOfficial !== undefined, "the page needs a way across to the shipped Models page");
expect(flattenText(openOfficial).join(" ").indexOf("官方模型页") !== -1, "the cross-link must be labelled");
const titleRow = parentOf(tree, byAttr("page-open-official"));
expect(titleRow !== undefined && collect(titleRow, (node) => node.type === "h2").length === 1,
  "the page cross-link must sit in the title row, left, next to 模型管理页");
expect(openOfficial.props.style.borderRadius === 999, "the page cross-link must be the compact pill, not a full-size button");
/* a stand-in for the settings nav, used by the hiding invariants below */
const navParent = {};
const decoyParent = {};
const navCell = (label, owner) => {
  const node = el("button");
  node.textContent = label;
  node.parentElement = owner;
  return node;
};
const navCells = ["账号与余额", "通用设置", "模型", "模型管理页", "内置插件", "费用"].map((label) => navCell(label, navParent));
const decoyCells = ["A", "B", "C", "D"].map((label) => navCell(label, decoyParent));
fakeDocument.querySelectorAll = (selector) => (selector === "button" ? navCells.concat(decoyCells) : []);

/* the footer panel carries the way back; it is rendered here too, because the same
   mount registers it with the same face. */
const panelSeat = registrations.filter((row) => row.opts.name === "settings.models.footer")[0];
expect(panelSeat !== undefined, "the footer seat must be registered");
const panelTree = resolve(panelSeat.comp(Object.assign({}, panelSeat.opts.inject())), "panel");
const panelLink = collect(panelTree, byAttr("panel-open-organizer"))[0];
expect(panelLink !== undefined, "the footer panel needs a way across to the organizer page");
expect(panelLink.props.style.borderRadius === 999, "the panel link must be the compact pill, not a full-size button");
expect(typeof panelLink.props.onPointerDown === "function" && typeof panelLink.props.onPointerUp === "function",
  "the panel link must isolate pointer events, otherwise it drags the panel or collapses it");
const panelHead = collect(panelTree, (node) => typeof node.props.className === "string" && node.props.className.indexOf("dsh-mo-panelhead") !== -1)[0];
expect(panelHead !== undefined, "the panel head row must be present");
expect(panelHead !== undefined && collect(panelHead, byAttr("panel-open-organizer")).length === 1, "the panel link must sit inside the head row, right of the title");
panelLink.props.onClick({ stopPropagation: function () {} });
/* Its real job (taking the shipped row over) is asserted in the takeover block below. */
expect(flattenText(panelLink).join(" ").indexOf("模型管理页") !== -1,
  "the panel cross-link must carry the page's own name, got " + flattenText(panelLink).join(" "));
expect(typeof panelLink.props.onClick === "function", "the panel button must be wired");


/* Navigation IS the state now: the shipped page's panel button takes the Models row over,
   and this page's own button hands it back. No separate switch, and the replacement itself
   is a registration swap (see DEVELOPMENT.md, B2). */
tree = render();
expect(collect(tree, byAttr("page-takeover")).length === 0, "there must be no separate takeover switch");
expect(collect(tree, byAttr("page-open-official")).length === 1, "this page keeps exactly one button across");
const ownNavCell = () => navCells.filter((cell) => cell.textContent === "模型管理页")[0];
const shippedNavCell = () => navCells.filter((cell) => cell.textContent === "模型")[0];
/* taking the cell over: the very same registration, only its priority changes */
collect(panelTree, byAttr("panel-open-organizer"))[0].props.onClick({ stopPropagation: function () {} });
await tick();
tree = render();
let row = registrations.filter((entry) => entry.opts.name === "settings.section").pop();
expect(row.opts.id === "models" && row.opts.order === 10 && row.opts.priority === -1,
  "taking the row over must win the cell, got " + row.opts.id + "/" + row.opts.priority);
expect(store.get("dsh-model-organizer.takeover.v2") === undefined,
  "the takeover must NOT be persisted: every activation starts on this page");
ownNavCell().style.display = "";
observers.forEach((observer) => observer.cb());
expect(ownNavCell().style.display === "none", "our spare cell must be hidden — the menu shows one row only");
expect(shippedNavCell().style.display !== "none", "the visible row is the shipped cell: clicking it opens this page");
/* handing it back: only the priority moves, the menu must look identical */
collect(tree, byAttr("page-open-official"))[0].props.onClick();
await tick();
tree = render();
row = registrations.filter((entry) => entry.opts.name === "settings.section").pop();
expect(row.opts.id === "models" && row.opts.priority > 0,
  "handing the row back must only LOSE the cell, got " + row.opts.id + "/" + row.opts.priority);
expect(store.get("dsh-model-organizer.takeover.v2") === undefined, "handing back must not be persisted either");
expect(ownNavCell().style.display === "none", "the menu must look the same in both states: our cell stays hidden");
expect(shippedNavCell().style.display !== "none", "the shipped row must never be hidden");
/* React may reuse a node we hid for the shipped row (both rows carry the same key): the
   repair must notice the label changed and put it back — otherwise the shipped row stays
   invisible, which is the bug a screenshot caught. */
const reused = ownNavCell();
const freshOwn = navCell("模型管理页", navParent);
navCells.push(freshOwn);
reused.textContent = "模型";
observers.forEach((observer) => observer.cb());
expect(navCells.filter((cell) => cell.textContent === "模型").every((cell) => cell.style.display !== "none"),
  "a node reused for the shipped row must be restored, never left hidden");
expect(freshOwn.style.display === "none", "the freshly rendered spare cell must be hidden");
/* A fresh activation must start on THIS page, however the previous run ended: the flag is
   session-scoped, which is the whole point of shipping a plugin. */
/* Closing settings hands the row back to this plugin: the hand-back lasts ONE visit, so
   the next time settings opens the page is ours again — with nothing persisted. */
fakeDocument.querySelectorAll = () => [];
const beforeClose = registrations.filter((entry) => entry.opts.name === "settings.section").length;
observers.forEach((observer) => observer.cb());
await tick();
const afterClose = registrations.filter((entry) => entry.opts.name === "settings.section").length;
expect(afterClose === beforeClose + 1,
  "closing settings must re-take the row (exactly one new registration), got +" + (afterClose - beforeClose));
const retaken = registrations.filter((entry) => entry.opts.name === "settings.section").pop();
expect(retaken.opts.priority === officialPriority - 1,
  "the re-take must win the cell again, got " + retaken.opts.priority);
observers.forEach((observer) => observer.cb());
expect(registrations.filter((entry) => entry.opts.name === "settings.section").length === afterClose,
  "a second pass while still closed must not register again");
fakeDocument.querySelectorAll = (selector) => (selector === "button" ? navCells.concat(decoyCells) : []);

/* The footer panel keeps its HEAD even when there is nothing to sort: returning null for
   0–1 providers used to take the only way back to this page with it. */
snapshot = { view: { writable: true, revision: 9, namespaces: [{ ns: "llm-pi-ai", revision: 9, value: { providers: { solo: { displayName: "独苗网关", models: [] } } } }] } };
const lonelyPanel = resolve(panelSeat.comp(Object.assign({}, panelSeat.opts.inject())), "panel");
expect(collect(lonelyPanel, byAttr("panel")).length === 1, "the footer panel must render even with fewer than 2 providers");
expect(collect(lonelyPanel, byAttr("provider-row")).length === 0, "with nothing to sort the panel must not render a list");
const lonelyHead = collect(lonelyPanel, (node) => typeof node.props.className === "string" && node.props.className.indexOf("dsh-mo-panelhead") !== -1)[0];
expect(lonelyHead !== undefined, "the < 2 providers panel must keep its head row");
expect(lonelyHead !== undefined && collect(lonelyHead, byAttr("panel-open-organizer")).length === 1,
  "the head must keep the way back to the organizer page");
expect(flattenText(lonelyPanel).join(" ").indexOf("没有顺序需要调整") !== -1,
  "the empty panel must explain why there is no list, got " + flattenText(lonelyPanel).join(" "));
const lonelyLink = collect(lonelyPanel, byAttr("panel-open-organizer"))[0];
expect(lonelyLink !== undefined && typeof lonelyLink.props.onClick === "function", "the lonely panel's link must stay wired");
/* ---- dialog focus contract -------------------------------------------------
   Every dialog is portalled to <body>, so its nodes come AFTER the settings page in the
   document's tab order. Without a trap, Tab past the last field walks into the page
   behind the backdrop (the reported bug). These assertions pin the shell that prevents
   it: the card owns role/aria-modal/tabIndex/keydown, one field carries the initial
   focus, Tab wraps at both ends and re-enters from outside, and Escape closes. */
{
  const cardOf = (tree) => collect(tree, (node) => node.props && node.props.role === "dialog")[0];
  const focusTargetOf = (card) => collect(card, (node) => node.props && node.props["data-mo-focus"] === "true");
  const focusables = [{ hit: false, focus() { this.hit = true; } }, { hit: false, focus() { this.hit = true; } }];
  const trapCard = { querySelectorAll: () => focusables, contains: (node) => focusables.indexOf(node) !== -1 };
  let prevented = 0;
  const press = (card, key, shiftKey, active) => {
    prevented = 0;
    fakeDocument.activeElement = active === undefined ? document.body : active;
    card.props.onKeyDown({ key: key, shiftKey: shiftKey, currentTarget: trapCard, preventDefault() { prevented += 1; }, stopPropagation() {} });
  };

  let tree = render();
  collect(tree, byAttr("page-model-add"))[0].props.onClick();
  const modelCard = cardOf(render());
  expect(modelCard !== undefined, "the model dialog must render a role=dialog card");
  expect(modelCard.props["aria-modal"] === "true", "the dialog card must declare aria-modal");
  expect(modelCard.props.tabIndex === -1, "the dialog card must be a focus fallback");
  expect(typeof modelCard.props.onKeyDown === "function", "the dialog card must own the keydown handler");
  const modelFocus = focusTargetOf(modelCard);
  expect(modelFocus.length === 1 && modelFocus[0].props["data-mo"] === "model-dialog-id",
    "exactly one control must take the initial focus, got " + modelFocus.map((node) => node.props["data-mo"]).join(","));

  focusables[0].hit = false; focusables[1].hit = false;
  press(modelCard, "Tab", false, focusables[1]);
  expect(prevented === 1 && focusables[0].hit === true, "Tab on the last control must wrap to the first");
  focusables[0].hit = false; focusables[1].hit = false;
  press(modelCard, "Tab", true, focusables[0]);
  expect(prevented === 1 && focusables[1].hit === true, "Shift+Tab on the first control must wrap to the last");
  focusables[0].hit = false; focusables[1].hit = false;
  press(modelCard, "Tab", false, undefined);
  expect(prevented === 1 && focusables[0].hit === true, "Tab from outside the card must re-enter it");
  focusables[0].hit = false; focusables[1].hit = false;
  press(modelCard, "Tab", false, focusables[0]);
  expect(prevented === 1 && focusables[1].hit === true, "Tab inside the card must step to the next control (manual, never the browser's walk)");
  focusables[0].hit = false; focusables[1].hit = false;
  press(modelCard, "Tab", true, focusables[1]);
  expect(prevented === 1 && focusables[0].hit === true, "Shift+Tab must step back one control");
  fakeDocument.activeElement = undefined;

  press(modelCard, "Escape", false, focusables[0]);
  expect(collect(render(), byAttr("model-dialog")).length === 0, "Escape must close the details dialog");

  /* The add-provider dialog carries the same shell and focuses its route id. */
  const fresh = render();
  collect(fresh, byAttr("page-provider-add"))[0].props.onClick();
  const addCard = cardOf(render());
  expect(addCard !== undefined && addCard.props["aria-modal"] === "true" && addCard.props.tabIndex === -1,
    "the add-provider dialog must use the same card contract");
  const addFocus = focusTargetOf(addCard);
  expect(addFocus.length === 1 && addFocus[0].props["data-mo"] === "add-route",
    "the add-provider dialog must focus the route id, got " + addFocus.map((node) => node.props["data-mo"]).join(","));
  press(addCard, "Escape", false, focusables[0]);
  expect(collect(render(), byAttr("add-dialog")).length === 0, "Escape must close the add-provider dialog");

  /* focusableIn is the pure seam behind the trap; its null/undefined paths must not throw. */
  const focusableIn = plugin.__test && plugin.__test.focusableIn;
  expect(typeof focusableIn === "function", "focusableIn must be exported for the harness");
  expect(focusableIn(null).length === 0 && focusableIn(undefined).length === 0, "focusableIn must tolerate a missing root");
  expect(focusableIn({}).length === 0, "focusableIn must tolerate a root without querySelectorAll");
  const fakeRoot = { querySelectorAll: (selector) => (selector.indexOf("button") !== -1 ? ["one", "two"] : []) };
  expect(focusableIn(fakeRoot).join(",") === "one,two", "focusableIn must return the matched nodes in order");
  const hiddenNode = { getClientRects: () => [] };
  const mixedRoot = { querySelectorAll: () => ["visible", hiddenNode] };
  expect(focusableIn(mixedRoot).length === 1, "focusableIn must skip a control the browser cannot focus");
}

snapshot = { view: { writable: true, revision: 4, namespaces: [{ ns: "llm-pi-ai", revision: 4, user: null, value: { providers: { gatewayA: providerA, gatewayB: providerB, presetA: providerC } } }] } };

/* ---- destructive + diagnostic row actions ---------------------------------
   A route delete asks first (it takes the profile and this page's derived credential with
   it); a model test asks the host which models the route serves and reports a verdict on
   the row; a model delete rewrites the list without that row. */
{
  snapshot = { view: { writable: true, revision: 6, namespaces: [{ ns: "llm-pi-ai", revision: 6, value: { providers: { gatewayA: providerA, gatewayB: providerB, presetA: providerC } } }] } };
  let tree = render();
  const deleteProvider = collect(tree, byAttr("page-provider-delete"))[0];
  expect(deleteProvider !== undefined, "the provider card needs a delete button");
  expect(String(deleteProvider.props.title || "").indexOf("删除") !== -1
    && collect(deleteProvider, (node) => node.props && node.props["data-icon"] === "trash").length === 1,
    "the provider delete button must use the shipped IconTrashOutlineRegular");
  /* The provider trash and the model trash are the same control in two hosts: same box,
     same red frame. A near-match is visible side by side, which is what this pins. */
  const switchBox = collect(tree, byAttr("page-provider-switch"))[0];
  expect(deleteProvider.props.style.height === 17 && deleteProvider.props.style.width === 19
    && String(deleteProvider.props.className).indexOf("dsh-mo-act-danger") !== -1,
    "the provider trash must be the switch-height icon box and carry the danger colour");
  expect(switchBox !== undefined && deleteProvider.props.style.height === switchBox.props.style.height,
    "the trash must be exactly as tall as the enable switch, got " + JSON.stringify([deleteProvider.props.style.height, switchBox && switchBox.props.style.height]));
  /* Equal heights are not enough in a baseline-aligned head: an icon-only flex box has no
     text baseline, so both controls must opt into centre alignment or they sit a pixel or
     two apart (the cropped screenshot that showed them out of line). */
  expect(String(deleteProvider.props.style.alignSelf) === "center"
    && switchBox !== undefined && String(switchBox.props.style.alignSelf) === "center",
    "the trash and the switch must both opt out of the baseline row, got "
      + JSON.stringify([deleteProvider.props.style.alignSelf, switchBox && switchBox.props.style.alignSelf]));
  expect(String(deleteProvider.props.style.borderColor).indexOf("state-error") !== -1,
    "the provider trash must frame itself in the danger colour, got " + String(deleteProvider.props.style.borderColor));
  const head = parentOf(tree, byAttr("page-provider-delete"));
  expect(head !== undefined && collect(head, (node) => node.props && node.props.role === "switch").length === 1,
    "the delete button must live in the detail head, beside the enable switch");

  const opsBeforeDelete = mutations.length;
  deleteProvider.props.onClick();
  tree = render();
  expect(collect(tree, byAttr("provider-delete-dialog")).length === 1, "deleting a provider must ask for confirmation first");
  collect(tree, byAttr("provider-delete-cancel"))[0].props.onClick();
  tree = render();
  expect(collect(tree, byAttr("provider-delete-dialog")).length === 0 && mutations.length === opsBeforeDelete,
    "cancelling the confirmation must not touch the config");

  collect(tree, byAttr("page-provider-delete"))[0].props.onClick();
  tree = render();
  const clearsBefore = credentialClears.length;
  collect(tree, byAttr("provider-delete-confirm"))[0].props.onClick();
  await tick();
  const removal = mutations[mutations.length - 1];
  expect(removal !== undefined && removal.ops.length === 1 && removal.ops[0].op === "unset" && removal.ops[0].path.join("/") === "providers/gatewayA",
    "confirming must unset exactly that profile: " + JSON.stringify(removal));
  expect(credentialClears.length === clearsBefore + 1 && credentialClears[credentialClears.length - 1] === "GATEWAYA_API_KEY",
    "deleting a route must clear the credential this page derived: " + JSON.stringify(credentialClears.slice(-1)));

  /* per-model test: the harness host lists two ids, so one row verifies and one does not.
     The host snapshot is static here, so re-select the route the delete just dropped from
     the local order (in a real host the next describe would simply not list it). */
  tree = render();
  const stillListed = collect(tree, byAttr("page-provider")).filter((node) => node.props["data-mo-id"] === "gatewayA")[0];
  expect(stillListed !== undefined, "the harness snapshot still lists the route it just unset");
  stillListed.props.onClick();
  tree = render();
  const modelIds = collect(tree, byAttr("page-model")).map((node) => node.props["data-mo-id"]);
  const idleGlyphs = collect(tree, byAttr("page-model-test")).map((node) => {
    const found = collect(node, (child) => child.props && typeof child.props["data-icon"] === "string");
    return found.length === 1 ? found[0].props["data-icon"] : "missing";
  });
  expect(idleGlyphs.every((glyph) => glyph === "link"), "an untested model must show the link glyph, got " + JSON.stringify(idleGlyphs));
/* The hover copy is for the user: one glanceable line, never a paragraph. */
const testHints = collect(tree, byAttr("page-model-test")).map((node) => node.props.title);
expect(testHints.every((hint) => typeof hint === "string" && hint.length > 0 && hint.length <= 16),
  "every test-button tooltip must stay glanceable (<=16 chars), got " + JSON.stringify(testHints));
  const discoBefore = discovered.length;
  /* the click must start the spin in its own task: the state update alone can be painted a
     frame later, by which time the request may already be done */
  const spun = { classes: [], animated: false };
  const spinTarget = {
    classList: { add: (name) => spun.classes.push(name) },
    querySelector: () => ({ style: { set animation(value) { spun.animated = value.indexOf("dsh-mo-spin") !== -1; } } })
  };
  collect(tree, byAttr("page-model-test"))[0].props.onClick({ stopPropagation() {}, currentTarget: spinTarget });
  expect(spun.classes.indexOf("dsh-mo-act-busy") !== -1 && spun.animated === true,
    "clicking must start the spin synchronously: " + JSON.stringify(spun));
  tree = render();   /* the busy state is set synchronously, before the discovery promise */
  /* the idle glyph is the kit's link icon — this button asks the gateway, it does not run
     a model — and the busy glyph must be the loading one, inside the spinning class */
  const idleIcon = collect(collect(tree, byAttr("page-model-test"))[0], (node) => node.props && typeof node.props["data-icon"] === "string");
  expect(idleIcon.length === 1 && idleIcon[0].props["data-icon"] === "loading",
    "clicking must swap the glyph to the loading spinner at once, got " + JSON.stringify(idleIcon.map((node) => node.props["data-icon"])));
  const busyButton = collect(tree, byAttr("page-model-test"))[0];
  expect(busyButton.props["data-mo-state"] === "busy" && String(busyButton.props.className).indexOf("dsh-mo-act-busy") !== -1,
    "the busy state must carry the class the spin animation is attached to");
  /* the busy paint is held on purpose so the spin is visible even against a fast gateway */
  await new Promise((resolve) => setTimeout(resolve, 520));
  tree = render();
  expect(collect(tree, byAttr("page-model-test"))[0].props["data-mo-state"] !== "busy",
    "the verdict must land once the minimum spin time elapsed");
  tree = render();
  collect(tree, byAttr("page-model-test"))[1].props.onClick({ stopPropagation() {} });
  await new Promise((resolve) => setTimeout(resolve, 520));
  tree = render();
  const marks = collect(tree, byAttr("page-model-test")).map((node) => node.props["data-mo-state"]);
  const testIcons = collect(tree, byAttr("page-model-test")).map((node) => {
    const found = collect(node, (child) => child.props && typeof child.props["data-icon"] === "string");
    return found.length === 1 ? found[0].props["data-icon"] : "missing";
  });
  expect(testIcons[0] === "check" && testIcons.indexOf("warn") !== -1,
    "each verdict must swap the kit glyph, got " + JSON.stringify(testIcons));
  /* The verdict tooltip replaces the hint, so it must be just as terse. */
  const verdictTitles = collect(tree, byAttr("page-model-test")).map((node) => node.props.title);
  expect(verdictTitles.every((title) => typeof title === "string" && title.length <= 18),
    "a verdict tooltip must stay a sentence fragment (<=18 chars), got " + JSON.stringify(verdictTitles));
  const lastTest = discovered[discovered.length - 1];
  expect(discovered.length === discoBefore + 2 && lastTest.request.provider === "gatewayA",
    "testing a model must ask the host about that route");
  /* a catalog-less route is only testable when the draft carries its endpoint, otherwise
     the host refuses with "ships no catalog for provider X" — the bug that made every
     test fail */
  expect(lastTest.request.baseURL === "https://gatewayA.example.com/v1",
    "the test must carry the route's baseURL: " + JSON.stringify(lastTest.request));
  expect(typeof collect(tree, byAttr("page-model-test"))[0].props.style.width === "number"
    && collect(tree, byAttr("page-model-test"))[0].props.style.width === collect(tree, byAttr("page-model-test"))[1].props.style.width,
    "the test button must keep one fixed size");
  /* both row actions are the same ghost box, so a verdict can never resize one of them */
  const testBox = collect(tree, byAttr("page-model-test"))[0].props.style;
  const trashBox = collect(tree, byAttr("page-model-delete"))[0].props.style;
  expect(testBox.height === trashBox.height && testBox.width === trashBox.width
    && testBox.height === 17 && testBox.width === 19,
    "the test and delete buttons must share the switch-height box, got " + JSON.stringify([testBox, trashBox]));
  expect(collect(tree, byAttr("page-model-delete"))[0].props.className.indexOf("dsh-mo-act-danger") !== -1,
    "the row delete keeps the danger colour");
  expect(String(testBox.background).indexOf("interactive-bg") !== -1
    && trashBox.background === "transparent",
    "the test button must read as a normal (tinted) button while the trash stays a transparent danger frame, got "
      + JSON.stringify([testBox.background, trashBox.background]));
  expect(collect(tree, byAttr("page-model-delete"))[0].props.style.borderStyle === "solid"
    && collect(tree, byAttr("page-model-delete"))[0].props.style.borderWidth === 1,
    "row actions need a visible rounded border");
  /* The user's report was precisely that these two did NOT match; pin the equality, not
     each number on its own. */
  const providerTrash = collect(tree, byAttr("page-provider-delete"))[0];
  expect(providerTrash !== undefined && providerTrash.props.style.width === trashBox.width
    && providerTrash.props.style.height === trashBox.height
    && providerTrash.props.style.borderColor === trashBox.borderColor,
    "both trash buttons must be the same box with the same red frame, got "
      + JSON.stringify([providerTrash && providerTrash.props.style, trashBox]));
  expect(String(trashBox.borderColor).indexOf("state-error") !== -1,
    "the row trash must share the provider trash's red frame, got " + String(trashBox.borderColor));
  expect(marks[0] === "ok" && marks.indexOf("miss") !== -1,
    "the verdict must be per model id (listed vs not listed), got " + JSON.stringify(marks));

  /* per-model delete: the rest of the list is written back */
  const opsBeforeModelDelete = mutations.length;
  collect(tree, byAttr("page-model-delete"))[0].props.onClick({ stopPropagation() {} });
  await tick();
  const write = mutations[mutations.length - 1];
  expect(mutations.length === opsBeforeModelDelete + 1 && write.ops.length === 1 && write.ops[0].path.join("/") === "providers/gatewayA/models",
    "deleting a model must write the models array: " + JSON.stringify(write));
  const remaining = write.ops[0].value.map((row) => row.id);
  expect(remaining.indexOf(modelIds[0]) === -1 && remaining.length === modelIds.length - 1,
    "the deleted model must leave the config: " + JSON.stringify(remaining));
}

/* the mode row must always be reachable: with every catalog provider already configured,
   the preset side is disabled instead of silently disappearing (that read as a missing
   feature in the real UI). */
{
  snapshot = { view: { writable: true, revision: 9, namespaces: [{ ns: "llm-pi-ai", revision: 9, value: { providers: { gatewayA: providerA, presetB: {}, presetA: {} } } }] } };
  tree = render();
  await tick();
  tree = render();
  collect(tree, byAttr("page-provider-add"))[0].props.onClick();
  tree = render();
  const modes = collect(tree, byAttr("add-mode-option"));
  expect(modes.length === 2, "the add mode row must stay visible, got " + modes.length);
  const catalogMode = modes.filter((node) => node.props["data-mo-id"] === "catalog")[0];
  expect(catalogMode !== undefined && catalogMode.props.disabled === true && String(catalogMode.props.title).length > 0,
    "with nothing addable the preset side must be disabled and explain why");
  expect(modes.filter((node) => node.props["data-mo-id"] === "custom")[0].props.disabled !== true,
    "the custom side must stay selectable");
  collect(tree, byAttr("add-cancel"))[0].props.onClick();
}

/* ---- reasoning selection repair --------------------------------------------
   A Session pins its effort (`model/selection`). Editing a model's reasoningEfforts
   changes the declaration, not the pin; DSH then rejects every later send with
   UNSUPPORTED_REASONING_EFFORT. The plugin repairs the pin through the official
   selectModel path (route only), so the next send falls back to the model default —
   no model re-selection, and the turn already in flight is untouched. */
{
  const emit = function (event) {
    const set = remoteEventHandlers.get(event);
    if (set) for (const handler of [...set]) handler();
  };
  const flush = async function () { await tick(); await tick(); };
  const reset = function () {
    pinnedSelections.clear();
    mainViewSessions.clear();
    selectModelCalls.length = 0;
  };
  /* The section face must hand the page a repairable bridge. */
  const faceProps = section().opts.inject();
  expect(typeof faceProps.bridge.reasoningRepair === "function",
    "the page must receive the reasoning-repair trigger");
  reset();
  modelCatalog.groups = [
    { id: "gatewayA", models: [{ id: "glm-4.6", reasoning: { efforts: [{ id: "high", name: "High" }] } }] }
  ];
  pinnedSelections.set("s-live", { provider: "gatewayA", model: "glm-4.6", reasoningEffort: "high" });
  mainViewSessions.add("s-live");

  /* The model still declares the level: no repair may touch the Session. */
  emit("llm/models-updated");
  await flush();
  expect(selectModelCalls.length === 0,
    "a pinned level the model still declares must never be rewritten");

  /* The level disappeared (inherit / renamed): repair to the default without an effort. */
  modelCatalog.groups = [{ id: "gatewayA", models: [{ id: "glm-4.6" }] }];
  emit("llm/models-updated");
  await flush();
  expect(selectModelCalls.length === 1,
    "a stale pinned level must be repaired, got " + selectModelCalls.length);
  const repair = selectModelCalls[0] || {};
  expect(repair.sessionId === "s-live" && repair.provider === "gatewayA" && repair.model === "glm-4.6"
    && repair.reasoningEffort === undefined,
    "the repair keeps the route and drops only the level, got " + JSON.stringify(repair));

  /* The repaired selection is clean: another sweep is a no-op. */
  emit("llm/models-updated");
  await flush();
  expect(selectModelCalls.length === 1, "a repaired Session must not be written twice");

  /* Background Sessions are repaired only when they become the main view. */
  pinnedSelections.set("s-background", { provider: "gatewayA", model: "glm-4.6", reasoningEffort: "high" });
  emit("llm/models-updated");
  await flush();
  expect(selectModelCalls.length === 1,
    "a background Session must not be rewritten silently, got " + selectModelCalls.length);
  mainViewSessions.add("s-background");
  for (const listener of [...sessionListListeners]) listener();
  await flush();
  expect(selectModelCalls.length === 2 && selectModelCalls[1].sessionId === "s-background",
    "opening a Session that still holds a stale level must repair it, got " + JSON.stringify(selectModelCalls));

  /* A refused write (another DSH instance owns the Session) is logged and skipped. */
  reset();
  pinnedSelections.set("s-held", { provider: "gatewayA", model: "glm-4.6", reasoningEffort: "high" });
  mainViewSessions.add("s-held");
  const officialSelect = scope.remote.session.selectModel;
  scope.remote.session.selectModel = async () => ({ ok: false, error: { code: "session/writer-held", message: "held" } });
  emit("llm/models-updated");
  await flush();
  scope.remote.session.selectModel = officialSelect;
  expect(selectModelCalls.length === 0, "a refused repair must be swallowed, not counted as a write");

  /* Saving models in this page asks for a sweep immediately; it must not wait for the
     host's models-updated event (the user's own edit is the common path). */
  reset();
  pinnedSelections.set("s-save", { provider: "gatewayA", model: "glm-4.6", reasoningEffort: "high" });
  mainViewSessions.add("s-save");
  modelCatalog.groups = [{ id: "gatewayA", models: [{ id: "glm-4.6" }] }];
  snapshot = { view: { writable: true, revision: 12, namespaces: [{ ns: "llm-pi-ai", revision: 12, value: { providers: { gatewayA: providerA } } }] } };
  if (typeof tree === "undefined") tree = render();
  tree = render();
  await tick();
  tree = render();
  collect(tree, byAttr("page-model-delete"))[0].props.onClick({ stopPropagation() {} });
  await flush();
  expect(selectModelCalls.some((call) => call.sessionId === "s-save"),
    "saving a model in this page must repair a stale pin without waiting for the host event");
  reset();
}

/* ---- per-model effort memory (composer) ------------------------------------
   DSH keeps one selection per Session, so picking a model drops its effort; this
   menu remembers the level per route/model instead, and drops it when the level is
   gone or the model stops declaring it. */
{
  const t = plugin.__test;
  expect(typeof t.effortForModel === "function" && typeof t.pickEffortFor === "function"
    && typeof t.readEffortMemory === "function" && typeof t.writeEffortMemory === "function",
    "the effort-memory helpers must be exposed to the harness");
  expect(t.effortMemoryKey("llm-pi-ai/gatewayA", "glm-4.6") === "gatewayA/glm-4.6",
    "memory keys must be namespace-free, like the other local keys");

  const model = { id: "glm-4.6", reasoning: { efforts: [{ id: "low" }, { id: "high" }], defaultEffort: "high" } };
  expect(t.effortForModel({ "gatewayA/glm-4.6": "low" }, "gatewayA", model).effort === "low",
    "a remembered level the model still declares must be restored");
  const stale = t.effortForModel({ "gatewayA/glm-4.6": "max" }, "gatewayA", model);
  expect(stale.stale === true && stale.effort === undefined,
    "a remembered level the model no longer declares must be dropped");

  expect(t.pickEffortFor({ "gatewayA/glm-4.6": "low" }, "gatewayA", model,
    { provider: "gatewayA", model: "glm-4.6", reasoningEffort: "high" }).effort === "high",
    "re-picking the current model keeps the live level");
  expect(t.pickEffortFor({ "gatewayA/glm-4.6": "low" }, "gatewayA", model,
    { provider: "gatewayA", model: "other" }).effort === "low",
    "switching back must restore the remembered level");
  expect(t.pickEffortFor({ "gatewayA/glm-4.6": null }, "gatewayA", model, null).effort === undefined,
    "an explicit Default must stay Default");
  expect(t.pickEffortFor({}, "gatewayA", model, null).effort === "high",
    "without memory the model default applies");
  expect(t.pickEffortFor({ "gatewayA/glm-4.6": "max" }, "gatewayA", model, null).effort === "high",
    "a stale remembered level falls back to the model default");

  const remembered = t.rememberEffortIn({}, "gatewayA", model, "low");
  expect(remembered["gatewayA/glm-4.6"] === "low",
    "choosing a level must be written to the memory");
  expect(t.rememberEffortIn(remembered, "gatewayA", model, undefined)["gatewayA/glm-4.6"] === null,
    "choosing Default must be remembered as an explicit default");

  t.writeEffortMemory({ "gatewayA/glm-4.6": "low", "gatewayA/glm-4.6~default": null });
  const roundTrip = t.readEffortMemory();
  expect(roundTrip["gatewayA/glm-4.6"] === "low" && roundTrip["gatewayA/glm-4.6~default"] === null,
    "the memory must round-trip through localStorage");
  store.set("dsh-model-organizer.effortByModel", "{not json");
  expect(Object.keys(t.readEffortMemory()).length === 0, "broken JSON in the memory key must not throw");
  store.delete("dsh-model-organizer.effortByModel");
}

/* ---- remembered provider-group expansion (composer) -----------------------
   Explicit open/closed choices are stored per browser; without one the current
   provider opens and every other group stays closed; search is view-only. */
{
  const t = plugin.__test;
  expect(typeof t.groupOpenIn === "function" && typeof t.readExpandedGroups === "function"
    && typeof t.writeExpandedGroups === "function",
    "the group-expansion helpers must be exposed to the harness");
  expect(t.groupOpenIn({}, "gatewayA", "gatewayA") === true,
    "without a stored choice the current provider must open");
  expect(t.groupOpenIn({}, "presetA", "gatewayA") === false,
    "without a stored choice other groups must stay closed");
  expect(t.groupOpenIn({ gatewayA: false }, "gatewayA", "gatewayA") === false,
    "an explicit collapse must win over the current-provider default");
  expect(t.groupOpenIn({ presetA: true }, "presetA", "gatewayA") === true,
    "an explicit expansion must be restored");
  t.writeExpandedGroups({ gatewayA: false, presetA: true, junk: 1 });
  const read = t.readExpandedGroups();
  expect(read.gatewayA === false && read.presetA === true && read.junk === undefined,
    "only boolean choices may be persisted, got " + JSON.stringify(read));
  store.set("dsh-model-organizer.expandedGroups", "{bad");
  expect(Object.keys(t.readExpandedGroups()).length === 0, "broken JSON in the expansion key must not throw");
  store.delete("dsh-model-organizer.expandedGroups");
}

/* ---- host half: official route discovery --------------------------------
   The shipped DeepSeek adapter registers no model discovery, so the client's test
   button has nothing to call. The host half registers one for the route's settings
   namespace; it asks the adapter for its model list, which is the adapter's own key
   check. An empty list must become an error, not a misleading "missing model". */
{
  const host = await import(new URL("../lib/index.js", import.meta.url));
  let registered = null;
  const models = [{ provider: "deepseek-official", id: "deepseek-flash", name: "DeepSeek-Flash", inputModalities: ["text"] }];
  const hostCtx = {
    llm: {
      registerModelDiscovery(ns, fn) { registered = { ns: ns, fn: fn }; return () => {}; },
      listModels: async (provider) => models.map((model) => Object.assign({}, model, { provider: provider }))
    },
    effect(fn) { const dispose = fn(); return () => { if (typeof dispose === "function") dispose(); }; },
    logger: { warn() {} }
  };
  host.apply(hostCtx);
  expect(registered !== null && registered.ns === "llm-deepseek",
    "the host half must register discovery for the official settings namespace");
  const listed = await registered.fn({ provider: "deepseek-official" });
  expect(listed.length === 1 && listed[0].id === "deepseek-flash"
    && listed[0].inputModalities.join("+") === "text",
    "the host discovery must pass the adapter's model list through: " + JSON.stringify(listed));
  hostCtx.llm.listModels = async () => [];
  let emptyThrew = false;
  try { await registered.fn({ provider: "deepseek-official" }); } catch (error) { emptyThrew = true; }
  expect(emptyThrew, "an empty adapter listing must surface as a failed check, not a missing model");
}

/* malformed entries in a hand-edited config must degrade to a blank row, not throw */
{
  const rows = plugin.__test.officialModelRows([null, 42, { id: "deepseek-flash" }]);
  expect(rows.length === 3 && rows[0].id === "" && rows[1].id === "" && rows[2].id === "deepseek-flash",
    "officialModelRows must tolerate null/non-object entries: " + JSON.stringify(rows.map((row) => row.id)));
}

officialPriority = -5;   /* the shipped entry may sit anywhere; ours must be relative */
const restarts = [];
const restartScope = Object.assign({}, scope, {
  slots: Object.assign({}, scope.slots, {
    register(opts, comp) { restarts.push({ opts, comp }); return () => {}; }
  })
});
plugin.apply({
  effect(fn) { const dispose = fn(); return typeof dispose === "function" ? dispose : () => {}; },
  inject(names, cb) { cb(restartScope); },
  locale: ctx.locale,
  logger: { warn() {}, info() {} }
});
const restartSection = restarts.filter((entry) => entry.opts.name === "settings.section").pop();
expect(restartSection !== undefined && restartSection.opts.priority === -6,
  "a fresh activation must win the cell RELATIVE to the shipped priority (-5 - 1), got "
    + (restartSection === undefined ? "none" : restartSection.opts.priority));
officialPriority = 0;
  /* reorder must not reset the selection, and a second drag must still commit */
{
  snapshot = { view: { writable: true, revision: 4, namespaces: [
    { ns: "llm-pi-ai", revision: 4, value: { providers: { gatewayA: providerA, gatewayB: providerB, presetA: providerC } } }
  ] } };
  store.set("dsh-model-organizer.providerOrder", JSON.stringify(["gatewayA", "gatewayB", "presetA"]));
  tree = render();
  await tick();
  tree = render();
  collect(tree, (node) => node.props && node.props["data-mo"] === "page-provider" && node.props["data-mo-id"] === "gatewayA")[0].props.onClick();
  tree = render();
  const rows = () => collect(tree, byAttr("page-provider")).filter((row) => row.props["data-mo-official"] !== "true");
  const dragStart = (row) => row.props.onDragStart({ dataTransfer: { setData() {}, effectAllowed: "" }, currentTarget: { blur() {}, getBoundingClientRect() { return { top: 0, height: 20 }; } } });
  const dragOver = (row, y) => row.props.onDragOver({ preventDefault() {}, clientY: y, currentTarget: { getBoundingClientRect() { return { top: 0, height: 20, left: 0, width: 100 }; } } });
  const drop = (row) => row.props.onDrop({ preventDefault() {}, currentTarget: { blur() {} } });

  dragStart(rows()[0]);
  dragOver(rows()[1], 30);
  drop(rows()[0]);
  tree = render();
  await tick();
  tree = render();
  expect(rows().map((row) => row.props["data-mo-id"]).join("|") === "gatewayB|gatewayA|presetA",
    "the first drag must reorder the rail, got " + rows().map((row) => row.props["data-mo-id"]).join("|"));
  expect(flattenText(collect(tree, byAttr("page-detail"))[0]).join(" ").indexOf("示例网关 A") !== -1,
    "reordering must not reset the selected provider to the first row");
  expect(JSON.parse(store.get("dsh-model-organizer.providerOrder")).join("|") === "gatewayB|gatewayA|presetA",
    "the new order must persist to localStorage");

  dragStart(rows()[0]);
  dragOver(rows()[1], 30);
  drop(rows()[0]);
  tree = render();
  await tick();
  tree = render();
  expect(rows().map((row) => row.props["data-mo-id"]).join("|") === "gatewayA|gatewayB|presetA",
    "a second drag must still reorder, got " + rows().map((row) => row.props["data-mo-id"]).join("|"));
  expect(flattenText(collect(tree, byAttr("page-detail"))[0]).join(" ").indexOf("示例网关 A") !== -1,
    "the second drag must keep the selected provider");
}

/* ---- editing a pi-ai model: hidden fields and exact capacities survive --------
   K/M is display-only: decimal exact multiples keep DSH spelling, while binary-exact
   values show as 1M/128K. A dialog save must still write 1048576 / 131072 unchanged
   and never drop fields the dialog does not show (compat, ...). */
{
  snapshot = { view: { writable: true, revision: 5, namespaces: [
    { ns: "llm-pi-ai", revision: 5, value: { providers: { preserveG: {
      displayName: "保真网关", api: "openai-completions", baseURL: "https://preserve.example.com/v1", apiKeyEnv: "PRESERVEG_API_KEY",
      models: [{ id: "exact-model", name: "Exact", contextWindow: 1048576, maxTokens: 131072, input: ["text", "image"],
        compat: { supportsStore: false, supportsReasoningEffort: true }, reasoningEfforts: { off: null, high: "high" } }]
    } } } }
  ] } };
  tree = render();
  await tick();
  tree = render();
  const exactRow = () => collect(tree, byAttr("page-model")).filter((row) => row.props["data-mo-id"] === "exact-model")[0];
  expect(exactRow() !== undefined, "the exact-capacity fixture must render its model row");
  exactRow().props.onClick();
  tree = render();
  expect(collect(tree, byAttr("model-dialog-context"))[0].props.value === "1M"
    && collect(tree, byAttr("model-dialog-max"))[0].props.value === "128K",
    "binary-exact capacities must be shown as 128K/1M, never rounded to 131K");
  const beforeKeep = mutations.length;
  collect(tree, byAttr("model-dialog-name"))[0].props.onChange({ target: { value: "Exact 2" } });
  tree = render();
  collect(tree, byAttr("model-dialog-save"))[0].props.onClick();
  await tick();
  tree = render();
  const keepWrite = mutations[mutations.length - 1];
  const kept = keepWrite && keepWrite.ops[0].value[0];
  expect(mutations.length === beforeKeep + 1 && kept !== undefined && kept.name === "Exact 2",
    "the name edit must be written exactly once: " + JSON.stringify(keepWrite && keepWrite.ops));
  expect(kept.contextWindow === 1048576 && kept.maxTokens === 131072,
    "an untouched K/M field must keep the exact stored integer, not the display rounding: " + JSON.stringify(kept));
  expect(kept.compat && kept.compat.supportsStore === false && kept.compat.supportsReasoningEffort === true
    && kept.reasoningEfforts && kept.reasoningEfforts.off === null && kept.reasoningEfforts.high === "high",
    "fields the dialog does not show (compat, reasoningEfforts values) must survive a save: " + JSON.stringify(kept));

  /* Changing one capacity writes the typed value; the untouched one stays exact. */
  exactRow().props.onClick();
  tree = render();
  collect(tree, byAttr("model-dialog-context"))[0].props.onChange({ target: { value: "2M" } });
  tree = render();
  collect(tree, byAttr("model-dialog-save"))[0].props.onClick();
  await tick();
  tree = render();
  const changed = mutations[mutations.length - 1].ops[0].value[0];
  expect(changed.contextWindow === 2000000 && changed.maxTokens === 131072 && changed.compat !== undefined,
    "a typed capacity must replace the old one while the other exact value/hidden fields stay: " + JSON.stringify(changed));
}

/* ---- auto-fetched modalities: absent stays Inherit, known catalog data prefills ----
   DSH reports inputModalities only when known; /models for a custom gateway usually
   omits it. Treating absent as false used to write input:["text"] into a vision-capable route. */
{
  const originalDiscover = scope.remote.llm.discoverModels;
  const originalCatalogGroups = modelCatalog.groups;
  try {
    modelCatalog.groups = [
      { id: "catalog-hint", models: [
        { id: "from-catalog-vision", inputModalities: ["text", "image"] },
        { id: "from-catalog-text", inputModalities: ["text"] }
      ] }
    ];
    snapshot = { view: { writable: true, revision: 6, namespaces: [
      { ns: "llm-pi-ai", revision: 6, value: { providers: { fetchUnknownG: {
        displayName: "无模态网关", api: "openai-completions", baseURL: "https://unknown.example.com/v1", apiKeyEnv: "FETCHUNKNOWNG_API_KEY",
        models: [{ id: "existing-model", input: ["text", "image"] }]
      } } } }
    ] } };
    scope.remote.llm.discoverModels = async () => ({ ok: true, value: [
      { id: "reported-vision", name: "Reported Vision", contextWindow: 131072, maxTokens: 131064, inputModalities: ["text", "image"] },
      { id: "reported-text", contextWindow: 128000, inputModalities: ["text"] },
      { id: "from-catalog-vision", contextWindow: 64000 },
      { id: "from-catalog-text", contextWindow: 64000 },
      { id: "unknown-vision", name: "Unknown Model", contextWindow: 131072, maxTokens: 8192 }
    ] });
    tree = render();
    await tick();
    tree = render();
    expect(collect(tree, byAttr("page-model")).filter((row) => row.props["data-mo-id"] === "existing-model").length === 1,
      "the fetch/tri-state fixture must render its saved model");
    collect(tree, byAttr("page-models-fetch"))[0].props.onClick();
    await tick();
    tree = render();
    const fetchItem = (id) => collect(tree, byAttr("fetch-item")).filter((item) => item.props["data-mo-id"] === id)[0];
    expect(fetchItem("unknown-vision") !== undefined && fetchItem("from-catalog-vision") !== undefined,
      "the gateway plus catalog-hint candidates must be listed");
    const fetchItemText = (id) => (fetchItem(id) ? flattenText(fetchItem(id)).join(" ") : "");
    expect(fetchItemText("unknown-vision").indexOf("图片能力未报告") !== -1,
      "a model without reported modalities must be marked unknown, not silently text-only");
    expect(fetchItemText("from-catalog-vision").indexOf("图片能力未报告") === -1
      && fetchItemText("from-catalog-vision").indexOf("视觉") !== -1,
      "a catalog-known vision model must be prefilled as vision");
    expect(fetchItemText("from-catalog-text").indexOf("图片能力未报告") === -1,
      "a catalog-known text-only model must not be marked unknown");
    expect(fetchItemText("reported-vision").indexOf("128K") !== -1
      && fetchItemText("reported-vision").indexOf("131K") === -1
      && fetchItemText("reported-vision").indexOf("131072") === -1,
      "a fetched 128KiB/binary capacity must be displayed as 128K, not decimal 131K or raw 131072");
    expect(fetchItemText("reported-text").indexOf("128K") !== -1,
      "an exact decimal multiple may still be shown as K (128000 -> 128K)");
    expect(collect(tree, byAttr("fetch-input-hint")).length === 1
      && flattenText(collect(tree, byAttr("fetch-input-hint"))[0]).join(" ").indexOf("不会写成仅文本") !== -1,
      "the picker must explain that unreported capabilities stay Inherit");
    const beforeAdoptUnknown = mutations.length;
    collect(tree, byAttr("fetch-adopt"))[0].props.onClick();
    await tick();
    tree = render();
    const adoptedWrite = mutations[mutations.length - 1];
    expect(mutations.length === beforeAdoptUnknown + 1 && adoptedWrite !== undefined
      && adoptedWrite.ns === "llm-pi-ai" && adoptedWrite.ops[0].path.join("/") === "providers/fetchUnknownG/models",
      "adopting fetched models is still one models set");
    const adoptedModels = adoptedWrite ? adoptedWrite.ops[0].value : [];
    const adoptedModel = (id) => adoptedModels.filter((model) => model.id === id)[0];
    const inputOf = (model) => (model !== undefined && Array.isArray(model.input) ? model.input.join(",") : undefined);
    expect(inputOf(adoptedModel("existing-model")) === "text,image",
      "the already saved model keeps its declared modalities");
    expect(adoptedModel("unknown-vision") !== undefined && !("input" in adoptedModel("unknown-vision"))
      && adoptedModel("unknown-vision").contextWindow === 131072,
      "an unreported model must be written without input while keeping exact capacity: " + JSON.stringify(adoptedModel("unknown-vision")));
    expect(inputOf(adoptedModel("reported-vision")) === "text,image"
      && inputOf(adoptedModel("reported-text")) === "text",
      "explicitly reported modalities must be written as reported");
    expect(adoptedModel("reported-vision").contextWindow === 131072
      && adoptedModel("reported-vision").maxTokens === 131064
      && adoptedModel("reported-text").contextWindow === 128000,
      "displaying 131072 as 128K / 131064 as 127.99K must not rewrite the stored integers: "
        + JSON.stringify(adoptedModel("reported-vision")) + " / " + JSON.stringify(adoptedModel("reported-text")));
    expect(inputOf(adoptedModel("from-catalog-vision")) === "text,image"
      && inputOf(adoptedModel("from-catalog-text")) === "text",
      "catalog-known modalities must prefill fetched candidates");

    /* A saved model without input opens as Inherit; explicitly choosing Text only writes it. */
    snapshot = { view: { writable: true, revision: 7, namespaces: [
      { ns: "llm-pi-ai", revision: 7, value: { providers: { inheritG: {
        displayName: "继承网关", api: "openai-completions", baseURL: "https://inherit.example.com/v1", apiKeyEnv: "INHERITG_API_KEY",
        models: [
          { id: "inherit-model", name: "Inherit Model" },
          { id: "strata-shape", name: "Strata Shape", contextWindow: 131072, maxTokens: 131064 }
        ]
      } } } }
    ] } };
    tree = render();
    await tick();
    tree = render();
    const inheritRow = () => collect(tree, byAttr("page-model")).filter((row) => row.props["data-mo-id"] === "inherit-model")[0];
    expect(inheritRow() !== undefined && flattenText(inheritRow()).join(" ").indexOf("继承") !== -1,
      "a model without an explicit input list must show Inherit in the list");
    inheritRow().props.onClick();
    tree = render();
    expect(collect(tree, byAttr("model-dialog-input-option")).filter((node) => node.props["aria-checked"] === "true").map((node) => node.props["data-mo-id"]).join(",") === "inherit",
      "a stored model without input must open the dialog on Inherit");
    const beforeTextOnly = mutations.length;
    collect(tree, byAttr("model-dialog-input-option")).filter((node) => node.props["data-mo-id"] === "text")[0].props.onClick();
    tree = render();
    expect(collect(tree, byAttr("model-dialog-input-option")).filter((node) => node.props["aria-checked"] === "true").map((node) => node.props["data-mo-id"]).join(",") === "text",
      "choosing Text only must make it the active input mode");
    collect(tree, byAttr("model-dialog-save"))[0].props.onClick();
    await tick();
    tree = render();
    const textOnlyWrite = mutations[mutations.length - 1];
    const textOnlyModel = textOnlyWrite && textOnlyWrite.ops && textOnlyWrite.ops[0].value ? textOnlyWrite.ops[0].value[0] : undefined;
    expect(mutations.length === beforeTextOnly + 1 && textOnlyModel !== undefined
      && Array.isArray(textOnlyModel.input) && textOnlyModel.input.join(",") === "text",
      "explicitly choosing Text only must write input:[text]: " + JSON.stringify(textOnlyModel));

    /* Strata reports context 131072 and output cap 131064 (context - its 8-token slack). Both
       must use the same K/M display standard so the output never looks larger than the context. */
    const strataRow = () => collect(tree, byAttr("page-model")).filter((row) => row.props["data-mo-id"] === "strata-shape")[0];
    const strataRowText = strataRow() ? flattenText(strataRow()).join(" ") : "";
    expect(strataRowText.indexOf("128K") !== -1 && strataRowText.indexOf("127.99K") !== -1,
      "the Strata row must show context 128K and max output 127.99K, got " + strataRowText);
    strataRow().props.onClick();
    tree = render();
    expect(collect(tree, byAttr("model-dialog-context"))[0].props.value === "128K"
      && collect(tree, byAttr("model-dialog-max"))[0].props.value === "127.99K",
      "the Strata dialog must abbreviate 131072 -> 128K and 131064 -> 127.99K, got "
        + collect(tree, byAttr("model-dialog-context"))[0].props.value + " / " + collect(tree, byAttr("model-dialog-max"))[0].props.value);
    collect(tree, byAttr("model-dialog-cancel"))[0].props.onClick();
    tree = render();

    /* New-provider draft fetch uses the same tri-state path; Create must not turn unknown into text-only. */
    tree = render();
    collect(tree, byAttr("page-provider-add"))[0].props.onClick();
    tree = render();
    collect(tree, byAttr("add-route"))[0].props.onChange({ target: { value: "unknownDraft" } });
    tree = render();
    collect(tree, byAttr("add-base-url"))[0].props.onChange({ target: { value: "https://unknown-draft.example.com/v1" } });
    tree = render();
    collect(tree, byAttr("add-fetch"))[0].props.onClick();
    await tick();
    tree = render();
    expect(collect(tree, byAttr("fetch-item")).length === 5, "draft discovery must list the gateway models");
    collect(tree, byAttr("fetch-adopt"))[0].props.onClick();
    tree = render();
    const draftItems = collect(tree, byAttr("add-model-item"));
    expect(draftItems.filter((item) => item.props["data-mo-id"] === "unknown-vision").length === 1,
      "draft adoption must keep the unknown candidate");
    const beforeCreateUnknown = mutations.length;
    collect(tree, byAttr("add-submit"))[0].props.onClick();
    await tick();
    tree = render();
    const createUnknownWrite = mutations[mutations.length - 1];
    expect(mutations.length === beforeCreateUnknown + 1 && createUnknownWrite !== undefined
      && createUnknownWrite.ops[0].path.join("/") === "providers/unknownDraft",
      "the new route must be created");
    const createdUnknownModels = createUnknownWrite && createUnknownWrite.ops[0].value ? createUnknownWrite.ops[0].value.models : [];
    const createdUnknown = createdUnknownModels.filter((model) => model.id === "unknown-vision")[0];
    const createdCatVision = createdUnknownModels.filter((model) => model.id === "from-catalog-vision")[0];
    expect(createdUnknown !== undefined && !("input" in createdUnknown),
      "a new provider's auto-fetched unknown model must inherit, not be written text-only: " + JSON.stringify(createdUnknown));
    expect(createdCatVision !== undefined && Array.isArray(createdCatVision.input) && createdCatVision.input.join(",") === "text,image",
      "a new provider's catalog-known vision model must be prefilled");
  } finally {
    scope.remote.llm.discoverModels = originalDiscover;
    modelCatalog.groups = originalCatalogGroups;
  }
}

/* ---- 插件配置项：默认显示官方模型界面 -------------------------------------- */
{
  const configSeat = registrations.filter((row) => row.opts.name === "plugins.bundle.config").pop();
  expect(configSeat !== undefined && configSeat.opts.key === "@nimoxie/dsh-model-organizer",
    "the bundle config slot must be registered under this package's name");
  expect(store.get("dsh-model-organizer.showOfficialByDefault") === undefined,
    "the default-official preference must start unset (unchecked)");
  let configTree = resolve(configSeat.comp({ t: bind("model-organizer") }), "plugin-config");
  let configBox = collect(configTree, byAttr("config-show-official"))[0];
  expect(configBox !== undefined && configBox.props.type === "checkbox" && configBox.props.checked === false,
    "the plugin config must show an unchecked checkbox by default");
  expect(flattenText(configTree).join(" ").indexOf("默认显示官方模型界面") !== -1,
    "the config item must carry its label");
  /* 勾选：立即生效（让官方页赢），并落 localStorage。 */
  fakeDocument.querySelectorAll = () => [];
  configBox.props.onChange({ target: { checked: true } });
  configTree = resolve(configSeat.comp({ t: bind("model-organizer") }), "plugin-config");
  configBox = collect(configTree, byAttr("config-show-official"))[0];
  expect(configBox.props.checked === true && store.get("dsh-model-organizer.showOfficialByDefault") === "true",
    "checking the config item must persist and show as checked");
  let latestSection = registrations.filter((row) => row.opts.name === "settings.section").pop();
  expect(latestSection.opts.priority === officialPriority + 1,
    "checking the item must hand the Models cell over to the official page, got " + latestSection.opts.priority);
  /* 取消勾选：回到本插件页（默认）。 */
  configBox.props.onChange({ target: { checked: false } });
  configTree = resolve(configSeat.comp({ t: bind("model-organizer") }), "plugin-config");
  configBox = collect(configTree, byAttr("config-show-official"))[0];
  expect(configBox.props.checked === false && store.get("dsh-model-organizer.showOfficialByDefault") === "false",
    "unchecking the config item must persist and show as unchecked");
  latestSection = registrations.filter((row) => row.opts.name === "settings.section").pop();
  expect(latestSection.opts.priority === officialPriority - 1,
    "unchecking the item must let this plugin's page win again, got " + latestSection.opts.priority);

  /* 勾选状态下，临时点回本插件页后关闭设置：应按偏好回到官方页，而不是写死本插件页。 */
  store.set("dsh-model-organizer.showOfficialByDefault", "true");
  fakeDocument.querySelectorAll = (selector) => (selector === "button" ? navCells.concat(decoyCells) : []);
  observers.forEach((observer) => observer.cb());
  fakeDocument.querySelectorAll = () => [];
  const beforeClosingWithOfficialDefault = registrations.filter((row) => row.opts.name === "settings.section").length;
  observers.forEach((observer) => observer.cb());
  await tick();
  const afterClosingWithOfficialDefault = registrations.filter((row) => row.opts.name === "settings.section").length;
  latestSection = registrations.filter((row) => row.opts.name === "settings.section").pop();
  expect(afterClosingWithOfficialDefault === beforeClosingWithOfficialDefault + 1 && latestSection.opts.priority === officialPriority + 1,
    "closing settings with the official-page preference must restore the official default, got "
      + latestSection.opts.priority + " / +" + (afterClosingWithOfficialDefault - beforeClosingWithOfficialDefault));
  /* 把现场恢复为未勾选，避免影响后面的激活检查。 */
  configBox = collect(resolve(configSeat.comp({ t: bind("model-organizer") }), "plugin-config"), byAttr("config-show-official"))[0];
  configBox.props.onChange({ target: { checked: false } });
  expect(store.get("dsh-model-organizer.showOfficialByDefault") === "false", "restore unchecked preference");
  expect(registrations.filter((row) => row.opts.name === "settings.section").pop().opts.priority === officialPriority - 1,
    "restoring the unchecked preference must re-take the Models cell");

  /* 全新激活：偏好为 true 时必须以官方页为默认（优先级比 shipped 高 1），且与 shipped 的绝对优先级无关。 */
  store.set("dsh-model-organizer.showOfficialByDefault", "true");
  officialPriority = -5;
  const beforeActivation = restarts.length;
  plugin.apply({
    effect(fn) { const dispose = fn(); return typeof dispose === "function" ? dispose : () => {}; },
    inject(names, cb) { cb(restartScope); },
    locale: ctx.locale,
    logger: { warn() {}, info() {} }
  });
  const preferredActivation = restarts.slice(beforeActivation).filter((row) => row.opts.name === "settings.section").pop();
  expect(preferredActivation !== undefined && preferredActivation.opts.priority === officialPriority + 1,
    "a fresh activation with the preference checked must let the shipped page win (shipped " + officialPriority + " + 1), got "
      + (preferredActivation === undefined ? "none" : preferredActivation.opts.priority));
  officialPriority = 0;
  store.delete("dsh-model-organizer.showOfficialByDefault");
}

console.log("smoke: 3 seats + plugin config, read-only official rows, single-line model rows + details dialog + dialog focus trap, single-mutate model writes, fetch picker, add-provider, panel head with <2 providers, priority handover, settings/credential writes verified, reasoning-level repair verified, per-model effort memory verified, group expansion memory verified, built-in route editing verified, official route discovery verified, official row counts/badge verified, selection indicator verified, provider display-name editing verified, default-official preference verified, model field/capacity preservation verified, exact capacity display verified, unified K/M capacity display verified, auto-fetched modality inheritance verified");
if (failures.length > 0) {
  console.error("FAIL\n - " + failures.join("\n - "));
  process.exitCode = 1;
}
