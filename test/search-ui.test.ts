import test from "node:test";
import assert from "node:assert/strict";
import type { FileEntry } from "../src/shared/types";

class FakeElement {
  children: FakeElement[] = [];
  listeners: Record<string, () => void> = {};
  attributes: Record<string, string> = {};
  dataset: Record<string, string> = {};
  textContent: string | null = "";
  className = "";
  value = "";
  checked = false;
  disabled = false;
  indeterminate = false;
  type = "";
  title = "";
  src = "";
  alt = "";
  classList = { add() {}, remove() {}, toggle() {} };
  constructor(readonly tagName = "div") {}
  append(...children: FakeElement[]) {
    this.children.push(...children);
  }
  replaceChildren(...children: FakeElement[]) {
    this.children = children;
  }
  addEventListener(type: string, callback: () => void) {
    this.listeners[type] = callback;
  }
  setAttribute(name: string, value: string) {
    this.attributes[name] = value;
  }
  removeAttribute(name: string) {
    delete this.attributes[name];
  }
  querySelector() {
    return null;
  }
  click() {
    this.listeners.click?.();
  }
  dispatch(type: string) {
    this.listeners[type]?.();
  }
}

test("search selects only visible results and shortcuts open a new folder with search cleared", async () => {
  const originalDocument = globalThis.document;
  const originalWindow = globalThis.window;
  const originalInterval = globalThis.setInterval;
  const elements = new Map<string, FakeElement>();
  const get = (id: string) => {
    if (!elements.has(id)) elements.set(id, new FakeElement());
    return elements.get(id)!;
  };
  const shortcuts = [
    "/sdcard",
    "/sdcard/Download",
    "/sdcard/DCIM",
    "/sdcard/Pictures",
    "/sdcard/Documents",
  ].map((dir) => {
    const item = new FakeElement("button");
    item.dataset.directory = dir;
    return item;
  });
  const calls: string[] = [];
  let deleted: string[] = [];
  const entry = (name: string, dir = false): FileEntry => ({
    name,
    path: `/sdcard/${name}`,
    isDirectory: dir,
    modifiedAt: null,
  });
  const api = {
    devices: async () => [
      { serial: "test", state: "device", model: "Phone", emulator: false },
    ],
    files: async (_serial: string, dir: string) => {
      calls.push(dir);
      return dir === "/sdcard"
        ? [entry("Photo.jpg"), entry("Report.pdf"), entry("DCIM", true)]
        : [
            {
              name: "Camera",
              path: "/sdcard/DCIM/Camera",
              isDirectory: true,
              modifiedAt: null,
            },
          ];
    },
    isMirroring: async () => false,
    onMirrorState() {},
    onConfirmation() {},
    onTransferProgress() {},
    removeEntries: async (
      _serial: string,
      _dir: string,
      entries: FileEntry[],
    ) => {
      deleted = entries.map((item) => item.name);
      return { canceled: true };
    },
  };
  const documentStub = {
    addEventListener: () => {},
    getElementById: get,
    createElement: (tag: string) => new FakeElement(tag),
    querySelector: (selector: string) =>
      selector.startsWith("#") ? get(selector.slice(1)) : null,
    querySelectorAll: (selector: string) =>
      selector === "[data-directory]"
        ? shortcuts
        : selector === ".file-select"
          ? get("files").children.map((row) => row.children[0])
          : [],
  };
  try {
    globalThis.document = documentStub as unknown as Document;
    globalThis.window = { anbridge: api } as unknown as Window &
      typeof globalThis;
    globalThis.setInterval = (() => 0) as unknown as typeof setInterval;
    await import("../src/renderer.js");
    await new Promise<void>((resolve) => setImmediate(resolve));
    get("devices").children[0].click();
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal(get("files").children.length, 3);
    get("file-search").value = "PHOTO";
    get("file-search").dispatch("input");
    assert.equal(get("files").children.length, 1);
    get("select-all").checked = true;
    get("select-all").dispatch("change");
    get("batch-delete").click();
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.deepEqual(deleted, ["Photo.jpg"]);
    shortcuts[2].click();
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.deepEqual(calls, ["/sdcard", "/sdcard/DCIM"]);
    assert.equal(get("file-search").value, "");
    assert.equal(get("selection-count").textContent, "已选择 0 项");
    assert.equal(
      get("files").children[0].children[1].children[1].textContent,
      "Camera",
    );
    assert.equal(shortcuts[2].attributes["aria-current"], "location");
  } finally {
    globalThis.document = originalDocument;
    globalThis.window = originalWindow;
    globalThis.setInterval = originalInterval;
  }
});
