import test from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import * as adb from "../src/adb";

type Transfer = (
  args: string[],
  options: { signal: AbortSignal; onProgress: (value: number) => void },
) => Promise<void>;

test("reads adb progress while the transfer is running and cancels the process", async () => {
  const transfer = (adb as typeof adb & { runAdbTransfer?: Transfer })
    .runAdbTransfer;
  assert.equal(typeof transfer, "function");
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "anbridge-progress-"));
  const oldAdb = process.env.ADB_PATH;
  try {
    const executable = path.join(root, "adb");
    const marker = path.join(root, "finished");
    await fs.writeFile(
      executable,
      `#!/bin/sh\nprintf '\\r[ 42%%] file'\nsleep 2\ntouch '${marker}'\n`,
      { mode: 0o755 },
    );
    process.env.ADB_PATH = executable;
    const controller = new AbortController();
    const values: number[] = [];
    await assert.rejects(
      transfer!(["push", "a", "b"], {
        signal: controller.signal,
        onProgress: (value) => {
          values.push(value);
          controller.abort();
        },
      }),
      /取消/,
    );
    assert.deepEqual(values, [42]);
    await new Promise((resolve) => setTimeout(resolve, 2200));
    await assert.rejects(fs.access(marker), { code: "ENOENT" });
  } finally {
    if (oldAdb === undefined) delete process.env.ADB_PATH;
    else process.env.ADB_PATH = oldAdb;
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("reports adb errors without treating them as successful transfers", async () => {
  const transfer = (adb as typeof adb & { runAdbTransfer?: Transfer })
    .runAdbTransfer;
  assert.equal(typeof transfer, "function");
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "anbridge-error-"));
  const oldAdb = process.env.ADB_PATH;
  try {
    const executable = path.join(root, "adb");
    await fs.writeFile(
      executable,
      "#!/bin/sh\necho 'device disconnected' >&2\nexit 1\n",
      { mode: 0o755 },
    );
    process.env.ADB_PATH = executable;
    await assert.rejects(
      transfer!(["pull", "a", "b"], {
        signal: new AbortController().signal,
        onProgress: () => {},
      }),
      /device disconnected/,
    );
  } finally {
    if (oldAdb === undefined) delete process.env.ADB_PATH;
    else process.env.ADB_PATH = oldAdb;
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("a cancelled download preserves an existing destination and removes temporary data", async () => {
  const download = (
    adb as typeof adb & {
      downloadFile?: (
        serial: string,
        source: string,
        destination: string,
        isDirectory: boolean,
        options: { signal: AbortSignal; onProgress: (value: number) => void },
      ) => Promise<void>;
    }
  ).downloadFile;
  assert.equal(typeof download, "function");
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "anbridge-pull-"));
  const oldAdb = process.env.ADB_PATH;
  try {
    const executable = path.join(root, "adb");
    await fs.writeFile(
      executable,
      "#!/bin/sh\nprintf 'partial' > \"$5\"\nprintf '\\r[ 40%%] file'\nsleep 2\n",
      { mode: 0o755 },
    );
    process.env.ADB_PATH = executable;
    const destination = path.join(root, "existing.txt");
    await fs.writeFile(destination, "original");
    const controller = new AbortController();
    await assert.rejects(
      download!("device", "/sdcard/file", destination, false, {
        signal: controller.signal,
        onProgress: () => controller.abort(),
      }),
      /取消/,
    );
    assert.equal(await fs.readFile(destination, "utf8"), "original");
    assert.deepEqual((await fs.readdir(root)).sort(), ["adb", "existing.txt"]);
  } finally {
    if (oldAdb === undefined) delete process.env.ADB_PATH;
    else process.env.ADB_PATH = oldAdb;
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("cancelling a multi-file upload stops before the next file", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "anbridge-batch-"));
  const oldAdb = process.env.ADB_PATH;
  try {
    const executable = path.join(root, "adb");
    await fs.writeFile(
      executable,
      "#!/bin/sh\nif [ \"$3\" = shell ]; then exit 0; fi\nprintf '\\r[ 20%%] file'\nsleep 2\n",
      { mode: 0o755 },
    );
    process.env.ADB_PATH = executable;
    const files = [path.join(root, "one"), path.join(root, "two")];
    await Promise.all(files.map((file) => fs.writeFile(file, "data")));
    const names: string[] = [];
    const controller = new AbortController();
    await assert.rejects(
      adb.uploadFiles("device", "/sdcard", files, async () => true, {
        signal: controller.signal,
        onFile: (name) => names.push(name),
        onProgress: () => controller.abort(),
      }),
      /取消/,
    );
    assert.deepEqual(names, ["one"]);
  } finally {
    if (oldAdb === undefined) delete process.env.ADB_PATH;
    else process.env.ADB_PATH = oldAdb;
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("successful downloads replace files but refuse to replace an existing folder", async () => {
  const root = await fs.mkdtemp(
    path.join(os.tmpdir(), "anbridge-pull-success-"),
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
    await fs.writeFile(source, "new");
    await fs.writeFile(destination, "old");
    const options = {
      signal: new AbortController().signal,
      onProgress: () => {},
    };
    await adb.downloadFile("device", source, destination, false, options);
    assert.equal(await fs.readFile(destination, "utf8"), "new");
    const sourceDir = path.join(root, "source-folder");
    const destDir = path.join(root, "destination-folder");
    await fs.mkdir(sourceDir);
    await fs.mkdir(destDir);
    await fs.writeFile(path.join(destDir, "keep"), "safe");
    await assert.rejects(
      adb.downloadFile("device", sourceDir, destDir, true, options),
      /已存在/,
    );
    assert.equal(await fs.readFile(path.join(destDir, "keep"), "utf8"), "safe");
    assert.equal(
      (await fs.readdir(root)).some((name) => name.startsWith(".anbridge-")),
      false,
    );
  } finally {
    if (oldAdb === undefined) delete process.env.ADB_PATH;
    else process.env.ADB_PATH = oldAdb;
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("a folder download reserves its destination and preserves concurrent files", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "anbridge-pull-race-"));
  const oldAdb = process.env.ADB_PATH;
  const nodeFs = require("node:fs/promises") as typeof fs;
  const oldRename = nodeFs.rename;
  try {
    const executable = path.join(root, "adb");
    await fs.writeFile(executable, '#!/bin/sh\nexec cp -R "$4" "$5"\n', {
      mode: 0o755,
    });
    process.env.ADB_PATH = executable;
    const source = path.join(root, "source");
    const destination = path.join(root, "destination");
    await fs.mkdir(source);
    await fs.writeFile(path.join(source, "downloaded"), "data");
    nodeFs.rename = async (from, to) => {
      assert.equal((await fs.stat(destination)).isDirectory(), true);
      await fs.writeFile(path.join(destination, "concurrent"), "keep");
      return oldRename(from, to);
    };
    await assert.rejects(
      adb.downloadFile("device", source, destination, true, {
        signal: new AbortController().signal,
        onProgress: () => {},
      }),
    );
    assert.equal(
      await fs.readFile(path.join(destination, "concurrent"), "utf8"),
      "keep",
    );
  } finally {
    nodeFs.rename = oldRename;
    if (oldAdb === undefined) delete process.env.ADB_PATH;
    else process.env.ADB_PATH = oldAdb;
    await fs.rm(root, { recursive: true, force: true });
  }
});
