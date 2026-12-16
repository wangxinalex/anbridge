import test from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import * as adb from "../src/adb";
import type { EntryInfo } from "../src/shared/types";

type DownloadBatch = (
  serial: string,
  dir: string,
  entries: EntryInfo[],
  destination: string,
  options: {
    signal: AbortSignal;
    onFile: (entry: EntryInfo, index: number, total: number) => void;
    onProgress: (percent: number) => void;
  },
) => Promise<number>;
type DeleteBatch = (
  serial: string,
  dir: string,
  entries: EntryInfo[],
) => Promise<void>;
const options = () => ({
  signal: new AbortController().signal,
  onFile: () => {},
  onProgress: () => {},
});

test("batch download rejects an existing target before transferring any entry", async () => {
  const download = (adb as typeof adb & { downloadEntries?: DownloadBatch })
    .downloadEntries;
  assert.equal(typeof download, "function");
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "anbridge-batch-"));
  const oldAdb = process.env.ADB_PATH;
  try {
    const executable = path.join(root, "adb");
    await fs.writeFile(executable, `#!/bin/sh\ntouch '${root}/called'\n`, {
      mode: 0o755,
    });
    process.env.ADB_PATH = executable;
    const dest = path.join(root, "target");
    await fs.mkdir(dest);
    await fs.writeFile(path.join(dest, "b"), "keep");
    await assert.rejects(
      download!(
        "device",
        "/sdcard",
        [
          { name: "a", path: "/sdcard/a", isDirectory: false },
          { name: "b", path: "/sdcard/b", isDirectory: false },
        ],
        dest,
        options(),
      ),
      /已存在/,
    );
    await assert.rejects(fs.access(path.join(root, "called")), {
      code: "ENOENT",
    });
    assert.equal(await fs.readFile(path.join(dest, "b"), "utf8"), "keep");
  } finally {
    if (oldAdb === undefined) delete process.env.ADB_PATH;
    else process.env.ADB_PATH = oldAdb;
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("batch deletion validates every entry before deleting anything", async () => {
  const remove = (adb as typeof adb & { removeEntries?: DeleteBatch })
    .removeEntries;
  assert.equal(typeof remove, "function");
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "anbridge-delete-"));
  try {
    const first = path.join(root, "keep");
    await fs.writeFile(first, "safe");
    await assert.rejects(
      remove!("device", root, [
        { name: "keep", path: first, isDirectory: false },
        {
          name: "../outside",
          path: path.join(root, "../outside"),
          isDirectory: false,
        },
      ]),
    );
    assert.equal(await fs.readFile(first, "utf8"), "safe");
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("batch download saves files and folders and reports each item", async () => {
  const root = await fs.mkdtemp(
    path.join(os.tmpdir(), "anbridge-batch-success-"),
  );
  const oldAdb = process.env.ADB_PATH;
  try {
    const executable = path.join(root, "adb");
    await fs.writeFile(executable, '#!/bin/sh\nexec cp -R "$4" "$5"\n', {
      mode: 0o755,
    });
    process.env.ADB_PATH = executable;
    const source = path.join(root, "source");
    const destination = path.join(root, "destination");
    await fs.mkdir(source);
    await fs.mkdir(destination);
    await fs.writeFile(path.join(source, "file.txt"), "hello");
    await fs.mkdir(path.join(source, "folder"));
    await fs.writeFile(path.join(source, "folder", "inside"), "world");
    const entries = [
      {
        name: "file.txt",
        path: path.join(source, "file.txt"),
        isDirectory: false,
      },
      { name: "folder", path: path.join(source, "folder"), isDirectory: true },
    ];
    const events: string[] = [];
    const count = await adb.downloadEntries(
      "device",
      source,
      entries,
      destination,
      {
        ...options(),
        onFile: (entry, index, total) =>
          events.push(`${entry.name}:${index}/${total}`),
      },
    );
    assert.equal(count, 2);
    assert.deepEqual(events, ["file.txt:1/2", "folder:2/2"]);
    assert.equal(
      await fs.readFile(path.join(destination, "file.txt"), "utf8"),
      "hello",
    );
    assert.equal(
      await fs.readFile(path.join(destination, "folder", "inside"), "utf8"),
      "world",
    );
    assert.deepEqual((await fs.readdir(destination)).sort(), [
      "file.txt",
      "folder",
    ]);
  } finally {
    if (oldAdb === undefined) delete process.env.ADB_PATH;
    else process.env.ADB_PATH = oldAdb;
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("cancelling a batch download keeps completed items and removes partial downloads", async () => {
  const root = await fs.mkdtemp(
    path.join(os.tmpdir(), "anbridge-batch-cancel-"),
  );
  const oldAdb = process.env.ADB_PATH;
  try {
    const executable = path.join(root, "adb");
    await fs.writeFile(
      executable,
      '#!/bin/sh\ncase "$4" in */first) cp "$4" "$5" ;; *) printf partial > "$5"; printf "\\r[ 40%%] file"; sleep 2 ;; esac\n',
      { mode: 0o755 },
    );
    process.env.ADB_PATH = executable;
    const source = path.join(root, "source");
    const destination = path.join(root, "destination");
    await fs.mkdir(source);
    await fs.mkdir(destination);
    await fs.writeFile(path.join(source, "first"), "done");
    const entries = [
      { name: "first", path: path.join(source, "first"), isDirectory: false },
      { name: "second", path: path.join(source, "second"), isDirectory: false },
    ];
    const controller = new AbortController();
    await assert.rejects(
      adb.downloadEntries("device", source, entries, destination, {
        signal: controller.signal,
        onFile: () => {},
        onProgress: () => controller.abort(),
      }),
      /取消/,
    );
    assert.equal(
      await fs.readFile(path.join(destination, "first"), "utf8"),
      "done",
    );
    assert.deepEqual(await fs.readdir(destination), ["first"]);
  } finally {
    if (oldAdb === undefined) delete process.env.ADB_PATH;
    else process.env.ADB_PATH = oldAdb;
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("batch deletion removes the selected files and folders", async () => {
  const root = await fs.mkdtemp(
    path.join(os.tmpdir(), "anbridge-batch-delete-"),
  );
  const oldAdb = process.env.ADB_PATH;
  try {
    const executable = path.join(root, "adb");
    await fs.writeFile(executable, '#!/bin/sh\nexec sh -c "$4"\n', {
      mode: 0o755,
    });
    process.env.ADB_PATH = executable;
    const dir = path.join(root, "device");
    await fs.mkdir(dir);
    await fs.writeFile(path.join(dir, "a's file"), "data");
    await fs.mkdir(path.join(dir, "folder"));
    await fs.writeFile(path.join(dir, "folder", "child"), "data");
    await adb.removeEntries("device", dir, [
      {
        name: "a's file",
        path: path.join(dir, "a's file"),
        isDirectory: false,
      },
      { name: "folder", path: path.join(dir, "folder"), isDirectory: true },
    ]);
    assert.deepEqual(await fs.readdir(dir), []);
  } finally {
    if (oldAdb === undefined) delete process.env.ADB_PATH;
    else process.env.ADB_PATH = oldAdb;
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("batch download works on a filesystem that does not support hard links", async () => {
  const root = await fs.mkdtemp(
    path.join(os.tmpdir(), "anbridge-no-links-"),
  );
  const oldAdb = process.env.ADB_PATH;
  const nodeFs = require("node:fs/promises") as typeof fs;
  const oldLink = nodeFs.link;
  try {
    const executable = path.join(root, "adb");
    await fs.writeFile(executable, '#!/bin/sh\nexec cp "$4" "$5"\n', {
      mode: 0o755,
    });
    process.env.ADB_PATH = executable;
    nodeFs.link = async () => {
      throw Object.assign(new Error("links unsupported"), { code: "ENOTSUP" });
    };
    const source = path.join(root, "source");
    const destination = path.join(root, "destination");
    await fs.mkdir(source);
    await fs.mkdir(destination);
    await fs.writeFile(path.join(source, "file"), "data");
    assert.equal(
      await adb.downloadEntries(
        "device",
        source,
        [{ name: "file", path: path.join(source, "file"), isDirectory: false }],
        destination,
        options(),
      ),
      1,
    );
    assert.equal(
      await fs.readFile(path.join(destination, "file"), "utf8"),
      "data",
    );
  } finally {
    nodeFs.link = oldLink;
    if (oldAdb === undefined) delete process.env.ADB_PATH;
    else process.env.ADB_PATH = oldAdb;
    await fs.rm(root, { recursive: true, force: true });
  }
});
