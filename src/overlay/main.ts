import { listen } from "@tauri-apps/api/event";
import { Engine } from "./engine";
import { Toolbar } from "./toolbar";
import type { Mode } from "./types";
import "./overlay.css";

const root = document.getElementById("app") as HTMLElement;

const HINTS: Record<Mode, string> = {
  draw:
    "标记模式：拖拽绘制 · 按住 Shift 画正方形/正圆 · Esc 退出标注 · ⌘⇧P 穿透 · ⌘⇧S 选取",
  pass:
    "穿透模式：鼠标事件已穿透到下层应用，可直接点击屏幕操作 · 按 ⌘⇧P 或 Esc 返回标注",
  select:
    "选取模式：点击选中，拖拽移动 · 拖拽手柄可缩放 · 方向键微调（⌘/Ctrl + 方向键 一次 10 像素）· Delete 删除 · 工具栏可改选中标注的颜色与粗细",
};

const engine = new Engine(root, {
  onModeChange: (mode) => {
    toolbar.syncMode(mode);
    toolbar.setHint(HINTS[mode] ?? HINTS.draw);
  },
  onToolChange: () => toolbar.syncTool(),
  onSelect: (el) => toolbar.syncSelection(el),
});

const toolbar = new Toolbar(engine);
root.appendChild(toolbar.el);
root.appendChild(toolbar.hintEl);

toolbar.syncTool();
toolbar.syncMode("draw");
toolbar.setHint(HINTS.draw);

void toolbar.loadSettings();

// 后端广播模式变化
void listen<string>("mode:changed", (e) => {
  engine.setMode(e.payload as Mode);
});

// 后端广播设置变化（主窗口修改时同步过来）
void listen("settings:changed", () => {
  void toolbar.loadSettings();
});

// 每次打开标注层都开启一个新会话
void listen("overlay:open", () => {
  engine.clear();
  engine.select(null);
  engine.setMode("draw");
  toolbar.syncMode("draw");
  toolbar.setHint(HINTS.draw);
  void toolbar.loadSettings();
});

void listen("overlay:close", () => {
  engine.select(null);
});
