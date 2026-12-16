# AnBridge

Mac 上的 Android 文件传输与设备镜像工具。通过 ADB 显示连接的真机和模拟器，浏览设备存储、传输文件，并在电脑上查看和操作设备。

## 运行

需要 macOS 12 或更高版本、Node.js 22.14 或更高版本及 [Android SDK Platform Tools](https://developer.android.com/tools/releases/platform-tools)。在手机上开启开发者选项和 USB 调试，并在连接后允许调试；模拟器启动后会自动显示。

```sh
npm install
npm start
```

AnBridge 会优先查找 `ADB_PATH`、`ANDROID_HOME` 或 `ANDROID_SDK_ROOT`，然后查找 `~/Library/Android/sdk/platform-tools/adb` 和 `PATH` 中的 `adb`。如使用非标准位置，可运行：

```sh
ADB_PATH=/path/to/adb npm start
```

选择左侧设备，默认打开 `/sdcard`。点击文件夹进入，点击文件或右侧下载按钮保存到 Mac；使用“发送文件到设备”选择一个或多个 Mac 文件。文件列表显示修改时间，点击名称或修改时间列标题可升序或降序排序，文件夹始终排在文件前。可以新建文件夹、重命名或删除文件和文件夹；重命名时不会覆盖同名目标，删除前需要确认，且删除不可恢复。发送时若目标文件已存在，会先询问是否替换；若同名目标是文件夹则不会发送；下载文件夹时如目标已存在，请选择其他保存位置。

也可以从 Finder 将一个或多个文件拖入设备文件区域，发送到当前文件夹。暂不支持拖拽文件夹；如果拖入的项目包含文件夹，整批文件都不会发送。

勾选文件或文件夹可进行多选，也可以用列表标题的复选框全选当前目录。选择后可批量下载到同一个 Mac 文件夹，或确认后批量删除；批量下载若发现同名目标，将在开始前停止，请选择其他位置。切换目录或刷新列表会清空选择。

使用“存储、下载、相机、图片、文档”快捷入口可直接打开常用设备目录。搜索框按名称筛选当前文件夹中的文件和文件夹，不搜索子文件夹；全选只选中当前显示的结果，修改搜索内容会清空已选项目。部分设备可能没有某些常用目录。

上传和下载时可查看当前文件的传输进度，并可点击“取消传输”。多文件上传会显示当前文件在批次中的位置；准备阶段或设备未提供进度时显示等待状态。取消上传后，设备上可能保留未传完的文件；取消下载时，Mac 上的已有文件不会被覆盖。

## 设备镜像

选择已连接的设备后，点击顶部“打开镜像”。镜像会在独立窗口中显示，可用鼠标和键盘操作设备；点击“关闭镜像”或关闭镜像窗口即可结束。部分手机需要在开发者选项中额外允许 USB 调试的安全设置，才能通过电脑输入。

镜像使用 [scrcpy](https://github.com/Genymobile/scrcpy)。开发运行需要安装 scrcpy（例如 `brew install scrcpy`）；打包时会从官方发行版下载并校验 scrcpy 和 adb，安装包内附带所需文件及许可证。设置 `SCRCPY_PATH` 可指定开发时使用的 scrcpy。

## 打包

```sh
npm run dist
```

打包命令会下载官方 scrcpy 发行包并校验 SHA-256；生成的 DMG 包含 scrcpy 和 adb。没有 Developer ID 证书时，本地构建使用临时签名，不能代替 Apple 公证；下载或拷贝到其他 Mac 后，macOS 仍可能阻止打开。

合并到 `main` 后，自动发布工作流通过 Conventional Commits 判断是否需要发布：`fix:` 生成补丁版本，`feat:` 生成次版本，带 `!` 或 `BREAKING CHANGE:` 的变更生成主版本；`docs:`、`ci:` 等不触发发布。使用 squash 合并时，PR 标题应采用相同格式。工作流计算版本、构建并验证 Apple Silicon 和 Intel DMG，随后自动创建标签和公开的 GitHub Release；构建失败时不会发布。构建失败后可在 Actions 中重新运行该工作流。

发布版本以 Git 标签和 GitHub Release 为准。自动构建时会将计算出的版本写入构建工作区的 `package.json`，不会向受保护的 `main` 提交版本更新，因此仓库里的版本号可能比最新 Release 低。本地手动打包若要使用发布版本，需要先设置相应版本号。

原有手动流程仍可使用：推送与 `package.json` 版本一致的 `v*` 标签后，GitHub Actions 会构建安装包并创建 Release 草稿。两种发布流程都可以签名并公证最终 DMG。在 GitHub 仓库的 **Settings → Secrets and variables → Actions** 中配置全部以下凭据：

- `CSC_LINK`：Developer ID Application 证书及私钥导出的 `.p12` 文件，使用 base64 编码。
- `CSC_KEY_PASSWORD`：该 `.p12` 文件的密码。
- `APPLE_ID`、`APPLE_APP_SPECIFIC_PASSWORD`、`APPLE_TEAM_ID`：用于 Apple 公证的 Apple 账号、专用密码和开发者团队 ID。

凭据齐全时，每个架构的任务都会签名 App 和 DMG，将最终 DMG 提交给 Apple，附上票据，并通过 Gatekeeper 验证后再上传安装包。五项都未配置时继续使用临时签名。仅配置部分凭据，或者签名、公证、票据或磁盘映像校验失败时，发布构建会停止。请勿将凭据提交到仓库。请在对应架构的 Mac 上打包，避免将错误架构的 scrcpy 放入 DMG。

对于确认来自可信来源、但未公证的安装包，如果 macOS 阻止打开，可先将 AnBridge 拖到“应用程序”，再在终端中仅移除该应用的下载隔离标记：

```sh
/usr/bin/xattr -dr com.apple.quarantine '/Applications/AnBridge.app'
```

这会跳过 macOS 对该应用的下载来源验证；只对信任的安装包使用。也可以先尝试 [Apple 说明的“仍要打开”操作](https://support.apple.com/zh-cn/102445)。

## 图标

界面使用 [Fluent UI System Icons](https://github.com/microsoft/fluentui-system-icons)。图标以 SVG 形式随应用打包，许可证见 `src/icons/LICENSE`。

## 开发

应用源码和测试使用 TypeScript，`npm run build` 会先进行严格类型检查，再将 Electron 主进程与界面代码编译到 `build/`。`npm run format` 可统一格式化源码。

### 源码导览

- `src/main.ts`：启动 Electron 窗口并注册进程间通信。
- `src/ipc.ts`：接收界面请求，处理文件选择、确认和传输。
- `src/preload.ts` 与 `src/shared/types.ts`：定义界面可以调用的接口及共享数据类型。
- `src/adb.ts`：查找并调用 adb，读取设备和文件，执行设备端文件操作。
- `src/renderer.ts`：维护界面状态，响应设备选择、导航和文件操作。
- `src/file-list.ts`、`src/sort.ts`、`src/confirmation-dialog.ts`：分别负责文件列表显示、排序和确认弹窗。
- `src/index.html` 与 `src/style.css`：界面结构和样式；`test/` 包含自动测试。

例如，发送文件时，`renderer.ts` 调用 `preload.ts` 暴露的接口，`ipc.ts` 处理文件选择和覆盖确认，最后由 `adb.ts` 调用 adb。界面不直接访问 Node.js 或设备。

## 检查

```sh
npm test
```
