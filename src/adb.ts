import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import * as path from "node:path";
import * as fs from "node:fs";
import * as os from "node:os";
import { pipeline } from "node:stream/promises";
import type { Device, EntryInfo, FileEntry } from "./shared/types";

const execFileAsync = promisify(execFile);

export function runAdbTransfer(
  args: string[],
  options: { signal: AbortSignal; onProgress: (percent: number) => void },
): Promise<void> {
  if (options.signal.aborted) return Promise.reject(new Error("传输已取消。"));
  return new Promise((resolve, reject) => {
    // adb 只在终端中持续打印进度；macOS 的 script 提供伪终端并保留退出状态。
    const child = spawn(
      "/usr/bin/script",
      ["-q", "/dev/null", findAdb(), ...args],
      {
        env: { ...process.env, TERM: "xterm" },
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    let pending = "";
    let output = "";
    let spawnError: Error | undefined;
    const consume = (chunk: Buffer) => {
      const value = chunk.toString("utf8");
      output = (output + value).slice(-8192);
      pending = (pending + value).slice(-8192);
      const pattern = /\[\s*(\d{1,3})%\]/g;
      let match: RegExpExecArray | null;
      let end = 0;
      while ((match = pattern.exec(pending))) {
        const percent = Number(match[1]);
        if (percent <= 100 && !options.signal.aborted)
          options.onProgress(percent);
        end = pattern.lastIndex;
      }
      if (end) pending = pending.slice(end);
    };
    child.stdout.on("data", consume);
    child.stderr.on("data", consume);
    child.on("error", (error) => {
      spawnError = error;
    });
    const cancel = () => child.kill("SIGTERM");
    options.signal.addEventListener("abort", cancel, { once: true });
    if (options.signal.aborted) cancel();
    child.on("close", (code) => {
      options.signal.removeEventListener("abort", cancel);
      if (options.signal.aborted) reject(new Error("传输已取消。"));
      else if (spawnError) reject(spawnError);
      else if (code !== 0)
        reject(
          new Error(
            output.replace(/\x1b\[[0-9;]*[A-Za-z]/g, "").trim() ||
              "ADB 传输失败。",
          ),
        );
      else resolve();
    });
  });
}

export async function downloadFile(
  serial: string,
  source: string,
  destination: string,
  isDirectory: boolean,
  options: {
    signal: AbortSignal;
    onProgress: (percent: number) => void;
    noOverwrite?: boolean;
  },
): Promise<void> {
  const temporary = await fs.promises.mkdtemp(
    path.join(path.dirname(destination), ".anbridge-"),
  );
  const staged = path.join(temporary, "download");
  try {
    await runAdbTransfer(["-s", serial, "pull", source, staged], options);
    if (options.signal.aborted) throw new Error("传输已取消。");
    if (options.noOverwrite && !isDirectory) {
      try {
        await fs.promises.link(staged, destination);
      } catch (error) {
        if (
          !["ENOTSUP", "EOPNOTSUPP", "EPERM", "ENOSYS"].includes(
            (error as NodeJS.ErrnoException).code || "",
          )
        )
          throw error;
        const handle = await fs.promises.open(destination, "wx");
        try {
          await pipeline(
            fs.createReadStream(staged),
            handle.createWriteStream(),
            { signal: options.signal },
          );
        } catch (copyError) {
          await handle.close().catch(() => {});
          await fs.promises.unlink(destination).catch(() => {});
          throw copyError;
        }
      }
      return;
    }
    if (isDirectory) {
      try {
        await fs.promises.mkdir(destination);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "EEXIST")
          throw new Error(
            `目标位置已存在“${path.basename(destination)}”，请选择其他位置。`,
          );
        throw error;
      }
      try {
        if (options.signal.aborted) throw new Error("传输已取消。");
        await fs.promises.rename(staged, destination);
      } catch (error) {
        await fs.promises.rmdir(destination).catch(() => {});
        throw error;
      }
      return;
    }
    await fs.promises.rename(staged, destination);
  } finally {
    await fs.promises.rm(temporary, { recursive: true, force: true });
  }
}

export function validateEntries(dir: string, entries: EntryInfo[]): void {
  if (!Array.isArray(entries) || entries.length === 0)
    throw new Error("请先选择文件或文件夹。");
  const seen = new Set<string>();
  for (const entry of entries) {
    if (
      !entry ||
      typeof entry.isDirectory !== "boolean" ||
      entry.path !== entryPath(dir, entry.name) ||
      seen.has(entry.path)
    )
      throw new Error("无效的设备文件路径。");
    seen.add(entry.path);
  }
}

export async function removeEntries(
  serial: string,
  dir: string,
  entries: EntryInfo[],
): Promise<void> {
  validateEntries(dir, entries);
  let completed = 0;
  try {
    for (const entry of entries) {
      await removeEntry(serial, dir, entry.name);
      completed++;
    }
  } catch (error) {
    throw new Error(
      `已删除 ${completed} 项，后续删除失败：${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

export async function downloadEntries(
  serial: string,
  dir: string,
  entries: EntryInfo[],
  destination: string,
  options: {
    signal: AbortSignal;
    onFile: (entry: EntryInfo, index: number, total: number) => void;
    onProgress: (percent: number) => void;
  },
): Promise<number> {
  validateEntries(dir, entries);
  for (const entry of entries) {
    if (options.signal.aborted) throw new Error("传输已取消。");
    try {
      await fs.promises.lstat(path.join(destination, entry.name));
      throw new Error(`目标位置已存在“${entry.name}”，请选择其他位置。`);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
  let completed = 0;
  for (const entry of entries) {
    if (options.signal.aborted) throw new Error("传输已取消。");
    options.onFile(entry, completed + 1, entries.length);
    try {
      await downloadFile(
        serial,
        entry.path,
        path.join(destination, entry.name),
        entry.isDirectory,
        {
          signal: options.signal,
          onProgress: options.onProgress,
          noOverwrite: true,
        },
      );
      completed++;
    } catch (error) {
      if (options.signal.aborted) throw error;
      throw new Error(
        `已下载 ${completed} 项，后续下载失败：${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
  return completed;
}
// adb shell 会在设备上解析命令；远端路径必须按 shell 规则转义。
export const shellQuote = (value: string): string =>
  `'${value.replace(/'/g, "'\\''")}'`;
export const remoteJoin = (dir: string, name: string): string =>
  `${dir.replace(/\/$/, "")}/${name}`;

export async function uploadFiles(
  serial: string,
  dir: string,
  files: string[],
  confirmReplace: (name: string) => Promise<boolean>,
  options?: {
    signal: AbortSignal;
    onFile: (name: string, index: number, total: number) => void;
    onProgress: (percent: number) => void;
  },
): Promise<number> {
  if (typeof dir !== "string" || !dir.startsWith("/") || dir.includes("\0"))
    throw new Error("设备路径必须是绝对路径");
  if (!Array.isArray(files) || files.length === 0)
    throw new Error("没有可发送的文件。");
  for (const file of files) {
    if (options?.signal.aborted) throw new Error("传输已取消。");
    if (
      typeof file !== "string" ||
      !path.isAbsolute(file) ||
      file.includes("\0")
    )
      throw new Error("本地文件路径无效。");
    if (!(await fs.promises.stat(file)).isFile())
      throw new Error("暂不支持发送文件夹，请选择文件。");
  }
  let completed = 0;
  for (const [index, file] of files.entries()) {
    if (options?.signal.aborted) throw new Error("传输已取消。");
    const name = path.basename(file);
    options?.onFile(name, index + 1, files.length);
    const destination = remoteJoin(dir, name);
    const quoted = shellQuote(destination);
    const target = (
      await adb(
        [
          "-s",
          serial,
          "shell",
          `if [ -d ${quoted} ]; then echo directory; elif [ -e ${quoted} ] || [ -L ${quoted} ]; then echo file; fi`,
        ],
        { signal: options?.signal },
      )
    ).trim();
    if (options?.signal.aborted) throw new Error("传输已取消。");
    if (target === "directory")
      throw new Error(`设备上已存在同名文件夹“${name}”，无法发送文件。`);
    if (target === "file" && !(await confirmReplace(name))) continue;
    if (options?.signal.aborted) throw new Error("传输已取消。");
    if (options)
      await runAdbTransfer(["-s", serial, "push", file, destination], options);
    else await adb(["-s", serial, "push", file, destination]);
    completed++;
  }
  return completed;
}

export function parseDevices(output: string): Device[] {
  return output
    .split(/\r?\n/)
    .slice(1)
    .filter((line) => line.trim())
    .map((line) => {
      const [serial, state, ...details] = line.trim().split(/\s+/);
      const model =
        details
          .find((item) => item.startsWith("model:"))
          ?.slice(6)
          .replace(/_/g, " ") || "";
      return { serial, state, model, emulator: serial.startsWith("emulator-") };
    });
}

export function parseEntries(all: Buffer, directories: Buffer): EntryInfo[] {
  const paths = (buffer: Buffer): string[] =>
    buffer.toString("utf8").split("\0").filter(Boolean);
  const dirs = new Set(paths(directories));
  return paths(all)
    .map((item) => ({
      name: item.slice(item.lastIndexOf("/") + 1),
      path: item,
      isDirectory: dirs.has(item),
    }))
    .sort(
      (a, b) =>
        Number(b.isDirectory) - Number(a.isDirectory) ||
        a.name.localeCompare(b.name),
    );
}

export function parseTimes(
  output: Buffer,
): Map<string, { modifiedAt: number | null }> {
  const fields = output.toString("utf8").split("\0");
  const result = new Map<string, { modifiedAt: number | null }>();
  for (let i = 0; i + 1 < fields.length; i += 2) {
    const value = fields[i + 1].trim();
    result.set(fields[i], {
      modifiedAt:
        /^\d+$/.test(value) && Number(value) > 0 ? Number(value) : null,
    });
  }
  return result;
}

export function findAdb(): string {
  const candidates = [
    process.env.ADB_PATH,
    process.env.ANDROID_HOME &&
      path.join(process.env.ANDROID_HOME, "platform-tools", "adb"),
    process.env.ANDROID_SDK_ROOT &&
      path.join(process.env.ANDROID_SDK_ROOT, "platform-tools", "adb"),
    path.join(os.homedir(), "Library/Android/sdk/platform-tools/adb"),
    process.resourcesPath && path.join(process.resourcesPath, "scrcpy", "adb"),
  ].filter((candidate): candidate is string => Boolean(candidate));
  return (
    candidates.find((candidate) => {
      try {
        fs.accessSync(candidate, fs.constants.X_OK);
        return true;
      } catch {
        return false;
      }
    }) || "adb"
  );
}

interface AdbOptions {
  signal?: AbortSignal;
  timeout?: number;
}

export function adb(
  args: string[],
  options: AdbOptions & { binary: true },
): Promise<Buffer>;
export function adb(
  args: string[],
  options?: AdbOptions & { binary?: false },
): Promise<string>;
export async function adb(
  args: string[],
  options: AdbOptions & { binary?: boolean } = {},
): Promise<string | Buffer> {
  try {
    if (options.binary) {
      const { stdout } = await execFileAsync(findAdb(), args, {
        encoding: "buffer",
        maxBuffer: 64 * 1024 * 1024,
        windowsHide: true,
        signal: options.signal,
        timeout: options.timeout,
      });
      return stdout;
    }
    const { stdout } = await execFileAsync(findAdb(), args, {
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
      windowsHide: true,
      signal: options.signal,
      timeout: options.timeout,
    });
    return stdout;
  } catch (error) {
    if (options.signal?.aborted) throw new Error("截屏已取消。");
    const failure = error as NodeJS.ErrnoException & {
      stderr?: string | Buffer;
    };
    if (failure.code === "ENOENT")
      throw new Error(
        "找不到 adb。请安装 Android SDK Platform Tools，或设置 ADB_PATH。",
      );
    const stderr = failure.stderr?.toString().trim();
    throw new Error(stderr || failure.message);
  }
}

export async function captureScreenshot(
  serial: string,
  signal?: AbortSignal,
): Promise<Buffer> {
  if (!serial || serial.startsWith("-")) throw new Error("设备标识无效");
  const image = await adb(["-s", serial, "exec-out", "screencap", "-p"], {
    binary: true,
    signal,
    timeout: 30_000,
  });
  const signature = Buffer.from([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  ]);
  if (
    image.length <= signature.length ||
    !image.subarray(0, 8).equals(signature)
  )
    throw new Error("设备截屏失败：返回的 PNG 数据无效。");
  return image;
}

export async function listFiles(
  serial: string,
  dir: string,
): Promise<FileEntry[]> {
  if (!dir.startsWith("/")) throw new Error("设备路径必须是绝对路径");
  // /sdcard 通常是符号链接，末尾斜杠确保 find 遍历链接指向的目录。
  const quoted = shellQuote(`${dir.replace(/\/+$/, "")}/`);
  const [all, dirs] = await Promise.all([
    adb(
      [
        "-s",
        serial,
        "exec-out",
        `find ${quoted} -mindepth 1 -maxdepth 1 -print0`,
      ],
      { binary: true },
    ),
    adb(
      [
        "-s",
        serial,
        "exec-out",
        `find ${quoted} -mindepth 1 -maxdepth 1 -type d -print0`,
      ],
      { binary: true },
    ),
  ]);
  const entries = parseEntries(all, dirs);
  if (!entries.length) return [];
  // 路径和时间用 NUL 分隔，避免空格或换行混入文件名时解析错位。
  const script = `for p do printf '%s\\0' "$p"; v=$(stat -c '%Y' -- "$p" 2>/dev/null); printf '%s\\0' "$v"; done`;
  const output = await adb(
    [
      "-s",
      serial,
      "exec-out",
      `find ${quoted} -mindepth 1 -maxdepth 1 -exec sh -c ${shellQuote(script)} sh {} +`,
    ],
    { binary: true },
  );
  const times = parseTimes(output);
  return entries.map((entry) => ({
    ...entry,
    ...(times.get(entry.path) || { modifiedAt: null }),
  }));
}

function entryPath(dir: string, name: string): string {
  if (typeof dir !== "string" || !dir.startsWith("/") || dir.includes("\0"))
    throw new Error("设备路径无效");
  if (
    typeof name !== "string" ||
    !name.trim() ||
    name === "." ||
    name === ".." ||
    name.includes("/") ||
    name.includes("\0")
  )
    throw new Error("文件夹名称或文件名称无效");
  return remoteJoin(dir, name);
}

export async function createDirectory(
  serial: string,
  dir: string,
  name: string,
): Promise<void> {
  await adb([
    "-s",
    serial,
    "shell",
    `mkdir -- ${shellQuote(entryPath(dir, name))}`,
  ]);
}
export async function removeEntry(
  serial: string,
  dir: string,
  name: string,
): Promise<void> {
  await adb([
    "-s",
    serial,
    "shell",
    `rm -rf -- ${shellQuote(entryPath(dir, name))}`,
  ]);
}

export async function renameEntry(
  serial: string,
  dir: string,
  oldName: string,
  newName: string,
): Promise<void> {
  const source = shellQuote(entryPath(dir, oldName));
  const destination = shellQuote(entryPath(dir, newName));
  if (oldName === newName) return;

  // -n 防止覆盖，-T 避免目标目录出现时将文件移入其中。
  const command = `
    if [ -e ${destination} ] || [ -L ${destination} ]; then
      echo '目标名称已存在' >&2
      exit 1
    fi
    mv -nT -- ${source} ${destination} || exit $?
    if [ -e ${source} ] || [ -L ${source} ]; then
      echo '重命名未完成，目标可能已存在' >&2
      exit 1
    fi
  `;
  await adb(["-s", serial, "shell", command]);
}
