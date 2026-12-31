# Third-Party API 注入管理

在 **Antigravity 2.0** 右侧 Aux Pane 侧边栏直接监测和管理 [Antigravity-third-party-API](https://github.com/Chuhe2333/Antigravity-third-party-API) 补丁状态与本地代理健康状况的原生插件（`v1.0.0`，零第三方依赖）。

## 核心功能

- **实时状态监测**：读取 `app.asar`、`bin/language_server.exe` 端点标记、`.antigravity-model-patch/state.json` 及外部原厂备份目录，准确区分以下状态：
  - `已注入`：文件哈希与补丁记录完全一致，且 `language_server.exe` 已指向本地代理。
  - `需重注`：客户端升级或文件指纹变更，建议重新注入。
  - `未注入`：当前为官方原厂状态，可一键注入。
  - `注入中…`：正在执行补丁、预检或还原操作。
  - `注入失败`：上次操作未成功，显示具体错误信息。
- **本地代理健康检查**：实时探测 `http://127.0.0.1:45099/health`，以 `代理在线` / `代理未连接` 徽章展示。
- **一键重新注入**：执行 `scripts/deploy.mjs --patch-language-server`；当 Antigravity 运行中锁定文件时，自动提示并高亮 **`外部重启并重注 (repatch.bat)`** 按钮。
- **兼容性预检**：执行 `scripts/deploy.mjs --check`，只读检查当前客户端版本与补丁兼容性。
- **原厂还原**：执行 `scripts/deploy.mjs --restore`（含二次确认）恢复官方原厂文件。
- **实时操作日志**：在侧边栏底部展示执行命令、标准输出/错误与结果状态，执行期间每 `1.2s` 自动刷新，空闲时每 `30s` 轮询。

## 目录结构

```text
antigravity-third-party-api/
├── plugin.json                      # Antigravity 2.0 插件清单
├── README.md                        # 插件说明文档
├── assets/
│   └── logo.svg                     # 复用仓库文档的官方 Antigravity 图标
├── sidecars/
│   └── third_party_api/
│       ├── sidecar.json             # Aux Pane Sidecar 注册配置
│       └── server.mjs               # 零依赖 Node.js 后端（兼容 SidecarApp 与 --standalone）
└── ui/
    └── app.html                     # 暗色原生侧边栏界面
```

## 安装与更新

1. 将插件目录放置于 Antigravity 2.0 原生插件目录：
   ```text
   %USERPROFILE%\.gemini\config\plugins\antigravity-third-party-api\
   ```
2. 重启一次 **Antigravity 2.0**，即可在 **Plugins** 页面看到 **Third-Party API 注入管理**（Antigravity 会在首次加载时自动向 `config.json` 的 `sidecars` 节点写入运行信息）。
3. 后续更新 `server.mjs` 或 `ui/app.html` 后，sidecar 内置的文件监听会自动退出并触发宿主重启加载。

## 使用方法

1. 打开 Antigravity 2.0 右侧 **Aux Pane**，切换到 **API 注入管理**。
2. 顶部徽章会显示当前补丁状态、代理在线状态与客户端版本号（如 `v2.43.1`）。
3. 常用操作：
   - **刷新状态**：重新校验文件哈希、备份完整性与代理健康接口。
   - **兼容性预检**：在不动文件的前提下验证当前版本是否支持注入。
   - **一键重新注入**：尝试在当前环境调用 `deploy.mjs --patch-language-server`。
     - 若客户端正在运行并触发 `EBUSY` / `EPERM` / `Close Antigravity before deploying`，面板会自动弹出警告并显示黄色按钮 **`外部重启并重注 (repatch.bat)`**；点击后会分离启动仓库根目录下的 `repatch.bat`，按窗口提示完成关闭、重注与重启。
   - **还原原厂文件 (--restore)**：通过已验证的原厂备份恢复官方文件（建议关闭客户端后执行）。

## 技术说明

- **绕过 Electron ASAR 虚拟文件系统**：Antigravity 2.0 宿主通过 `agy-node.cmd` 以 `ELECTRON_RUN_AS_NODE=1` 启动 `Antigravity.exe` 运行 sidecar。插件后端在顶层设置了 `process.noAsar = true`，并在 Electron 环境下优先使用 `original-fs`，避免 `app.asar` 被错误拦截为虚拟目录导致哈希误报。
- **调用真实系统 `node.exe`**：执行 `scripts/deploy.mjs` 时，插件会通过 `where.exe node`（及 `C:\Program Files\nodejs\node.exe` 等标准路径）解析系统 Node.js，并清除子进程环境变量中的 `ELECTRON_RUN_AS_NODE`、设置 `ELECTRON_NO_ASAR=1`，彻底避免 `ENOENT, not found in ...\app.asar`。
- **离线图标内联**：后端启动 `/logo.svg` 路由，同时在渲染 `/` 时将图标内联为 `data:image/svg+xml;base64,...`，在网关和独立模式下均可离线显示。
- **持久化状态文件**：插件将最近状态、检查时间与错误信息记录在 `~/.gemini/antigravity/extension_patch_state.json`，与既有 VS Code 扩展共享状态字段。
- **本地独立调试**：可在终端运行以下命令单独启动测试（默认监听 `127.0.0.1:4198`）：
  ```bash
  node sidecars/third_party_api/server.mjs --standalone 4198
  ```

## 环境变量（可选）

| 变量名 | 说明 | 默认值 |
| --- | --- | --- |
| `ANTIGRAVITY_API_REPO` | `Antigravity-third-party-API` 仓库路径 | `~/.antigravity-third-party-api` |
| `ANTIGRAVITY_RESOURCES_PATH` | Antigravity Desktop `resources` 目录覆盖 | 自动探测 |
| `ANTIGRAVITY_PATCH_BACKUP_DIR` | 原厂备份根目录 | `~/.gemini/antigravity/patch-backups` |
| `ANTIGRAVITY_PROXY_URL` | 本地代理健康检查基地址 | `http://127.0.0.1:45099` |
| `ANTIGRAVITY_SYSTEM_NODE` | 显式指定系统 `node.exe` 路径 | 自动探测 |

## 常见问题

- **为什么客户端开着时点「一键重新注入」会提示文件被锁定？**  
  Windows 会锁定运行中的 `app.asar` 与 `language_server.exe`，这是预期行为。此时直接点击面板上出现的 **`外部重启并重注 (repatch.bat)`** 即可。
- **为什么提示「未找到仓库目录」？**  
  插件默认查找 `%USERPROFILE%\.antigravity-third-party-api\scripts\deploy.mjs`。若仓库位于其他路径，请设置环境变量 `ANTIGRAVITY_API_REPO`。
- **代理显示「代理未连接」怎么办？**  
  请确认本地代理服务已启动且 `http://127.0.0.1:45099/health` 返回 HTTP `200`。

## 卸载方式

1. 关闭 Antigravity 2.0。
2. 删除插件目录 `%USERPROFILE%\.gemini\config\plugins\antigravity-third-party-api\`（如需同时移除仓库内副本，可一并删除 `%USERPROFILE%\.antigravity-third-party-api\plugin\`）。
3. 重新启动 Antigravity 2.0 即可。

## 相关链接

- 主仓库：[https://github.com/Chuhe2333/Antigravity-third-party-API](https://github.com/Chuhe2333/Antigravity-third-party-API)
