import test from "node:test";
import assert from "node:assert/strict";
import type { FileEntry } from "../src/shared/types";
import { FileSearch } from "../src/file-search";

type BrowserModel = {
  visible(): FileEntry[];
  setEntries(entries: FileEntry[]): void;
  setQuery(query: string): void;
  selectAll(checked: boolean): void;
  selectedEntries(): FileEntry[];
};

function createModel(): BrowserModel {
  return new FileSearch();
}

const entries: FileEntry[] = [
  {
    name: "Photo.JPG",
    path: "/sdcard/Photo.JPG",
    isDirectory: false,
    modifiedAt: null,
  },
  {
    name: "Photos",
    path: "/sdcard/Photos",
    isDirectory: true,
    modifiedAt: null,
  },
  {
    name: "cafe\u0301.txt",
    path: "/sdcard/cafe\u0301.txt",
    isDirectory: false,
    modifiedAt: null,
  },
  {
    name: "report.pdf",
    path: "/sdcard/report.pdf",
    isDirectory: false,
    modifiedAt: null,
  },
];

test("search filters current files and folders regardless of case and Unicode normalization", () => {
  const model = createModel();
  model.setEntries(entries);
  model.setQuery(" PHoTo ");
  assert.deepEqual(
    model.visible().map((entry) => entry.name),
    ["Photo.JPG", "Photos"],
  );
  model.setQuery("café");
  assert.deepEqual(
    model.visible().map((entry) => entry.name),
    ["cafe\u0301.txt"],
  );
  model.setQuery("   ");
  assert.equal(model.visible().length, 4);
});

test("select all targets only search results and changing the query clears selection", () => {
  const model = createModel();
  model.setEntries(entries);
  model.setQuery("photo");
  model.selectAll(true);
  assert.deepEqual(
    model.selectedEntries().map((entry) => entry.name),
    ["Photo.JPG", "Photos"],
  );
  model.setQuery("report");
  assert.deepEqual(model.selectedEntries(), []);
  model.selectAll(true);
  assert.deepEqual(
    model.selectedEntries().map((entry) => entry.name),
    ["report.pdf"],
  );
  model.setEntries(entries);
  assert.deepEqual(model.selectedEntries(), []);
  assert.deepEqual(
    model.visible().map((entry) => entry.name),
    ["report.pdf"],
  );
});
