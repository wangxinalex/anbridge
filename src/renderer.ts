import type { SortKey, SortDirection } from "./sort.js";
import { renderFileList } from "./file-list.js";
import { createIcon } from "./icons.js";
import { listenForConfirmations } from "./confirmation-dialog.js";
import { bindDropZone } from "./drop-zone.js";
import { FileSearch } from "./file-search.js";
import type { Device, AnBridgeAPI, FileEntry } from "./shared/types.js";

declare global {
  interface Window {
    anbridge: AnBridgeAPI;
  }
}

function element(id: string): HTMLElement {
  const result = document.getElementById(id);
  if (!result) throw new Error(`缺少界面元素：${id}`);
  return result;
}
const $ = element;
const button = (id: string): HTMLButtonElement =>
  element(id) as HTMLButtonElement;
const input = (id: string): HTMLInputElement => element(id) as HTMLInputElement;
const dialog = (id: string): HTMLDialogElement =>
  element(id) as HTMLDialogElement;

let renameTarget: { serial: string; dir: string; name: string } | null = null;
const activeMirrors = new Set<string>();
let mirrorPending = false;
let mirrorRevision = 0;
let transferStarted = false;
const fileSearch = new FileSearch();

const state: {
  devices: Device[];
  serial: string | null;
  path: string;
  busy: boolean;
  request: number;
  toastTimer: number | undefined;
  listStatus: "loading" | "ready" | "error";
  sortKey: SortKey;
  sortDirection: SortDirection;
} = {
  devices: [],
  serial: null,
  path: "/sdcard",
  busy: false,
  request: 0,
  toastTimer: undefined,
  listStatus: "loading",
  sortKey: "name",
  sortDirection: "asc",
};

function toast(message: string, isError = false) {
  const el = $("toast");
  el.textContent = message;
  el.className = `toast${isError ? " error" : ""}`;
  clearTimeout(state.toastTimer);
  state.toastTimer = window.setTimeout(() => el.classList.add("hidden"), 6000);
}
function errorMessage(error: unknown) {
  return (error instanceof Error ? error.message : String(error)).replace(
    /^Error invoking remote method '[^']+': Error: /,
    "",
  );
}
function deviceName(device: Device) {
  return device.model || (device.emulator ? "Android 模拟器" : device.serial);
}
function renderDevices() {
  const container = $("devices");
  container.replaceChildren();
  if (!state.devices.length) {
    const note = document.createElement("p");
    note.className = "no-devices";
    note.textContent = "还没有检测到设备";
    container.append(note);
    return;
  }
  for (const device of state.devices) {
    const button = document.createElement("button");
    button.className = `device${state.serial === device.serial ? " selected" : ""}`;
    button.disabled = device.state !== "device" || state.busy;
    const icon = createIcon("phone", "device-icon");
    const info = document.createElement("span");
    info.className = "device-info";
    const name = document.createElement("strong");
    name.textContent = deviceName(device);
    const status = document.createElement("small");
    status.textContent =
      device.state === "device"
        ? device.emulator
          ? "模拟器 · 已连接"
          : "已连接"
        : device.state === "unauthorized"
          ? "请在设备上允许 USB 调试"
          : device.state;
    info.append(name, status);
    button.append(icon, info);
    button.addEventListener("click", () => selectDevice(device));
    container.append(button);
  }
}
async function refreshDevices(quiet = false, openFirst = false) {
  if (state.busy) return;
  try {
    state.devices = await window.anbridge.devices();
    if (
      state.serial &&
      !state.devices.some(
        (device) => device.serial === state.serial && device.state === "device",
      )
    ) {
      state.serial = null;
      fileSearch.setEntries([]);
      updateSelection();
      state.request++;
      button("screenshot").classList.add("hidden");
      button("mirror").classList.add("hidden");
      $("browser").classList.add("hidden");
      $("empty").classList.remove("hidden");
      $("title").textContent = "文件传输";
      $("subtitle").textContent = "你的 Mac 和 Android，轻松互传。";
    }
    renderDevices();
    $("status").textContent = state.serial
      ? "设备已连接"
      : state.devices.length
        ? `${state.devices.length} 台设备已发现`
        : "等待设备连接";
    if (openFirst && !state.serial && !state.busy) {
      const device = state.devices.find((item) => item.state === "device");
      if (device) selectDevice(device);
      else toast("没有可用设备，请检查连接或允许 USB 调试。", true);
    }
  } catch (error) {
    if (!quiet) toast(errorMessage(error), true);
    $("status").textContent = "ADB 连接不可用";
  }
}
function selectDevice(device: Device) {
  state.serial = device.serial;
  state.path = "/sdcard";
  fileSearch.setQuery("");
  input("file-search").value = "";
  $("title").textContent = deviceName(device);
  $("subtitle").textContent = device.serial;
  button("screenshot").classList.remove("hidden");
  updateMirrorButton();
  const revision = mirrorRevision;
  void window.anbridge
    .isMirroring(device.serial)
    .then((active) => {
      if (revision !== mirrorRevision) return;
      if (active) activeMirrors.add(device.serial);
      else activeMirrors.delete(device.serial);
      updateMirrorButton();
    })
    .catch((error) => toast(errorMessage(error), true));
  $("empty").classList.add("hidden");
  $("browser").classList.remove("hidden");
  $("status").textContent = "设备已连接";
  renderDevices();
  loadFiles();
}
async function loadFiles() {
  const request = ++state.request;
  const serial = state.serial;
  const dir = state.path;
  if (!serial) return;
  state.listStatus = "loading";
  fileSearch.setEntries([]);
  updateSelection();
  $("path").textContent = dir;
  document
    .querySelectorAll<HTMLButtonElement>("[data-directory]")
    .forEach((item) => {
      if (item.dataset.directory === dir)
        item.setAttribute("aria-current", "location");
      else item.removeAttribute("aria-current");
    });
  button("up").disabled = dir === "/";
  $("files").replaceChildren();
  $("file-count").textContent = "";
  $("file-empty").textContent = "正在读取文件…";
  $("file-empty").classList.remove("hidden");
  try {
    const entries = await window.anbridge.files(serial, dir);
    // 用户可能已切换设备或目录；忽略较早请求的结果。
    if (request !== state.request) return;
    state.listStatus = "ready";
    fileSearch.setEntries(entries);
    renderFiles();
  } catch (error) {
    if (request !== state.request) return;
    state.listStatus = "error";
    renderFiles();
    toast(errorMessage(error), true);
  }
}
function renderFiles() {
  const entries = fileSearch.visible();
  if (state.listStatus === "ready") {
    $("file-count").textContent = fileSearch.query.trim()
      ? `${entries.length} / ${fileSearch.total} 项`
      : `${entries.length} 项`;
    $("file-empty").textContent = fileSearch.query.trim()
      ? "没有找到匹配的文件或文件夹。"
      : "这个文件夹是空的。";
    $("file-empty").classList.toggle("hidden", entries.length > 0);
  } else {
    $("file-count").textContent = "";
    $("file-empty").textContent =
      state.listStatus === "loading" ? "正在读取文件…" : "无法读取此文件夹。";
    $("file-empty").classList.remove("hidden");
  }
  renderFileList(
    $("files"),
    entries,
    state.sortKey,
    state.sortDirection,
    {
      openDirectory: (entry) => {
        if (state.busy) return;
        navigate(entry.path);
      },
      download,
      rename: openRename,
      remove,
    },
    {
      selected: fileSearch.selected,
      disabled: state.busy,
      toggle: (entry, checked) => {
        if (checked) fileSearch.selected.add(entry.path);
        else fileSearch.selected.delete(entry.path);
        updateSelection();
      },
    },
  );
  updateSelection();
}
function updateSelection() {
  const count = fileSearch.selected.size;
  $("selection-actions").classList.toggle("hidden", count === 0);
  $("selection-count").textContent = `已选择 ${count} 项`;
  button("batch-download").disabled = state.busy || count === 0;
  button("batch-delete").disabled = state.busy || count === 0;
  const all = input("select-all");
  const visibleCount = fileSearch.visible().length;
  all.disabled = state.busy || visibleCount === 0;
  all.checked = visibleCount > 0 && count === visibleCount;
  all.indeterminate = count > 0 && count < visibleCount;
}
function navigate(dir: string) {
  if (!state.serial || state.busy) return;
  state.path = dir;
  fileSearch.setQuery("");
  input("file-search").value = "";
  void loadFiles();
}
document.querySelectorAll<HTMLButtonElement>("[data-sort]").forEach((button) =>
  button.addEventListener("click", () => {
    const key = button.dataset.sort as SortKey;
    state.sortDirection =
      state.sortKey === key && state.sortDirection === "asc" ? "desc" : "asc";
    state.sortKey = key;
    document
      .querySelectorAll<HTMLButtonElement>("[data-sort]")
      .forEach((item) => {
        const label = { name: "名称", modifiedAt: "修改时间" }[
          item.dataset.sort as SortKey
        ];
        item.textContent =
          label +
          (item.dataset.sort === key
            ? state.sortDirection === "asc"
              ? " ↑"
              : " ↓"
            : "");
      });
    renderFiles();
  }),
);
function setBusy(busy: boolean, message = "") {
  state.busy = busy;
  button("upload").disabled = busy;
  button("new-folder").disabled = busy;
  button("up").disabled = busy || state.path === "/";
  button("refresh-files").disabled = busy;
  button("refresh").disabled = busy;
  button("screenshot").disabled = busy;
  input("file-search").disabled = busy;
  document
    .querySelectorAll<HTMLButtonElement>("[data-directory]")
    .forEach((item) => {
      item.disabled = busy;
    });
  updateMirrorButton();
  $("browser").classList.toggle("busy", busy);
  document
    .querySelectorAll<HTMLInputElement>(".file-select")
    .forEach((checkbox) => {
      checkbox.disabled = busy;
    });
  updateSelection();
  $("status").textContent = busy
    ? message
    : state.serial
      ? "设备已连接"
      : "等待设备连接";
  renderDevices();
}

function updateMirrorButton() {
  const control = button("mirror");
  const serial = state.serial;
  const active = Boolean(serial && activeMirrors.has(serial));
  control.classList.toggle("hidden", !serial);
  control.disabled = state.busy || mirrorPending;
  const label = control.querySelector("span");
  if (label) label.textContent = active ? "关闭镜像" : "打开镜像";
  control.setAttribute("aria-pressed", String(active));
}

window.anbridge.onMirrorState(({ serial, active, error }) => {
  mirrorRevision++;
  if (active) activeMirrors.add(serial);
  else activeMirrors.delete(serial);
  updateMirrorButton();
  if (error) toast(error, true);
});

$("mirror").addEventListener("click", async () => {
  const serial = state.serial;
  if (!serial || state.busy || mirrorPending) return;
  mirrorPending = true;
  updateMirrorButton();
  try {
    if (activeMirrors.has(serial)) await window.anbridge.stopMirror(serial);
    else await window.anbridge.startMirror(serial);
  } catch (error) {
    toast(errorMessage(error), true);
  } finally {
    mirrorPending = false;
    updateMirrorButton();
  }
});

async function takeScreenshot() {
  if (state.busy || !state.serial) return;
  setBusy(true, "正在截屏…");
  try {
    const { filename } = await window.anbridge.captureScreenshot(state.serial);
    toast(`截屏已保存到“下载”文件夹\n${filename}`);
  } catch (error) {
    toast(errorMessage(error), true);
  } finally {
    setBusy(false);
  }
}
$("screenshot").addEventListener("click", takeScreenshot);

async function upload(files?: File[]) {
  if (state.busy || !state.serial) return;
  transferStarted = false;
  setBusy(true, "正在发送文件…");
  try {
    const result = files
      ? await window.anbridge.pushDropped(state.serial, state.path, files)
      : await window.anbridge.push(state.serial, state.path);
    if (!result.canceled) {
      toast(
        result.completed
          ? `已发送 ${result.completed} 个文件`
          : "没有文件被发送",
      );
      await loadFiles();
    } else if (transferStarted) {
      toast("传输已取消，设备上可能保留未传完的文件。", true);
      await loadFiles();
    }
  } catch (error) {
    toast(errorMessage(error), true);
    await loadFiles();
  } finally {
    $("transfer-panel").classList.add("hidden");
    setBusy(false);
  }
}
async function download(entry: FileEntry) {
  if (state.busy || !state.serial) return;
  transferStarted = false;
  setBusy(true, "正在保存到 Mac…");
  try {
    const result = await window.anbridge.pull(state.serial, entry);
    if (!result.canceled) toast(`已保存到 ${result.destination}`);
    else if (transferStarted) toast("传输已取消。");
  } catch (error) {
    toast(errorMessage(error), true);
  } finally {
    $("transfer-panel").classList.add("hidden");
    setBusy(false);
  }
}
async function downloadSelection() {
  if (state.busy || !state.serial || !fileSearch.selected.size) return;
  const entries = fileSearch.selectedEntries();
  transferStarted = false;
  setBusy(true, "正在保存到 Mac…");
  try {
    const result = await window.anbridge.pullEntries(
      state.serial,
      state.path,
      entries,
    );
    if (!result.canceled)
      toast(`已下载 ${result.completed} 项到 ${result.destination}`);
    else if (transferStarted) toast("传输已取消，已下载的项目会保留。");
  } catch (error) {
    toast(errorMessage(error), true);
  } finally {
    $("transfer-panel").classList.add("hidden");
    setBusy(false);
  }
}
async function removeSelection() {
  if (state.busy || !state.serial || !fileSearch.selected.size) return;
  const entries = fileSearch.selectedEntries();
  setBusy(true, "正在删除…");
  try {
    const result = await window.anbridge.removeEntries(
      state.serial,
      state.path,
      entries,
    );
    if (!result.canceled) {
      toast(`已删除 ${entries.length} 项`);
      await loadFiles();
    }
  } catch (error) {
    toast(errorMessage(error), true);
    await loadFiles();
  } finally {
    setBusy(false);
  }
}
async function remove(entry: FileEntry) {
  if (state.busy || !state.serial) return;
  setBusy(true, "正在删除…");
  try {
    const result = await window.anbridge.removeEntry(
      state.serial,
      state.path,
      entry,
    );
    if (!result.canceled) {
      toast(`已删除 ${entry.name}`);
      await loadFiles();
    }
  } catch (error) {
    toast(errorMessage(error), true);
    await loadFiles();
  } finally {
    setBusy(false);
  }
}
function openRename(entry: FileEntry) {
  if (state.busy || !state.serial) return;
  renameTarget = { serial: state.serial, dir: state.path, name: entry.name };
  input("rename-name").value = entry.name;
  $("rename-error").classList.add("hidden");
  dialog("rename-dialog").showModal();
  input("rename-name").select();
}

listenForConfirmations(window.anbridge);

window.anbridge.onTransferProgress((progress) => {
  transferStarted = true;
  $("transfer-panel").classList.remove("hidden");
  button("cancel-transfer").disabled = false;
  $("transfer-title").textContent =
    progress.direction === "upload" ? "正在发送" : "正在下载";
  $("transfer-name").textContent = progress.name
    ? `${progress.name}${progress.total > 1 ? `（${progress.index}/${progress.total}）` : ""}`
    : "正在准备文件…";
  const bar = $("transfer-progress") as HTMLProgressElement;
  if (progress.percent === null) bar.removeAttribute("value");
  else bar.value = progress.percent;
  $("transfer-percent").textContent =
    progress.percent === null ? "" : `${progress.percent}%`;
});
$("cancel-transfer").addEventListener("click", () => {
  button("cancel-transfer").disabled = true;
  $("transfer-title").textContent = "正在取消…";
  window.anbridge.cancelTransfer();
});

$("cancel-rename").addEventListener("click", () =>
  dialog("rename-dialog").close(),
);
$("rename-dialog").addEventListener("close", () => {
  renameTarget = null;
});
$("rename-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const target = renameTarget;
  const newName = input("rename-name").value;
  if (!target || state.busy) return;
  if (target.serial !== state.serial || target.dir !== state.path) {
    $("rename-error").textContent = "设备或目录已更改，请重新选择文件。";
    $("rename-error").classList.remove("hidden");
    return;
  }
  if (newName === target.name) {
    dialog("rename-dialog").close();
    return;
  }
  setBusy(true, "正在重命名…");
  button("confirm-rename").disabled = true;
  try {
    await window.anbridge.renameEntry(
      target.serial,
      target.dir,
      target.name,
      newName,
    );
    dialog("rename-dialog").close();
    toast(`已重命名为 ${newName}`);
    await loadFiles();
  } catch (error) {
    $("rename-error").textContent = errorMessage(error);
    $("rename-error").classList.remove("hidden");
  } finally {
    button("confirm-rename").disabled = false;
    setBusy(false);
  }
});
$("new-folder").addEventListener("click", () => {
  input("folder-name").value = "";
  dialog("folder-dialog").showModal();
  $("folder-name").focus();
});
$("cancel-folder").addEventListener("click", () =>
  dialog("folder-dialog").close(),
);
$("folder-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const name = input("folder-name").value;
  dialog("folder-dialog").close();
  if (state.busy || !state.serial) return;
  setBusy(true, "正在创建文件夹…");
  try {
    await window.anbridge.createDirectory(state.serial, state.path, name);
    toast(`已创建 ${name}`);
    await loadFiles();
  } catch (error) {
    toast(errorMessage(error), true);
  } finally {
    setBusy(false);
  }
});
$("refresh").addEventListener("click", () => refreshDevices());
$("empty-refresh").addEventListener("click", () => refreshDevices(false, true));
$("refresh-files").addEventListener("click", loadFiles);
$("upload").addEventListener("click", () => upload());
$("select-all").addEventListener("change", () => {
  fileSearch.selectAll(input("select-all").checked);
  renderFiles();
});
$("file-search").addEventListener("input", () => {
  fileSearch.setQuery(input("file-search").value);
  renderFiles();
});
document
  .querySelectorAll<HTMLButtonElement>("[data-directory]")
  .forEach((item) => {
    item.addEventListener("click", () => {
      if (item.dataset.directory) navigate(item.dataset.directory);
    });
  });
$("batch-download").addEventListener("click", () => {
  void downloadSelection();
});
$("batch-delete").addEventListener("click", () => {
  void removeSelection();
});
bindDropZone(
  $("browser"),
  document,
  () =>
    Boolean(
      state.serial && !state.busy && !document.querySelector("dialog[open]"),
    ),
  (files) => {
    void upload(files);
  },
);
$("up").addEventListener("click", () => {
  navigate(state.path.replace(/\/+$/, "").replace(/\/[^/]*$/, "") || "/");
});
refreshDevices();
setInterval(() => refreshDevices(true), 5000);
