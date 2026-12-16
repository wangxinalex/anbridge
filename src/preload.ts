import { contextBridge, ipcRenderer, webUtils } from "electron";
import type {
  ConfirmationRequest,
  AnBridgeAPI,
  EntryInfo,
  MirrorState,
  TransferProgress,
} from "./shared/types";
const api: AnBridgeAPI = {
  startMirror: (serial: string) => ipcRenderer.invoke("start-mirror", serial),
  stopMirror: (serial: string) => ipcRenderer.invoke("stop-mirror", serial),
  isMirroring: (serial: string) => ipcRenderer.invoke("is-mirroring", serial),
  onMirrorState: (callback: (state: MirrorState) => void) =>
    ipcRenderer.on("mirror-state", (_event, state: MirrorState) =>
      callback(state),
    ),
  onTransferProgress: (callback: (progress: TransferProgress) => void) =>
    ipcRenderer.on("transfer-progress", (_event, progress: TransferProgress) =>
      callback(progress),
    ),
  cancelTransfer: () => ipcRenderer.send("cancel-transfer"),
  captureScreenshot: (serial: string) =>
    ipcRenderer.invoke("capture-screenshot", serial),
  onConfirmation: (callback: (request: ConfirmationRequest) => void) =>
    ipcRenderer.on(
      "confirmation-request",
      (_event, request: ConfirmationRequest) => callback(request),
    ),
  respondConfirmation: (id: string, confirmed: boolean) =>
    ipcRenderer.send("confirmation-response", id, confirmed),
  devices: () => ipcRenderer.invoke("devices"),
  files: (serial: string, dir: string) =>
    ipcRenderer.invoke("files", serial, dir),
  createDirectory: (serial: string, dir: string, name: string) =>
    ipcRenderer.invoke("create-directory", serial, dir, name),
  renameEntry: (
    serial: string,
    dir: string,
    oldName: string,
    newName: string,
  ) => ipcRenderer.invoke("rename-entry", serial, dir, oldName, newName),
  removeEntry: (serial: string, dir: string, entry: EntryInfo) =>
    ipcRenderer.invoke("remove-entry", serial, dir, entry),
  removeEntries: (serial: string, dir: string, entries: EntryInfo[]) =>
    ipcRenderer.invoke("remove-entries", serial, dir, entries),
  push: (serial: string, dir: string) =>
    ipcRenderer.invoke("push", serial, dir),
  pushDropped: (serial: string, dir: string, files: File[]) => {
    const paths = files.map((file) => webUtils.getPathForFile(file));
    if (paths.some((file) => !file))
      return Promise.reject(
        new Error("无法读取拖入的文件，请从 Finder 拖入文件。"),
      );
    return ipcRenderer.invoke("push-dropped", serial, dir, paths);
  },
  pull: (serial: string, entry: EntryInfo) =>
    ipcRenderer.invoke("pull", serial, entry),
  pullEntries: (serial: string, dir: string, entries: EntryInfo[]) =>
    ipcRenderer.invoke("pull-entries", serial, dir, entries),
  showInFolder: (file: string) => ipcRenderer.invoke("show-in-folder", file),
};

contextBridge.exposeInMainWorld("anbridge", api);
