import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { Engine } from "./engine";
import { Toolbar } from "./toolbar";
import type { Mode } from "./types";
import "./overlay.css";

const root = document.getElementById("app") as HTMLElement;

const HINTS: Record<Mode, string> = {
  draw:
    "标记模式：拖拽绘制 · 鼠标停在已有标注上可直接拖动它（按住 Alt 强制绘制）· 矩形按 Shift 画正方形 · 圆形按 Shift 画椭圆 · Esc 退出标注 · X 穿透 · D 选取 · M 标记",
  pass:
    "穿透模式：鼠标事件已穿透到下层应用，可直接操作其它程序 · 鼠标移到上方工具栏或自己的标注上即可点击 · X 返回标记模式 · Esc 退出",
  select:
    "选取模式：点击选中，拖拽移动 · 拖拽手柄可缩放 · 方向键微调（⌘/Ctrl + 方向键 一次 10 像素）· Delete 删除 · 工具栏可改选中标注的颜色与粗细",
};

/**
 * 模式同步到后端。
 * 后端负责鼠标穿透等系统级行为，网页层改模式后必须通知后端；
 * 后端广播回来的模式则不再重复下发，避免来回触发。
 */
let sentMode: Mode | null = null;
const syncModeToBackend = (mode: Mode) => {
  if (mode === sentMode) return;
  sentMode = mode;
  void invoke("set_mode_cmd", { mode }).catch(() => undefined);
};

const engine = new Engine(root, {
  onModeChange: (mode) => {
    toolbar.syncMode(mode);
    toolbar.setHint(HINTS[mode] ?? HINTS.draw);
    syncModeToBackend(mode);
  },
  onToolChange: () => toolbar.syncTool(),
  onSelect: (el, count) => toolbar.syncSelection(el, count),
  onChange: () => toolbar.syncHistory(),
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
  // 覆盖层窗口刚被重新定位 / 缩放，工具栏矩形可能已经变了，必须重新上报
  reportToolbarRect(true);
  window.setTimeout(() => reportToolbarRect(true), 120);
});

void listen("overlay:close", () => {
  engine.select(null);
});

// 持续上报工具栏位置：穿透模式下后端据此判断鼠标是否悬停在工具栏上，
// 从而在需要时临时关闭穿透，让面板仍然可以点击。
let lastRect: number[] | null = null;
const reportToolbarRect = (force = false) => {
  const r = toolbar.el.getBoundingClientRect();
  const rect = [r.left, r.top, r.width, r.height];
  const changed =
    force || !lastRect || lastRect.some((v, i) => Math.abs(v - rect[i]) > 0.5);
  if (changed) {
    lastRect = rect;
    void invoke("set_toolbar_rect", { rect }).catch(() => undefined);
  }
};
const trackToolbarRect = () => {
  reportToolbarRect();
  requestAnimationFrame(trackToolbarRect);
};
requestAnimationFrame(trackToolbarRect);
// 窗口尺寸变化（切换显示器 / 改变分辨率）后强制上报一次
window.addEventListener("resize", () => reportToolbarRect(true));

// 持续上报所有标注的包围盒：穿透模式下鼠标停在标注上时同样可以点击选中
let lastMarkKey = "";
const reportMarkRects = () => {
  const rects = engine.getMarkRects();
  const key = rects.join(",");
  if (key === lastMarkKey) return;
  lastMarkKey = key;
  void invoke("set_mark_rects", { rects }).catch(() => undefined);
};
window.setInterval(reportMarkRects, 80);
