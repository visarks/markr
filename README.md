# markr

**纯 Rust** 实现的屏幕标注工具（不依赖 Tauri / WebView / JavaScript）。

技术栈：

| 能力 | 实现 |
| --- | --- |
| GUI / 渲染 | [egui](https://github.com/emilk/egui) + eframe（wgpu） |
| 全局快捷键 | [`global-hotkey`](https://crates.io/crates/global-hotkey) |
| 鼠标穿透 / 窗口层级 | [`objc2-app-kit`](https://crates.io/crates/objc2-app-kit)（AppKit FFI） |
| 显示器定位 | CoreGraphics `CGGetDisplaysWithPoint` + `mouse_position` |
| 中文字体 | egui `system_fonts` 特性（自动回退到系统字体） |
| 中文输入 | egui 0.37 内置 IME（`ImeEvent::Preedit/Commit`） |

## 功能

### 三种模式

| 模式 | 说明 |
| --- | --- |
| **标记** | 正常绘制标注，鼠标不穿透 |
| **穿透** | 鼠标事件穿透到下层应用，可直接操作其它程序，同时保留标注层 |
| **选取** | 选中已绘制的标注进行移动 / 缩放 / 改样式 / 删除 |

### 标注工具

- **画笔**：自由绘制曲线
- **箭头** / **直线**：拖拽绘制
- **激光笔**：与画笔一致，笔迹 1 秒内渐隐消失
- **文字**：点击输入，自动换行、白色描边
- **序号**：点击一次序号自增，自动生成「圆点 + 文本框 + 连接线」；圆点与文本框可分别拖动，连接线自动跟随
- **椭圆**：按住 `Shift` 画正圆
- **矩形**：按住 `Shift` 画正方形

### 样式

颜色、描边粗细、填充色与开关、字号、文字颜色，均可实时调整。
**有选中标注时，样式改动直接作用于该标注。**

### 选取模式

- 选中显示**虚线边框**（白色实线外框 + 蓝色虚线内框）与 **8 个缩放手柄**
- 拖手柄缩放：图形按比例、文字按高度缩字号并重新换行
- 拖拽本体移动；方向键微调 1px，`⌘`/`Ctrl`/`Shift` + 方向键 10px
- `Delete` 删除，`⌘Z` 撤销

### 全局快捷键

| 快捷键 | 功能 |
| --- | --- |
| `⌘⇧M` | 打开 / 关闭标注层 |
| `⌘⇧P` | 切换穿透模式 |
| `⌘⇧S` | 切换选取模式 |
| `⌘⇧D` | 切换标记模式 |
| `Esc` | 退出标注（窗口失焦时自动降级为系统级快捷键） |
| `⌘Q` | 退出应用 |

标注层会显示在**鼠标当前所在显示器**上。

## 运行

```bash
cargo run            # 开发运行
cargo build --release # 打包（产物在 target/release/markr）
```

## 目录结构

```
src/
├── main.rs        # 入口：eframe 窗口配置
├── app.rs         # 状态机、模式切换、指针/键盘交互、文字编辑
├── model.rs       # 数据模型
├── engine.rs      # 元素集合、命中测试、包围盒、缩放、撤销
├── paint.rs       # 绘制（egui Painter）
├── toolbar.rs     # 浮动工具栏
├── hotkeys.rs     # 全局快捷键
├── platform.rs    # 平台能力（穿透 / alpha / 显示器）
└── fonts.rs
```

## 已知限制

- **窗口显隐**：egui 0.37 在窗口隐藏时不再处理视口命令，因此采用「窗口常驻 + `NSWindow.setAlphaValue` 控制显隐」方案。
- **macOS 专有**：`objc2` 相关代码仅在 macOS 编译；其他平台目前只有最小桩实现（穿透 / 置顶 / 多显示器定位需另行适配 Win32 / X11）。
- **egui 版本**：egui 每年大版本会重构 API（0.37 相比 0.32 改动很大），本项目锁定 `0.37`，升级需重新适配。

## 遗留

`legacy/` 目录保留最初的 Tauri + WebView 实现作为功能参考（功能完全一致，可对照回归）。
