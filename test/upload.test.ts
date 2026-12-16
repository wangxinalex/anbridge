import test from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import * as adbModule from "../src/adb";

test("uploads multiple files, asking before replacing an existing file", async () => {
  const upload = (
    adbModule as typeof adbModule & {
      uploadFiles?: (
        serial: string,
        dir: string,
        files: string[],
        confirm: (name: string) => Promise<boolean>,
      ) => Promise<number>;
    }
  ).uploadFiles;
  assert.equal(typeof upload, "function", "uploadFiles should be available");
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "anbridge-upload-"));
  const oldAdb = process.env.ADB_PATH;
  try {
    const source = path.join(root, "source");
    const destination = path.join(root, "device");
    await fs.mkdir(source);
    await fs.mkdir(destination);
    await fs.writeFile(path.join(source, "a.txt"), "new a");
    await fs.writeFile(path.join(source, "b's.txt"), "new b");
    await fs.writeFile(path.join(destination, "a.txt"), "old a");
    const fakeAdb = path.join(root, "adb");
    await fs.writeFile(
      fakeAdb,
      '#!/bin/sh\nshift 2\nif [ "$1" = shell ]; then exec sh -c "$2"; fi\nif [ "$1" = push ]; then exec cp "$2" "$3"; fi\nexit 1\n',
      { mode: 0o755 },
    );
    process.env.ADB_PATH = fakeAdb;
    const asked: string[] = [];
    const count = await upload!(
      "device",
      destination,
      [path.join(source, "a.txt"), path.join(source, "b's.txt")],
      async (name) => {
        asked.push(name);
        return false;
      },
    );
    assert.equal(count, 1);
    assert.deepEqual(asked, ["a.txt"]);
    assert.equal(
      await fs.readFile(path.join(destination, "a.txt"), "utf8"),
      "old a",
    );
    assert.equal(
      await fs.readFile(path.join(destination, "b's.txt"), "utf8"),
      "new b",
    );
  } finally {
    if (oldAdb === undefined) delete process.env.ADB_PATH;
    else process.env.ADB_PATH = oldAdb;
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("rejects a batch containing a directory before sending any file", async () => {
  const upload = (
    adbModule as typeof adbModule & {
      uploadFiles?: (
        serial: string,
        dir: string,
        files: string[],
        confirm: (name: string) => Promise<boolean>,
      ) => Promise<number>;
    }
  ).uploadFiles;
  assert.equal(typeof upload, "function", "uploadFiles should be available");
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "anbridge-upload-dir-"));
  try {
    const file = path.join(root, "file.txt");
    await fs.writeFile(file, "data");
    await assert.rejects(
      upload!("device", "/sdcard", [file, root], async () => true),
      /文件夹/,
    );
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("refuses to upload a file over a device directory with the same name", async () => {
  const root = await fs.mkdtemp(
    path.join(os.tmpdir(), "anbridge-upload-conflict-"),
  );
  const oldAdb = process.env.ADB_PATH;
  try {
    const source = path.join(root, "source");
    const destination = path.join(root, "device");
    await fs.mkdir(source);
    await fs.mkdir(destination);
    await fs.writeFile(path.join(source, "folder"), "data");
    await fs.mkdir(path.join(destination, "folder"));
    const executable = path.join(root, "adb");
    await fs.writeFile(
      executable,
      '#!/bin/sh\nshift 2\nif [ "$1" = shell ]; then exec sh -c "$2"; fi\nif [ "$1" = push ]; then exec cp "$2" "$3"; fi\nexit 1\n',
      { mode: 0o755 },
    );
    process.env.ADB_PATH = executable;
    let asked = false;
    await assert.rejects(
      adbModule.uploadFiles(
        "device",
        destination,
        [path.join(source, "folder")],
        async () => {
          asked = true;
          return true;
        },
      ),
      /同名文件夹/,
    );
    assert.equal(asked, false);
    assert.deepEqual(await fs.readdir(path.join(destination, "folder")), []);
  } finally {
    if (oldAdb === undefined) delete process.env.ADB_PATH;
    else process.env.ADB_PATH = oldAdb;
    await fs.rm(root, { recursive: true, force: true });
  }
});
