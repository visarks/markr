import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { Engine } from "./engine";
import { Toolbar } from "./toolbar";
import type { Mode } from "./types";
import "./overlay.css";

const root = document.getElementById("app") as HTMLElement;

const HINTS: Record<Mode, string> = {
  draw:
    "标记模式：拖拽绘制 · 鼠标停在已有标注上可直接拖动它（按住 Alt 强制绘制）· 矩形按 Shift 画正方形 · 圆形按 Shift 画椭圆 · Esc 退出标注 · X 穿透 · D 选取 · M 标记 · W 白板 · ⌘S 保存 · ⌘C 复制",
  pass:
    "穿透模式：鼠标事件已穿透到下层应用，可直接操作其它程序 · 鼠标移到上方工具栏或自己的标注上即可点击 · X 返回标记模式 · Esc 退出",
  select:
    "选取模式：点击选中，拖拽移动 · 拖拽手柄可缩放 · 方向键微调（⌘/Ctrl + 方向键 一次 10 像素）· Delete 删除 · 工具栏可改选中标注的颜色与粗细",
};

/** 区域标记相关提示 */
const HINT_PICK_REGION = "区域标记：拖拽鼠标选取一块区域，只在这块区域内标注 · Esc 取消";
const HINT_REGION_ON =
  "区域标记：只在选中的区域内标注 · 拖动边框移动区域 · 拖动边角调整大小 · Esc 退出区域标记 · ⌘C 复制 · ⌘S 保存";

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

/** 轻提示 */
function toast(msg: string) {
  let el = document.querySelector<HTMLElement>(".mk-toast");
  if (!el) {
    el = document.createElement("div");
    el.className = "mk-toast";
    root.appendChild(el);
  }
  el.textContent = msg;
  el.classList.add("show");
  window.clearTimeout(Number(el.dataset.timer || 0));
  el.dataset.timer = String(
    window.setTimeout(() => el?.classList.remove("show"), 1800),
  );
}

/** Blob -> base64 */
async function blobToBase64(blob: Blob): Promise<string> {
  const buf = new Uint8Array(await blob.arrayBuffer());
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < buf.length; i += chunk) {
    binary += String.fromCharCode(...buf.subarray(i, i + chunk));
  }
  return btoa(binary);
}

/** 白板 / 保存路径等设置 */
let boardColor = "#ffffff";
let saveDir = "";

async function loadExtraSettings() {
  try {
    const saved = await invoke<Record<string, string>>("get_settings");
    boardColor = saved.boardColor || "#ffffff";
    saveDir = saved.saveDir || "";
    engine.setBoard(engine.boardOn, boardColor);
  } catch {
    /* 忽略读取错误 */
  }
}

function toggleBoard() {
  const on = !engine.boardOn;
  engine.setBoard(on, boardColor);
  toolbar.syncBoard(on);
  toast(on ? "已开启白板" : "已关闭白板");
}

/**
 * 导出图片。
 *
 * 标注层被设置成了「不参与系统截屏」，所以截出来的屏幕图天然不含
 * 标注和工具栏 —— 屏幕上的一切都不用隐藏，标注不会闪一下再消失。
 * 最后把 SVG 标注合成到背景上即可。
 */
async function exportImage(): Promise<Blob> {
  let background: CanvasImageSource | null = null;
  if (!engine.boardOn) {
    try {
      const b64 = await invoke<string>("capture_screen");
      const img = new Image();
      img.src = `data:image/png;base64,${b64}`;
      await img.decode();
      background = img;
    } catch (e) {
      console.error("截屏失败", e);
    }
  }
  return engine.exportPNG(background);
}

async function copyImage() {
  try {
    const blob = await exportImage();
    try {
      await invoke("copy_image", { data: await blobToBase64(blob) });
    } catch {
      // 退回到网页剪贴板
      await navigator.clipboard.write([
        new ClipboardItem({ "image/png": blob }),
      ]);
    }
    toast("已复制到剪贴板");
  } catch {
    toast("复制失败");
  }
}

async function saveImage() {
  try {
    const blob = await exportImage();
    const path = await invoke<string>("save_image", {
      dir: saveDir || null,
      data: await blobToBase64(blob),
    });
    toast(`已保存：${path}`);
  } catch (e) {
    console.error(e);
    toast("保存失败");
  }
}

/** 按当前状态更新底部提示条 */
function updateHint(regionHint?: string) {
  if (regionHint) {
    toolbar.setHint(regionHint);
    return;
  }
  toolbar.setHint(HINTS[engine.mode] ?? HINTS.draw);
}

const engine = new Engine(root, {
  onCommand: (cmd) => {
    if (cmd === "board") toggleBoard();
    else if (cmd === "copy") void copyImage();
    else if (cmd === "save") void saveImage();
  },
  onModeChange: (mode) => {
    toolbar.syncMode(mode);
    // 区域标记进行中时保留区域提示
    if (engine.regionActive) {
      toolbar.setHint(
        engine.regionPicking ? HINT_PICK_REGION : HINT_REGION_ON,
      );
    } else {
      toolbar.setHint(HINTS[mode] ?? HINTS.draw);
    }
    syncModeToBackend(mode);
  },
  onToolChange: () => toolbar.syncTool(),
  onSelect: (el, count) => toolbar.syncSelection(el, count),
  onChange: () => toolbar.syncHistory(),
  onRegionChange: (state) => {
    updateHint(state.picking ? HINT_PICK_REGION : state.region ? HINT_REGION_ON : undefined);
    // 区域标记状态同步给后端，托盘菜单 / 快捷键才知道是「开始」还是「结束」
    void invoke("set_region_active", {
      active: state.picking || !!state.region,
    }).catch(() => undefined);
  },
});

const toolbar = new Toolbar(engine);
root.appendChild(toolbar.el);
root.appendChild(toolbar.hintEl);

toolbar.syncTool();
toolbar.syncMode("draw");
toolbar.setHint(HINTS.draw);

void toolbar.loadSettings();
void loadExtraSettings();

// 后端广播模式变化
void listen<string>("mode:changed", (e) => {
  engine.setMode(e.payload as Mode);
});

// 后端广播：开始 / 结束区域标记
void listen("region:start", () => {
  engine.startRegion();
});

void listen("region:end", () => {
  engine.endRegion();
});

// 后端广播设置变化（主窗口修改时同步过来）
void listen("settings:changed", () => {
  void toolbar.loadSettings();
void loadExtraSettings();
});

// 每次打开标注层都开启一个新会话
void listen("overlay:open", () => {
  engine.clear();
  engine.resetRegion();
  engine.setBoard(false, boardColor);
  toolbar.syncBoard(false);
  engine.select(null);
  engine.setMode("draw");
  toolbar.syncMode("draw");
  toolbar.setHint(HINTS.draw);
  void toolbar.loadSettings();
void loadExtraSettings();
  // 覆盖层窗口刚被重新定位 / 缩放，工具栏矩形可能已经变了，必须重新上报
  reportToolbarRect(true);
  window.setTimeout(() => reportToolbarRect(true), 120);
});

void listen("overlay:close", () => {
  engine.select(null);
  engine.resetRegion();
  toolbar.setHint(HINTS.draw);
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
