import {
  BrowserWindow,
  ipcMain,
  dialog,
  shell,
  nativeImage,
  app,
  type IpcMainInvokeEvent,
  type IpcMainEvent,
} from "electron";
import * as path from "node:path";
import * as fs from "node:fs/promises";
import { randomUUID } from "node:crypto";
import {
  adb,
  parseDevices,
  listFiles,
  uploadFiles,
  downloadFile,
  downloadEntries,
  removeEntries,
  validateEntries,
  createDirectory,
  removeEntry,
  renameEntry,
  captureScreenshot,
  findAdb,
} from "./adb";
import { findScrcpy, MirrorManager } from "./mirror";
import { saveScreenshot } from "./screenshot";
import type {
  ConfirmationRequest,
  EntryInfo,
  TransferProgress,
} from "./shared/types";

function windowFor(event: IpcMainInvokeEvent): BrowserWindow {
  const window = BrowserWindow.fromWebContents(event.sender);
  if (!window) throw new Error("应用窗口不可用");
  return window;
}

function confirmAction(
  window: BrowserWindow,
  request: Omit<ConfirmationRequest, "id">,
): Promise<boolean> {
  return new Promise((resolve) => {
    const id = randomUUID();
    const contents = window.webContents;
    const finish = (confirmed: boolean) => {
      ipcMain.removeListener("confirmation-response", onResponse);
      window.removeListener("closed", onClosed);
      contents.removeListener("render-process-gone", onClosed);
      resolve(confirmed);
    };
    const onResponse = (
      event: IpcMainEvent,
      responseId: string,
      confirmed: boolean,
    ) => {
      if (event.sender === contents && responseId === id)
        finish(confirmed === true);
    };
    const onClosed = () => finish(false);
    ipcMain.on("confirmation-response", onResponse);
    window.once("closed", onClosed);
    contents.once("render-process-gone", onClosed);
    contents.send("confirmation-request", { id, ...request });
  });
}

function sendFiles(
  window: BrowserWindow,
  serial: string,
  dir: string,
  files: string[],
  signal: AbortSignal,
  report: (progress: TransferProgress) => void,
): Promise<number> {
  let progress: TransferProgress = {
    direction: "upload",
    name: "",
    index: 0,
    total: files.length,
    percent: null,
  };
  return uploadFiles(
    serial,
    dir,
    files,
    (name) =>
      confirmAction(window, {
        action: "replace",
        message: `设备上已存在“${name}”`,
        detail: "替换会覆盖设备上的现有文件。",
      }),
    {
      signal,
      onFile: (name, index, total) => {
        progress = { direction: "upload", name, index, total, percent: null };
        report(progress);
      },
      onProgress: (percent) => {
        progress = { ...progress, percent };
        report(progress);
      },
    },
  );
}

// 界面通过 preload 暴露的 API 请求这些操作。
export function registerIpcHandlers(): void {
  const transfers = new Map<number, AbortController>();
  const withTransfer = async <T>(
    window: BrowserWindow,
    initial: TransferProgress,
    task: (
      signal: AbortSignal,
      report: (progress: TransferProgress) => void,
    ) => Promise<T>,
  ): Promise<T | { canceled: true }> => {
    const contents = window.webContents;
    if (transfers.has(contents.id)) throw new Error("已有传输正在进行。");
    const controller = new AbortController();
    transfers.set(contents.id, controller);
    const stop = () => controller.abort();
    window.once("closed", stop);
    contents.once("render-process-gone", stop);
    const report = (progress: TransferProgress) => {
      if (!contents.isDestroyed() && !controller.signal.aborted)
        contents.send("transfer-progress", progress);
    };
    report(initial);
    try {
      return await task(controller.signal, report);
    } catch (error) {
      if (controller.signal.aborted) return { canceled: true };
      throw error;
    } finally {
      transfers.delete(contents.id);
      window.removeListener("closed", stop);
      contents.removeListener("render-process-gone", stop);
    }
  };
  ipcMain.on("cancel-transfer", (event) =>
    transfers.get(event.sender.id)?.abort(),
  );
  const executable = findScrcpy(
    app.isPackaged ? process.resourcesPath : undefined,
  );
  const bundled = path.join(process.resourcesPath, "scrcpy", "scrcpy");
  const mirror = new MirrorManager(
    {
      executable,
      adb: findAdb(),
      serverPath:
        executable === bundled
          ? path.join(process.resourcesPath, "scrcpy", "scrcpy-server")
          : undefined,
    },
    (state) => {
      for (const window of BrowserWindow.getAllWindows()) {
        if (!window.isDestroyed())
          window.webContents.send("mirror-state", state);
      }
    },
  );
  app.on("before-quit", () => mirror.stopAll());
  app.on("window-all-closed", () => mirror.stopAll());
  ipcMain.handle("start-mirror", async (event, serial: string) => {
    windowFor(event);
    await mirror.start(serial);
  });
  ipcMain.handle("stop-mirror", (event, serial: string) => {
    windowFor(event);
    mirror.stop(serial);
  });
  ipcMain.handle("is-mirroring", (event, serial: string) => {
    windowFor(event);
    return mirror.isActive(serial);
  });
  ipcMain.handle("capture-screenshot", async (event, serial: string) => {
    windowFor(event);
    const capturedAt = new Date();
    const image = await captureScreenshot(serial);
    if (nativeImage.createFromBuffer(image).isEmpty())
      throw new Error("设备截屏失败：无法读取 PNG 图像。");
    const destination = await saveScreenshot(
      image,
      app.getPath("downloads"),
      capturedAt,
    );
    return { destination, filename: path.basename(destination) };
  });
  ipcMain.handle("devices", async () =>
    parseDevices(await adb(["devices", "-l"])),
  );
  ipcMain.handle("files", async (_event, serial: string, dir: string) =>
    listFiles(serial, dir),
  );
  ipcMain.handle(
    "create-directory",
    async (_event, serial: string, dir: string, name: string) =>
      createDirectory(serial, dir, name),
  );
  ipcMain.handle(
    "rename-entry",
    async (
      _event,
      serial: string,
      dir: string,
      oldName: string,
      newName: string,
    ) => renameEntry(serial, dir, oldName, newName),
  );
  ipcMain.handle(
    "remove-entry",
    async (event, serial: string, dir: string, entry: EntryInfo) => {
      const window = windowFor(event);
      const confirmed = await confirmAction(window, {
        action: "delete",
        message: `删除“${entry.name}”？`,
        detail: entry.isDirectory
          ? "文件夹及其中的所有内容将被永久删除，无法恢复。"
          : "此文件将被永久删除，无法恢复。",
      });
      if (!confirmed) return { canceled: true };
      await removeEntry(serial, dir, entry.name);
      return { canceled: false };
    },
  );
  ipcMain.handle(
    "remove-entries",
    async (event, serial: string, dir: string, entries: EntryInfo[]) => {
      validateEntries(dir, entries);
      const confirmed = await confirmAction(windowFor(event), {
        action: "delete",
        message: `删除选中的 ${entries.length} 项？`,
        detail: "文件和文件夹及其中的所有内容将被永久删除，无法恢复。",
      });
      if (!confirmed) return { canceled: true };
      await removeEntries(serial, dir, entries);
      return { canceled: false };
    },
  );
  ipcMain.handle("push", async (event, serial: string, dir: string) => {
    if (!dir.startsWith("/")) throw new Error("设备路径必须是绝对路径");
    const window = windowFor(event);
    const selected = await dialog.showOpenDialog(window, {
      title: "选择发送到设备的文件",
      properties: ["openFile", "multiSelections"],
    });
    if (selected.canceled) return { canceled: true };
    return withTransfer(
      window,
      {
        direction: "upload",
        name: "",
        index: 0,
        total: selected.filePaths.length,
        percent: null,
      },
      async (signal, report) => ({
        completed: await sendFiles(
          window,
          serial,
          dir,
          selected.filePaths,
          signal,
          report,
        ),
      }),
    );
  });
  ipcMain.handle(
    "push-dropped",
    async (event, serial: string, dir: string, files: string[]) => {
      const window = windowFor(event);
      return withTransfer(
        window,
        {
          direction: "upload",
          name: "",
          index: 0,
          total: Array.isArray(files) ? files.length : 0,
          percent: null,
        },
        async (signal, report) => ({
          completed: await sendFiles(
            window,
            serial,
            dir,
            files,
            signal,
            report,
          ),
        }),
      );
    },
  );
  ipcMain.handle("pull", async (event, serial: string, entry: EntryInfo) => {
    if (
      !entry.path?.startsWith("/") ||
      !entry.name ||
      entry.name === "." ||
      entry.name === ".." ||
      entry.name.includes("/")
    )
      throw new Error("无效的设备文件路径");
    const window = windowFor(event);
    let destination;
    if (entry.isDirectory) {
      const selected = await dialog.showOpenDialog(window, {
        title: "选择保存文件夹的位置",
        properties: ["openDirectory", "createDirectory"],
      });
      if (selected.canceled) return { canceled: true };
      destination = path.join(selected.filePaths[0], entry.name);
      // adb pull 目录可能合并已有内容，先拒绝同名目标以免覆盖。
      try {
        await fs.access(destination);
        throw new Error(`目标位置已存在“${entry.name}”，请选择其他位置。`);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
    } else {
      const selected = await dialog.showSaveDialog(window, {
        title: "保存到 Mac",
        defaultPath: entry.name,
        properties: ["showOverwriteConfirmation", "createDirectory"],
      });
      if (selected.canceled || !selected.filePath) return { canceled: true };
      destination = selected.filePath;
    }
    return withTransfer(
      window,
      {
        direction: "download",
        name: entry.name,
        index: 1,
        total: 1,
        percent: null,
      },
      async (signal, report) => {
        await downloadFile(serial, entry.path, destination, entry.isDirectory, {
          signal,
          onProgress: (percent) =>
            report({
              direction: "download",
              name: entry.name,
              index: 1,
              total: 1,
              percent,
            }),
        });
        return { destination };
      },
    );
  });
  ipcMain.handle(
    "pull-entries",
    async (event, serial: string, dir: string, entries: EntryInfo[]) => {
      validateEntries(dir, entries);
      const window = windowFor(event);
      const selected = await dialog.showOpenDialog(window, {
        title: "选择批量下载的保存位置",
        properties: ["openDirectory", "createDirectory"],
      });
      if (selected.canceled || !selected.filePaths[0])
        return { canceled: true };
      const destination = selected.filePaths[0];
      let progress: TransferProgress = {
        direction: "download",
        name: "",
        index: 0,
        total: entries.length,
        percent: null,
      };
      return withTransfer(window, progress, async (signal, report) => {
        const completed = await downloadEntries(
          serial,
          dir,
          entries,
          destination,
          {
            signal,
            onFile: (entry, index, total) => {
              progress = {
                direction: "download",
                name: entry.name,
                index,
                total,
                percent: null,
              };
              report(progress);
            },
            onProgress: (percent) => {
              progress = { ...progress, percent };
              report(progress);
            },
          },
        );
        return { completed, destination };
      });
    },
  );
  ipcMain.handle("show-in-folder", (_event, file: string) =>
    shell.showItemInFolder(file),
  );
}
