# markr

基于 [Tauri v2](https://tauri.app) + Vite + TypeScript（vanilla-ts 模板）的跨平台桌面应用。

## 环境要求

- Rust（stable，建议 1.77+）
- Node.js 18+
- 系统依赖：macOS 需 Xcode Command Line Tools；Linux 需 `webkit2gtk-4.1`、`libayatana-appindicator3` 等

## 常用命令

```bash
npm install            # 安装前端依赖
npm run tauri dev      # 开发模式（热重载）
npm run tauri build    # 打包桌面应用
npm run tauri android dev   # Android 开发
npm run tauri ios dev       # iOS 开发

npm run dev            # 仅启动 Vite 前端服务
npm run build          # 仅构建前端
```

## 目录结构

```
markr/
├── index.html            # 前端入口
├── src/                  # 前端源码（main.ts / styles.css / assets）
├── src-tauri/
│   ├── src/              # Rust 后端（lib.rs 命令与插件、main.rs 入口）
│   ├── capabilities/     # 权限配置
│   ├── icons/            # 应用图标
│   ├── Cargo.toml        # Rust 依赖
│   └── tauri.conf.json   # 应用与打包配置
└── vite.config.ts        # Vite 配置（固定端口 1420）
```

## 添加 Rust 命令

在 `src-tauri/src/lib.rs` 中定义命令并注册：

```rust
#[tauri::command]
fn greet(name: &str) -> String {
    format!("Hello, {}!", name)
}

// .invoke_handler(tauri::generate_handler![greet])
```

前端通过 `@tauri-apps/api/core` 调用：

```ts
import { invoke } from "@tauri-apps/api/core";
const msg = await invoke<string>("greet", { name: "markr" });
```

## 推荐 IDE

- VS Code + [Tauri](https://marketplace.visualstudio.com/items?itemName=tauri-apps.tauri-vscode) + rust-analyzer
