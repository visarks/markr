import { invoke } from "@tauri-apps/api/core";
import {
  DEFAULT_STYLE,
  type MarkEl,
  type Mode,
  type Pt,
  type Style,
  type Tool,
} from "./types";

const SVG_NS = "http://www.w3.org/2000/svg";
const FONT_STACK =
  '-apple-system, BlinkMacSystemFont, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Segoe UI", sans-serif';
const TEXT_BOX_WIDTH = 320;
const LASER_LIFETIME = 1000;

type Handle = "nw" | "n" | "ne" | "e" | "se" | "s" | "sw" | "w";

interface BBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** 区域标记：一块矩形区域（视口坐标） */
interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** 缩放开始时对元素几何的快照，保证每帧都相对原始状态计算 */
interface Geom {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  pts?: Pt[];
  text?: string;
  fontSize: number;
  wrapW?: number;
}

const HANDLES: Handle[] = ["nw", "n", "ne", "e", "se", "s", "sw", "w"];

const HANDLE_CURSOR: Record<Handle, string> = {
  nw: "nwse-resize",
  n: "ns-resize",
  ne: "nesw-resize",
  e: "ew-resize",
  se: "nwse-resize",
  s: "ns-resize",
  sw: "nesw-resize",
  w: "ew-resize",
};

type DragState =
  | null
  | { kind: "draw"; el: MarkEl }
  /** 拖动区域边框：移动区域 */
  | { kind: "pick"; x0: number; y0: number }
  | { kind: "region-move"; ox: number; oy: number; box: Rect }
  /** 拖动区域手柄：调整区域大小 */
  | { kind: "region-resize"; handle: Handle; box: Rect }
  | { kind: "move"; ids: string[]; ox: number; oy: number }
  | { kind: "marquee"; x0: number; y0: number }
  | { kind: "part"; el: MarkEl; part: "badge" | "label"; ox: number; oy: number }
  | {
      kind: "resize";
      el: MarkEl;
      handle: Handle;
      box: BBox;
      orig: Geom;
    };

interface LaserStroke {
  pts: Pt[];
  born: number;
}

function svg<K extends keyof SVGElementTagNameMap>(
  tag: K,
  attrs: Record<string, string | number> = {},
): SVGElementTagNameMap[K] {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
  return el;
}

function uid(): string {
  return Math.random().toString(36).slice(2, 10);
}

export interface EngineHooks {
  onChange?: () => void;
  onModeChange?: (mode: Mode) => void;
  onToolChange?: (tool: Tool) => void;
  /** 白板 / 复制 / 保存 等命令 */
  onCommand?: (cmd: Command) => void;
  onStyleChange?: (style: Style) => void;
  onSeqChange?: (seq: number) => void;
  onSelect?: (el: MarkEl | null, count: number) => void;
  /** 区域标记状态变化 */
  onRegionChange?: (state: RegionState) => void;
  /** 是否进入 / 退出「选择标注范围」阶段 */
  onPickingChange?: (picking: boolean) => void;
}

/** 区域标记状态 */
export interface RegionState {
  /** 是否正在拖拽选取区域 */
  picking: boolean;
  /** 已选中的区域（null 表示未选取） */
  region: Rect | null;
}

/**
 * 标注引擎：负责 SVG 场景渲染、指针交互、元素增删改、键盘快捷键。
 */
/** 工具栏命令 */
export type Command = "board" | "copy" | "save";

/** 快捷键 -> 工具 */
const TOOL_KEYS: Record<string, Tool> = {
  "1": "pen",
  "2": "highlighter",
  "3": "arrow",
  "4": "rect",
  "5": "ellipse",
  "6": "line",
  "7": "laser",
  "t": "text",
  "T": "text",
  "n": "number",
  "N": "number",
};

export class Engine {
  readonly root: HTMLElement;
  readonly svg: SVGSVGElement;
  private scene: SVGGElement;
  private laserLayer: SVGGElement;
  private selectionLayer: SVGGElement;
  private regionLayer: SVGGElement;
  private pickLayer: SVGGElement;

  els: MarkEl[] = [];
  mode: Mode = "draw";
  tool: Tool = "pen";
  style: Style = { ...DEFAULT_STYLE };
  selectedIds: string[] = [];

  private seq = 0;
  private drag: DragState = null;
  /** 框选矩形 */
  private marquee: { x0: number; y0: number; x1: number; y1: number } | null =
    null;
  /** 标记模式下悬停的元素（用于显示可拖动边框） */
  private hoverId: string | null = null;
  /**
   * 刚画出来、鼠标还没离开的标注。
   * 在它上面接着画下一笔时不应该把它拖走，否则连续画线会变成「拖动上一笔」。
   */
  private grabLockId: string | null = null;
  private lasers: LaserStroke[] = [];
  private undoStack: string[] = [];
  private redoStack: string[] = [];
  /** 上一次撤销快照的类型与时间，用于合并连续操作 */
  private lastUndoTag: string | null = null;
  private lastUndoAt = 0;
  private nodes = new Map<string, SVGGElement>();
  /** 白板背景（盖住桌面的一块底色） */
  private boardRect: SVGRectElement | null = null;
  /** 白板是否开启 */
  boardOn = false;
  /** 白板颜色 */
  boardColor = "#ffffff";
  /** 区域标记：已选中的区域（null 表示当前是整屏标注） */
  region: Rect | null = null;
  /** 是否处于「选择标注范围」阶段（单击=全屏标注，拖拽=区域标注） */
  picking = false;
  /** 选择范围时拖拽出来的矩形 */
  private pickDraft: Rect | null = null;
  /** 选择范围时鼠标所在位置（用来画十字准星） */
  private pickMouse: Pt | null = null;
  private editor: HTMLTextAreaElement | null = null;
  private editing: {
    el: MarkEl;
    part: "text" | "label";
    /** 该标注是本次编辑新建的（新建时已经记录过一次撤销） */
    created: boolean;
    /** 编辑前的文本，用于判断内容是否真的发生变化 */
    oldText: string;
  } | null = null;
  private measureCtx: CanvasRenderingContext2D;
  /** 各种字号下的基线偏移缓存 */
  private baselineCache = new Map<string, number>();
  private raf = 0;
  private hooks: EngineHooks;

  constructor(root: HTMLElement, hooks: EngineHooks = {}) {
    this.root = root;
    this.hooks = hooks;

    this.svg = svg("svg", { width: "100%", height: "100%" });
    this.svg.setAttribute("role", "application");
    this.svg.setAttribute("aria-label", "标注画布");
    this.syncClass();
    this.scene = svg("g", { class: "mk-scene" });
    this.laserLayer = svg("g", { class: "mk-lasers" });
    this.selectionLayer = svg("g", { class: "mk-selection" });
    this.svg.appendChild(this.laserLayer);
    this.svg.appendChild(this.scene);
    this.svg.appendChild(this.selectionLayer);
    // 区域遮罩压在标注之上，但要在选中框之下，手柄才不会被盖住
    this.regionLayer = svg("g", { class: "mk-region" });
    this.svg.insertBefore(this.regionLayer, this.selectionLayer);
    // 选择标注范围的提示层（整屏矩形框 + 拖拽预览）
    this.pickLayer = svg("g", { class: "mk-pick" });
    this.svg.insertBefore(this.pickLayer, this.regionLayer);
    root.appendChild(this.svg);

    const c = document.createElement("canvas");
    this.measureCtx = c.getContext("2d") as CanvasRenderingContext2D;

    this.bindPointer();
    this.bindKeyboard();
    this.loop();
    // 窗口尺寸变化后区域遮罩要跟着重画
    window.addEventListener("resize", () => this.renderRegion());
  }

  // ------------------------------------------------------------ 样式与状态

  setMode(mode: Mode) {
    const changed = this.mode !== mode;
    this.mode = mode;
    this.syncClass();
    if (changed && mode !== "select") this.select(null);
    // 切换模式后要重画选中态：标记模式下已经选中的标注，
    // 切到选取模式时选中框与手柄也必须立刻出现
    this.applySelection();
    this.renderSelection();
    this.hooks.onModeChange?.(mode);
  }

  /** 同步画布的 class，供 CSS 控制不同模式下的交互行为 */
  private syncClass() {
    this.svg.setAttribute(
      "class",
      [
        "mk-canvas",
        `mk-mode-${this.mode}`,
        this.mode === "select" ? "mk-select" : "",
        this.tool === "number" ? "mk-tool-number" : "",
      ]
        .filter(Boolean)
        .join(" "),
    );
  }

  setTool(tool: Tool) {
    this.tool = tool;
    this.syncClass();
    this.hooks.onToolChange?.(tool);
  }

  setStyle(patch: Partial<Style>) {
    this.style = { ...this.style, ...patch };
    this.hooks.onStyleChange?.(this.style);
  }

  /** 开关白板：给屏幕加一层背景板 */
  setBoard(on: boolean, color?: string) {
    if (color) this.boardColor = color;
    this.boardOn = on;
    if (on) {
      if (!this.boardRect) {
        this.boardRect = svg("rect", { x: 0, y: 0, width: "100%", height: "100%" });
        this.boardRect.setAttribute("class", "mk-board");
        this.svg.insertBefore(this.boardRect, this.laserLayer);
      }
      this.boardRect.setAttribute("fill", this.boardColor);
    } else if (this.boardRect) {
      this.boardRect.remove();
      this.boardRect = null;
    }
    this.syncBoardRect();
    this.hooks.onChange?.();
  }

  /**
   * 白板底板的范围。
   * 区域标记模式下只把选中的那块区域刷成白板，区域外保持原样。
   */
  private syncBoardRect() {
    if (!this.boardRect) return;
    const r = this.region;
    if (r) {
      this.boardRect.setAttribute("x", String(r.x));
      this.boardRect.setAttribute("y", String(r.y));
      this.boardRect.setAttribute("width", String(r.w));
      this.boardRect.setAttribute("height", String(r.h));
    } else {
      this.boardRect.setAttribute("x", "0");
      this.boardRect.setAttribute("y", "0");
      this.boardRect.setAttribute("width", "100%");
      this.boardRect.setAttribute("height", "100%");
    }
  }

  /** 触发一个工具栏命令 */
  command(cmd: Command) {
    this.hooks.onCommand?.(cmd);
  }

  // ------------------------------------------------------------ 区域标记

  /** 当前是否处于区域标记状态（正在选取区域，或已经有区域） */
  get regionActive(): boolean {
    return this.region !== null;
  }

  /** 区域标记状态（供外部同步界面用） */
  regionState(): RegionState {
    return { picking: false, region: this.region };
  }

  /** 重置区域标记状态（不触发回调，用于打开标注层时清场） */
  resetRegion() {
    this.region = null;
    this.renderRegion();
  }

  /** 结束区域标记：解除区域限制，回到整屏标注（区域内已有的标注保留） */
  endRegion() {
    this.region = null;
    this.renderRegion();
    this.hooks.onRegionChange?.(this.regionState());
  }

  /** 区域的边界 */
  private regionBounds(): {
    left: number;
    top: number;
    right: number;
    bottom: number;
  } | null {
    const r = this.region;
    if (!r) return null;
    return { left: r.x, top: r.y, right: r.x + r.w, bottom: r.y + r.h };
  }

  /** 区域始终保持在屏幕范围内 */
  private clampRegionToViewport() {
    const r = this.region;
    if (!r) return;
    const W = this.svg.clientWidth || window.innerWidth;
    const H = this.svg.clientHeight || window.innerHeight;
    r.w = Math.min(r.w, W);
    r.h = Math.min(r.h, H);
    r.x = Math.min(Math.max(r.x, 0), W - r.w);
    r.y = Math.min(Math.max(r.y, 0), H - r.h);
  }

  /** 把坐标限制在区域内 */
  private clampToRegion(pt: Pt): Pt {
    const b = this.regionBounds();
    if (!b) return pt;
    return {
      x: Math.min(Math.max(pt.x, b.left), b.right),
      y: Math.min(Math.max(pt.y, b.top), b.bottom),
      t: pt.t,
    };
  }

  /** 把标注元素限制在区域内 */
  private clampElToRegion(el: MarkEl) {
    const b = this.regionBounds();
    if (!b) return;
    const cx = (v: number, lo: number, hi: number) =>
      Math.min(Math.max(v, lo), hi);
    el.x1 = cx(el.x1, b.left, b.right);
    el.y1 = cx(el.y1, b.top, b.bottom);
    el.x2 = cx(el.x2, b.left, b.right);
    el.y2 = cx(el.y2, b.top, b.bottom);
    if (el.pts) {
      for (const p of el.pts) {
        p.x = cx(p.x, b.left, b.right);
        p.y = cx(p.y, b.top, b.bottom);
      }
    }
  }

  /**
   * 进入「选择标注范围」阶段。
   * 单击 = 全屏标注，拖拽 = 区域标注。
   */
  startPicking() {
    this.picking = true;
    this.pickDraft = null;
    this.region = null;
    this.renderPicking();
    this.renderRegion();
    this.hooks.onPickingChange?.(true);
  }

  /** 退出「选择标注范围」阶段 */
  stopPicking() {
    this.picking = false;
    this.pickDraft = null;
    this.renderPicking();
    this.hooks.onPickingChange?.(false);
  }

  /** 绘制选择范围的提示层：整屏矩形框 + 拖拽中的预览框 */
  private renderPicking() {
    this.pickLayer.replaceChildren();
    if (!this.picking) return;

    const W = this.svg.clientWidth || window.innerWidth;
    const H = this.svg.clientHeight || window.innerHeight;

    // 整屏的矩形框，提示「现在可以选范围」
    this.pickLayer.appendChild(
      svg("rect", {
        x: 1,
        y: 1,
        width: Math.max(0, W - 2),
        height: Math.max(0, H - 2),
        class: "mk-pick-frame",
      }),
    );

    // 鼠标位置的十字准星
    const m = this.pickMouse;
    if (m) {
      const len = 14;
      this.pickLayer.appendChild(
        svg("line", {
          x1: m.x - len,
          y1: m.y,
          x2: m.x + len,
          y2: m.y,
          class: "mk-pick-cross",
        }),
      );
      this.pickLayer.appendChild(
        svg("line", {
          x1: m.x,
          y1: m.y - len,
          x2: m.x,
          y2: m.y + len,
          class: "mk-pick-cross",
        }),
      );
    }

    // 拖拽中的选区
    const d = this.pickDraft;
    if (d) {
      this.pickLayer.appendChild(
        svg("rect", {
          x: d.x,
          y: d.y,
          width: d.w,
          height: d.h,
          class: "mk-pick-sel",
        }),
      );
    }
  }

  /** 绘制区域遮罩与边框 */
  private renderRegion() {
    this.regionLayer.replaceChildren();
    // 白板底板跟着区域走：区域标记下只填充选中的区域
    this.syncBoardRect();
    const W = this.svg.clientWidth || window.innerWidth;
    const H = this.svg.clientHeight || window.innerHeight;

    // 正在拖拽时只显示虚线预览，选定之后才把区域外压暗
    const active = this.region;
    const box = active;
    if (!box) return;

    if (active) {
      // 区域外压暗（中间挖空区域本身）
      const dim = svg("path", {
        d:
          `M0 0H${W}V${H}H0Z ` +
          `M${active.x} ${active.y}H${active.x + active.w}` +
          `V${active.y + active.h}H${active.x}Z`,
        "fill-rule": "evenodd",
        class: "mk-region-dim",
      });
      this.regionLayer.appendChild(dim);
    }

    const border = svg("rect", {
      x: box.x,
      y: box.y,
      width: box.w,
      height: box.h,
      class: active ? "mk-region-box" : "mk-region-box is-draft",
    });
    this.regionLayer.appendChild(border);

    // 已选中的区域：边框可拖动（移动区域），边角有手柄可调整大小
    if (active) {
      const t = 6; // 边框热区半宽
      const edges: [number, number, number, number][] = [
        [active.x, active.y - t, active.w, t * 2],
        [active.x, active.y + active.h - t, active.w, t * 2],
        [active.x - t, active.y, t * 2, active.h],
        [active.x + active.w - t, active.y, t * 2, active.h],
      ];
      for (const [x, y, w, h] of edges) {
        this.regionLayer.appendChild(
          svg("rect", {
            x,
            y,
            width: w,
            height: h,
            fill: "transparent",
            stroke: "transparent",
            class: "mk-region-edge",
            "data-region-move": "1",
          }),
        );
      }
      for (const handle of HANDLES) {
        const p = handlePoint(active.x, active.y, active.w, active.h, handle);
        this.regionLayer.appendChild(
          svg("rect", {
            x: p.x - 6,
            y: p.y - 6,
            width: 12,
            height: 12,
            rx: 2,
            fill: "#ffffff",
            stroke: "#0a84ff",
            "stroke-width": 1.5,
            class: "mk-region-handle",
            "data-region-handle": handle,
            cursor: HANDLE_CURSOR[handle],
          }),
        );
      }
    }
  }

  /**
   * 把当前画面导出成 PNG。
   * 选中框、激光等临时图层不会导出。
   */
  async exportPNG(background?: CanvasImageSource | null): Promise<Blob> {
    const w = this.svg.clientWidth || window.innerWidth;
    const h = this.svg.clientHeight || window.innerHeight;

    const clone = this.svg.cloneNode(true) as SVGSVGElement;
    clone.querySelector(".mk-selection")?.remove();
    clone.querySelector(".mk-lasers")?.remove();
    // 区域标记的遮罩 / 边框只是辅助线，不导出
    clone.querySelector(".mk-region")?.remove();
    clone.removeAttribute("class");
    clone.setAttribute("width", String(w));
    clone.setAttribute("height", String(h));
    clone.setAttribute("viewBox", `0 0 ${w} ${h}`);
    clone.setAttribute("xmlns", SVG_NS);

    // 把页面样式内联进 SVG，否则导出后文字描边、混色等效果会丢失
    const css: string[] = [];
    for (const sheet of Array.from(document.styleSheets)) {
      try {
        for (const rule of Array.from(sheet.cssRules)) css.push(rule.cssText);
      } catch {
        /* 跨域样式表读不到，跳过 */
      }
    }
    if (css.length) {
      const styleEl = document.createElementNS(SVG_NS, "style");
      styleEl.textContent = css.join("\n");
      clone.insertBefore(styleEl, clone.firstChild);
    }

    const text = new XMLSerializer().serializeToString(clone);
    const url = URL.createObjectURL(
      new Blob([text], { type: "image/svg+xml;charset=utf-8" }),
    );
    try {
      const img = new Image();
      img.src = url;
      await img.decode();
      // 区域标记：只导出选中的那块区域
      const crop = this.region;
      const cw = crop ? Math.max(1, Math.round(crop.w)) : w;
      const ch = crop ? Math.max(1, Math.round(crop.h)) : h;

      const canvas = document.createElement("canvas");
      canvas.width = cw;
      canvas.height = ch;
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("无法创建画布");
      // 背景（未开启白板时是屏幕截图；标注层不参与截屏，所以背景是干净的）
      if (background) {
        const size = sourceSize(background);
        // 截图是显示器的物理像素，标注坐标是逻辑像素
        const sx = size.w ? size.w / w : 1;
        const sy = size.h ? size.h / h : 1;
        if (crop) {
          ctx.drawImage(
            background,
            crop.x * sx,
            crop.y * sy,
            crop.w * sx,
            crop.h * sy,
            0,
            0,
            cw,
            ch,
          );
        } else {
          ctx.drawImage(background, 0, 0, w, h);
        }
      }
      // 标注（SVG 渲染结果，按逻辑像素裁剪）
      if (crop) {
        ctx.drawImage(img, crop.x, crop.y, crop.w, crop.h, 0, 0, cw, ch);
      } else {
        ctx.drawImage(img, 0, 0, w, h);
      }
      const blob = await new Promise<Blob | null>((res) =>
        canvas.toBlob((b) => res(b), "image/png"),
      );
      if (!blob) throw new Error("导出失败");
      return blob;
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  // ------------------------------------------------------------ 渲染

  private render() {
    this.buildScene();
    // SVG 实际排版与 canvas 度量可能有偏差（字体回退、字重、描边），
    // 量测一次真实尺寸后再重建，保证命中区与选中框完全贴合文字。
    if (this.measureTextNodes()) {
      this.buildScene();
    }
    this.applySelection();
    this.renderSelection();
    this.hooks.onChange?.();
  }

  private buildScene() {
    this.scene.replaceChildren();
    this.nodes.clear();
    for (const el of this.els) {
      const node = this.buildNode(el);
      this.nodes.set(el.id, node);
      this.scene.appendChild(node);
    }
  }

  /** 量测所有文字节点的实际渲染尺寸，返回尺寸是否发生变化 */
  private measureTextNodes(): boolean {
    let changed = false;
    for (const el of this.els) {
      if (this.measureEl(el)) changed = true;
    }
    return changed;
  }

  /**
   * 量测单个文字元素的实际渲染尺寸。
   * 缩放 / 改字号后必须重新量测，否则选中框与手柄会停留在旧尺寸上。
   */
  private measureEl(el: MarkEl): boolean {
    if (el.type !== "text" && el.type !== "number") return false;
    const g = this.nodes.get(el.id);
    if (!g) return false;
    const target = (
      el.type === "number"
        ? g.querySelector('[data-part="label"] text')
        : g.querySelector("text")
    ) as SVGTextElement | null;
    if (!target) return false;
    let b: DOMRect;
    try {
      b = target.getBBox();
    } catch {
      return false;
    }
    if (!b.width && !b.height) return false;
    // 白色描边会向外扩展，量测时一并计入
    const pad = Math.max(2, el.width);
    const w = b.width + pad;
    const h = b.height + pad;
    // 锚点与实际渲染出来的位置并不重合（基线 / 行高差异），
    // 记下偏移量，选中框、命中区、编辑框都按真实渲染位置计算。
    const anchorX = el.type === "number" ? el.x2 : el.x1;
    const anchorY = el.type === "number" ? el.y2 : el.y1;
    const dx = b.x - anchorX - pad / 2;
    const dy = b.y - anchorY - pad / 2;
    const changed =
      Math.abs((el.measuredW ?? -1) - w) > 0.5 ||
      Math.abs((el.measuredH ?? -1) - h) > 0.5 ||
      Math.abs((el.measuredDX ?? 999) - dx) > 0.5 ||
      Math.abs((el.measuredDY ?? 999) - dy) > 0.5;
    if (changed) {
      el.measuredW = w;
      el.measuredH = h;
      el.measuredDX = dx;
      el.measuredDY = dy;
    }
    return changed;
  }

  private syncNode(el: MarkEl) {
    const old = this.nodes.get(el.id);
    if (!old) return this.render();
    const node = this.buildNode(el);
    old.replaceWith(node);
    this.nodes.set(el.id, node);
    // 文字尺寸可能已经变化，重新量测以免选中框 / 手柄停留在旧尺寸
    this.measureEl(el);
    this.applySelection();
    this.renderSelection();
    this.hooks.onChange?.();
  }

  private applySelection() {
    for (const [id, node] of this.nodes) {
      node.classList.toggle("mk-selected", this.selectedIds.includes(id));
    }
  }

  private buildNode(el: MarkEl): SVGGElement {
    const g = svg("g", { "data-id": el.id, class: "mk-el" });

    switch (el.type) {
      case "pen":
      case "laser": {
        g.appendChild(
          svg("path", {
            d: pathOf(el.pts ?? []),
            fill: "none",
            stroke: el.stroke,
            "stroke-width": el.width,
            "stroke-linecap": "round",
            "stroke-linejoin": "round",
          }),
        );
        g.appendChild(this.hitStroke(pathOf(el.pts ?? []), 16));
        break;
      }
      case "highlighter": {
        // 荧光笔：粗、半透明、multiply 混合，覆盖在内容上像真实荧光笔
        if (el.pts && el.pts.length >= 2) {
          const path = svg("path", {
            d: pathOf(el.pts),
            fill: "none",
            stroke: withAlpha(el.stroke, 0.45),
            "stroke-width": Math.min(64, Math.max(14, el.width * 3.5)),
            "stroke-linecap": "butt",
            "stroke-linejoin": "round",
          });
          path.setAttribute("style", "mix-blend-mode: multiply");
          g.appendChild(path);
        }
        g.appendChild(this.hitStroke(pathOf(el.pts ?? []), 20));
        break;
      }
      case "line": {
        g.appendChild(
          svg("line", {
            x1: el.x1,
            y1: el.y1,
            x2: el.x2,
            y2: el.y2,
            stroke: el.stroke,
            "stroke-width": el.width,
            "stroke-linecap": "round",
          }),
        );
        g.appendChild(
          this.hitStroke(
            `M ${el.x1} ${el.y1} L ${el.x2} ${el.y2}`,
            16,
          ),
        );
        break;
      }
      case "arrow": {
        // 线段在箭头三角形的底部收尾，
        // 否则圆头线帽会从箭头尖端穿出去，看着像三角和线错位。
        const ang = Math.atan2(el.y2 - el.y1, el.x2 - el.x1);
        const head = this.arrowHeadSize(el);
        g.appendChild(
          svg("line", {
            x1: el.x1,
            y1: el.y1,
            x2: el.x2 - Math.cos(ang) * head * 0.94,
            y2: el.y2 - Math.sin(ang) * head * 0.94,
            stroke: el.stroke,
            "stroke-width": el.width,
            "stroke-linecap": "round",
          }),
        );
        g.appendChild(this.arrowHead(el));
        g.appendChild(
          this.hitStroke(
            `M ${el.x1} ${el.y1} L ${el.x2} ${el.y2}`,
            16,
          ),
        );
        break;
      }
      case "rect": {
        const x = Math.min(el.x1, el.x2);
        const y = Math.min(el.y1, el.y2);
        const w = Math.abs(el.x2 - el.x1);
        const h = Math.abs(el.y2 - el.y1);
        g.appendChild(
          svg("rect", {
            x,
            y,
            width: w,
            height: h,
            rx: 2,
            stroke: el.stroke,
            "stroke-width": el.width,
            fill: el.fill ?? "none",
            "fill-opacity": el.fill ? 0.35 : 1,
            "stroke-linejoin": "round",
          }),
        );
        g.appendChild(
          svg("rect", {
            x,
            y,
            width: w,
            height: h,
            fill: "transparent",
            stroke: "transparent",
            "stroke-width": 16,
            "data-hit": "1",
          }),
        );
        break;
      }
      case "ellipse": {
        const cx = (el.x1 + el.x2) / 2;
        const cy = (el.y1 + el.y2) / 2;
        const rx = Math.abs(el.x2 - el.x1) / 2;
        const ry = Math.abs(el.y2 - el.y1) / 2;
        g.appendChild(
          svg("ellipse", {
            cx,
            cy,
            rx,
            ry,
            stroke: el.stroke,
            "stroke-width": el.width,
            fill: el.fill ?? "none",
            "fill-opacity": el.fill ? 0.35 : 1,
          }),
        );
        g.appendChild(
          svg("ellipse", {
            cx,
            cy,
            rx,
            ry,
            fill: "transparent",
            stroke: "transparent",
            "stroke-width": 16,
            "data-hit": "1",
          }),
        );
        break;
      }
      case "text": {
        g.appendChild(this.textNode(el, el.x1, el.y1, el.text ?? ""));
        // 命中区按实际渲染出来的位置贴，别用锚点推算（两者并不重合）
        const tw = this.textWidth(el);
        const tx = el.x1 + (el.measuredDX ?? 0);
        const ty = el.y1 + (el.measuredDY ?? 0);
        g.appendChild(
          svg("rect", {
            x: tx - 4,
            y: ty - 4,
            width: tw + 8,
            height: this.textHeight(el) + 8,
            fill: "transparent",
            "data-hit": "1",
          }),
        );
        break;
      }
      case "number": {
        const r = Math.max(12, el.fontSize * 0.62);
        const badge = svg("g", { "data-part": "badge" });
        badge.appendChild(
          svg("circle", {
            cx: el.x1,
            cy: el.y1,
            r,
            fill: el.stroke,
            stroke: "#ffffff",
            "stroke-width": 2,
          }),
        );
        const badgeText = svg("text", {
          x: el.x1,
          y: el.y1,
          fill: "#ffffff",
          "font-size": r * 1.05,
          "font-family": FONT_STACK,
          "font-weight": "700",
          "text-anchor": "middle",
          "dominant-baseline": "central",
        });
        badgeText.textContent = String(el.num ?? 1);
        badge.appendChild(badgeText);
        const label = svg("g", { "data-part": "label" });
        label.appendChild(this.textNode(el, el.x2, el.y2, el.text ?? ""));

        // 连接线：序号圆点 → 文本框（指向标签的实际视觉中心）
        const h = this.textHeight(el);
        const targetY = el.y2 + (el.measuredDY ?? 0) + h / 2;
        const ang = Math.atan2(targetY - el.y1, el.x2 - el.x1);
        const sx = el.x1 + Math.cos(ang) * (r + 2);
        const sy = el.y1 + Math.sin(ang) * (r + 2);
        const connector = svg("line", {
          x1: sx,
          y1: sy,
          x2: el.x2,
          y2: targetY,
          stroke: el.stroke,
          "stroke-width": Math.max(1.5, el.width * 0.6),
          "stroke-dasharray": "6 4",
        });

        g.appendChild(connector);
        g.appendChild(badge);
        g.appendChild(label);
        // 命中区域（放在最后以便点击到圆点与文本框）
        const badgeHit = svg("circle", {
          cx: el.x1,
          cy: el.y1,
          r: r + 8,
          fill: "transparent",
          stroke: "transparent",
          "data-hit": "1",
          "data-part": "badge",
        });
        const labelHit = svg("rect", {
          x: el.x2 + (el.measuredDX ?? 0) - 6,
          y: el.y2 + (el.measuredDY ?? 0) - 6,
          width: this.textWidth(el) + 12,
          height: h + 12,
          fill: "transparent",
          stroke: "transparent",
          "data-hit": "1",
          "data-part": "label",
        });
        g.appendChild(badgeHit);
        g.appendChild(labelHit);
        break;
      }
    }
    return g;
  }

  private textNode(el: MarkEl, x: number, y: number, text: string): SVGTextElement {
    const centered = el.align === "center";
    const t = svg("text", {
      x,
      y,
      "text-anchor": centered ? "middle" : "start",
      fill: el.fontColor,
      "font-size": el.fontSize,
      "font-family": FONT_STACK,
      "font-weight": "600",
      "dominant-baseline": "hanging",
      stroke: "#ffffff",
      "stroke-width": Math.max(2, el.width),
      "paint-order": "stroke fill",
      "stroke-linejoin": "round",
    });
    const lines =
      el.lines ?? this.wrap(text, el.fontSize, el.wrapW ?? TEXT_BOX_WIDTH);
    lines.forEach((line, i) => {
      const span = svg("tspan", { x, dy: i === 0 ? 0 : el.fontSize * 1.3 });
      span.textContent = line.length ? line : " ";
      t.appendChild(span);
    });
    return t;
  }

  private hitStroke(d: string, w: number): SVGPathElement {
    return svg("path", {
      d,
      fill: "none",
      stroke: "transparent",
      "stroke-width": w,
      "data-hit": "1",
    });
  }

  /** 箭头三角形长度 */
  private arrowHeadSize(el: MarkEl): number {
    return Math.max(11, el.width * 3.0);
  }

  private arrowHead(el: MarkEl): SVGPolygonElement {
    const ang = Math.atan2(el.y2 - el.y1, el.x2 - el.x1);
    const size = this.arrowHeadSize(el);
    const spread = 0.5;
    const p1 = [
      el.x2,
      el.y2,
      el.x2 - size * Math.cos(ang - spread),
      el.y2 - size * Math.sin(ang - spread),
      el.x2 - size * Math.cos(ang + spread),
      el.y2 - size * Math.sin(ang + spread),
    ];
    return svg("polygon", { points: p1.join(" "), fill: el.stroke });
  }

  private textHeight(el: MarkEl): number {
    if (el.measuredH !== undefined) return el.measuredH;
    const lines =
      el.lines ??
      this.wrap(el.text ?? "", el.fontSize, el.wrapW ?? TEXT_BOX_WIDTH);
    return Math.max(1, lines.length) * el.fontSize * 1.3;
  }

  /** 文本实际占用宽度（用于命中区域计算） */
  private textWidth(el: MarkEl): number {
    if (el.measuredW !== undefined) return el.measuredW;
    const ctx = this.measureCtx;
    ctx.font = `600 ${el.fontSize}px ${FONT_STACK}`;
    const lines =
      el.lines ??
      this.wrap(el.text ?? "", el.fontSize, el.wrapW ?? TEXT_BOX_WIDTH);
    let max = 0;
    for (const line of lines) max = Math.max(max, ctx.measureText(line).width);
    return Math.max(24, max);
  }

  /** 字体在当前字号下的上 / 下伸部高度 */
  private fontMetrics(fontSize: number): { ascent: number; descent: number } {
    const ctx = this.measureCtx;
    ctx.font = `600 ${fontSize}px ${FONT_STACK}`;
    const m = ctx.measureText("中Hxg");
    const ascent = m.fontBoundingBoxAscent ?? fontSize * 0.9;
    const descent = m.fontBoundingBoxDescent ?? fontSize * 0.25;
    return { ascent, descent };
  }

  /**
   * SVG 里 hanging 基线相对锚点的偏移。
   * 用一个临时探针量出来，保证编辑框的位置与最终渲染完全一致
   * （新建文字还没渲染出来时也能算对）。
   */
  private baselineOffset(fontSize: number): number {
    const key = String(fontSize);
    const cached = this.baselineCache.get(key);
    if (cached !== undefined) return cached;
    const probe = svg("text", {
      x: 0,
      y: 0,
      "font-size": fontSize,
      "font-family": FONT_STACK,
      "font-weight": "600",
      "dominant-baseline": "hanging",
    });
    probe.textContent = "中Hxg";
    this.svg.appendChild(probe);
    let offset = 0;
    try {
      offset = probe.getBBox().y;
    } catch {
      /* 量不到就退回 0 */
    }
    probe.remove();
    this.baselineCache.set(key, offset);
    return offset;
  }

  /** 行距与字体实际高度之间的差值的一半 */
  private halfLeading(fontSize: number): number {
    const m = this.fontMetrics(fontSize);
    return Math.max(0, (fontSize * 1.3 - (m.ascent + m.descent)) / 2);
  }

  /** 用 canvas 度量一段文本的实际宽度 */
  private measureTextWidth(text: string, fontSize: number): number {
    const ctx = this.measureCtx;
    ctx.font = `600 ${fontSize}px ${FONT_STACK}`;
    return ctx.measureText(text).width;
  }

  private wrap(text: string, fontSize: number, maxWidth: number): string[] {
    const ctx = this.measureCtx;
    ctx.font = `600 ${fontSize}px ${FONT_STACK}`;
    const out: string[] = [];
    for (const para of text.split("\n")) {
      if (para === "") {
        out.push("");
        continue;
      }
      const tokens = para.match(/[一-龥]|[^\s一-龥]+|\s+/g) ?? [para];
      let line = "";
      for (const tk of tokens) {
        const test = line + tk;
        if (line && ctx.measureText(test).width > maxWidth) {
          out.push(line.replace(/\s+$/, ""));
          line = tk.replace(/^\s+/, "");
        } else {
          line = test;
        }
      }
      out.push(line);
    }
    return out;
  }

  // ------------------------------------------------------------ 指针交互

  private bindPointer() {
    this.svg.addEventListener("pointerdown", (e) => this.onPointerDown(e));
    this.svg.addEventListener("pointermove", (e) => this.onPointerMove(e));
    this.svg.addEventListener("pointerup", (e) => this.onPointerUp(e));
    this.svg.addEventListener("pointercancel", (e) => this.onPointerUp(e));
    this.svg.addEventListener("dblclick", (e) => e.preventDefault());
    this.svg.addEventListener("contextmenu", (e) => e.preventDefault());
  }

  private localPoint(e: PointerEvent): Pt {
    const r = this.svg.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top, t: performance.now() };
  }

  /**
   * 几何命中测试（不依赖 DOM 事件目标），用于「鼠标悬停在标注上」的场景。
   * 返回命中的元素 id 及其部分（序号的圆点 / 文本框）。
   */
  hitAt(
    p: { x: number; y: number },
    tol = 10,
    /** 是否把图形「内部」也算命中（穿透模式下点击标注需要） */
    includeFill = false,
  ): { id: string; part?: "badge" | "label" } | null {
    for (let i = this.els.length - 1; i >= 0; i--) {
      const el = this.els[i];
      switch (el.type) {
        case "pen":
        case "laser":
        case "highlighter": {
          const pts = el.pts ?? [];
          for (let j = 1; j < pts.length; j++) {
            if (distToSegment(p, pts[j - 1], pts[j]) <= tol) {
              return { id: el.id };
            }
          }
          break;
        }
        case "line":
        case "arrow": {
          if (
            distToSegment(
              p,
              { x: el.x1, y: el.y1 },
              { x: el.x2, y: el.y2 },
            ) <= tol
          ) {
            return { id: el.id };
          }
          break;
        }
        case "rect": {
          const x1 = Math.min(el.x1, el.x2);
          const y1 = Math.min(el.y1, el.y2);
          const x2 = Math.max(el.x1, el.x2);
          const y2 = Math.max(el.y1, el.y2);
          const d = distToRectBorder(p, x1, y1, x2, y2);
          if (d <= tol) return { id: el.id };
          if (includeFill && p.x >= x1 && p.x <= x2 && p.y >= y1 && p.y <= y2) {
            return { id: el.id };
          }
          break;
        }
        case "ellipse": {
          const cx = (el.x1 + el.x2) / 2;
          const cy = (el.y1 + el.y2) / 2;
          const rx = Math.abs(el.x2 - el.x1) / 2;
          const ry = Math.abs(el.y2 - el.y1) / 2;
          if (rx > 0.5 && ry > 0.5) {
            const r = Math.hypot((p.x - cx) / rx, (p.y - cy) / ry);
            if (Math.abs(r - 1) * Math.min(rx, ry) <= tol) {
              return { id: el.id };
            }
            if (includeFill && r <= 1) return { id: el.id };
          }
          break;
        }
        case "text": {
          const box = this.textBoxOf(el);
          if (box && inRect(p, box)) return { id: el.id };
          break;
        }
        case "number": {
          const r = Math.max(12, el.fontSize * 0.62);
          const d = Math.hypot(p.x - el.x1, p.y - el.y1);
          if (d <= r + tol) return { id: el.id, part: "badge" };
          const label = this.textBoxOf(el);
          if (label && inRect(p, label)) {
            return { id: el.id, part: "label" };
          }
          break;
        }
      }
    }
    return null;
  }

  /** 元素文本的实际渲染包围盒 */
  private textBoxOf(el: MarkEl): DOMRect | null {
    const g = this.nodes.get(el.id);
    if (!g) return null;
    // 序号里第一个 <text> 是圆点上的数字，要取的是 label 里的文本
    const t = (
      el.type === "number"
        ? g.querySelector('[data-part="label"] text')
        : g.querySelector("text")
    ) as SVGTextElement | null;
    if (!t) return null;
    try {
      const b = t.getBBox();
      return new DOMRect(b.x - 3, b.y - 3, b.width + 6, b.height + 6);
    } catch {
      return null;
    }
  }

  private hitInfo(e: PointerEvent): { el: MarkEl; part?: string } | null {
    const target = e.target as Element | null;
    if (!target) return null;
    const g = target.closest("[data-id]") as SVGGElement | null;
    if (!g) return null;
    const el = this.els.find((x) => x.id === g.getAttribute("data-id"));
    if (!el) return null;
    const partEl = target.closest("[data-part]") as Element | null;
    const part = partEl?.getAttribute("data-part") ?? undefined;
    return { el, part };
  }

  private onPointerDown(e: PointerEvent) {
    if (this.mode === "pass") {
      // 穿透模式：点在已有标注上时切到选取模式并选中它，
      // 这样既能操作下层应用，又能随时调整自己的标注。
      const hit = this.hitAt(this.localPoint(e), 12, true);
      if (hit) {
        this.setMode("select");
        this.select(hit.id);
      }
      return;
    }
    if (this.editing) this.commitEdit();

    // 阻止默认行为：否则浏览器会在 pointerdown 之后把焦点移回 body，
    // 导致刚创建的文字/序号编辑框立刻失焦并被清空。
    e.preventDefault();

    const pt = this.localPoint(e);
    try {
      this.svg.setPointerCapture(e.pointerId);
    } catch {
      /* 某些环境下无法捕获指针，忽略 */
    }

    // 选择标注范围：按下后拖拽就是选一块区域，单击就是全屏
    if (this.picking) {
      this.drag = { kind: "pick", x0: pt.x, y0: pt.y };
      this.pickDraft = null;
      this.renderPicking();
      return;
    }

    // 区域标记：拖动边框移动区域，拖动边角手柄调整大小
    if (this.region) {
      const target = e.target as Element | null;
      const handleEl = target?.closest?.(
        "[data-region-handle]",
      ) as SVGElement | null;
      if (handleEl) {
        const handle = handleEl.getAttribute("data-region-handle") as Handle;
        this.drag = {
          kind: "region-resize",
          handle,
          box: { ...this.region },
        };
        return;
      }
      const edgeEl = target?.closest?.(
        "[data-region-move]",
      ) as SVGElement | null;
      if (edgeEl) {
        const r = this.region;
        this.drag = {
          kind: "region-move",
          ox: pt.x - r.x,
          oy: pt.y - r.y,
          box: { ...r },
        };
        return;
      }
    }

    // 区域标记：区域之外不响应任何操作
    if (this.region && !inRect(pt, this.regionBounds()!)) return;

    if (this.mode === "select") {
      // 缩放手柄优先处理
      const handleEl = (e.target as Element | null)?.closest?.(
        "[data-handle]",
      ) as SVGElement | null;
      if (handleEl && this.selected) {
        const handle = handleEl.getAttribute("data-handle") as Handle;
        this.pushUndo();
        const target = this.selected;
        this.drag = {
          kind: "resize",
          el: target,
          handle,
          box: this.bboxOf(target),
          orig: this.snapshot(target),
        };
        return;
      }

      const hit = this.hitInfo(e);
      if (!hit) {
        // 空白处按下 → 框选（拉框选中内部所有标注）
        this.drag = { kind: "marquee", x0: pt.x, y0: pt.y };
        this.marquee = { x0: pt.x, y0: pt.y, x1: pt.x, y1: pt.y };
        this.renderSelection();
        return;
      }
      // 点到已选中的元素时保持多选，便于整体拖动
      if (!this.selectedIds.includes(hit.el.id)) {
        this.select(hit.el.id);
      }
      if (hit.el.type === "number" && hit.part) {
        this.drag = {
          kind: "part",
          el: hit.el,
          part: hit.part as "badge" | "label",
          ox: pt.x,
          oy: pt.y,
        };
      } else {
        this.drag = {
          kind: "move",
          ids: [...this.selectedIds],
          ox: pt.x,
          oy: pt.y,
        };
      }
      this.pushUndo();
      return;
    }

    // 绘制模式
    if (this.tool === "text") {
      // 点到已有文字：边框上 → 拖动，内部 → 再次编辑
      const hit = this.hitAt(pt, 12);
      if (hit) {
        const target = this.els.find((x) => x.id === hit.id);
        if (target && target.type === "text") {
          if (this.onTextBorder(target, pt)) {
            this.select(target.id);
            this.pushUndo();
            this.drag = {
              kind: "move",
              ids: [target.id],
              ox: pt.x,
              oy: pt.y,
            };
          } else {
            this.startEdit(target, "text", false);
          }
          return;
        }
      }
      this.createText(pt);
      return;
    }
    if (this.tool === "number") {
      const hit = this.hitInfo(e);
      if (hit && hit.el.type === "number" && hit.part) {
        this.select(hit.el.id);
        this.drag = {
          kind: "part",
          el: hit.el,
          part: hit.part as "badge" | "label",
          ox: pt.x,
          oy: pt.y,
        };
        this.pushUndo();
        return;
      }
      this.createNumber(pt);
      return;
    }

    // 标记模式下：鼠标停在已有标注上时直接拖动它
    // （按住 Alt / Option 可强制绘制新标注）
    if (!e.altKey) {
      // 刚画完的元素在鼠标离开之前不允许被「悬停拖动」抢走，
      // 否则紧接着画下一笔会变成「拖动上一笔」。
      const raw = this.hitAt(pt, 12);
      const hit = raw && raw.id !== this.grabLockId ? raw : null;
      if (hit) {
        const target = this.els.find((x) => x.id === hit.id);
        if (target) {
          // 文字：点在边框上 → 拖动；点在内部 → 再次进入编辑
          if (target.type === "text") {
            if (this.onTextBorder(target, pt)) {
              this.select(target.id);
              this.pushUndo();
              this.drag = {
                kind: "move",
                ids: [target.id],
                ox: pt.x,
                oy: pt.y,
              };
            } else {
              this.startEdit(target, "text", false);
            }
            return;
          }
          this.select(target.id);
          this.pushUndo();
          this.drag = {
            kind: "move",
            ids: [target.id],
            ox: pt.x,
            oy: pt.y,
          };
          return;
        }
      }
    }

    // 记录快照（不含即将新建的元素），再加入元素
    this.pushUndo();
    const el = this.createEl(this.tool, pt);
    if (this.tool === "laser") {
      this.lasers.push({ pts: [pt], born: performance.now() });
      el.pts = [pt];
    }
    this.els.push(el);
    this.drag = { kind: "draw", el };
    this.syncNode(el);
  }

  private onPointerMove(e: PointerEvent) {
    let pt = this.localPoint(e);
    const d = this.drag;
    if (!d) {
      if (this.picking) {
        // 选择范围阶段：跟踪鼠标位置，画十字准星
        this.pickMouse = pt;
        this.renderPicking();
        return;
      }
      this.updateHoverCursor(pt, e.altKey);
      return;
    }

    if (d.kind === "pick") {
      this.pickDraft = {
        x: Math.min(d.x0, pt.x),
        y: Math.min(d.y0, pt.y),
        w: Math.abs(pt.x - d.x0),
        h: Math.abs(pt.y - d.y0),
      };
      this.renderPicking();
      return;
    }

    if (d.kind === "region-move") {
      this.region = {
        x: pt.x - d.ox,
        y: pt.y - d.oy,
        w: d.box.w,
        h: d.box.h,
      };
      this.clampRegionToViewport();
      this.renderRegion();
      return;
    }

    if (d.kind === "region-resize") {
      const nb = this.resizedBox(d.box, d.handle, pt.x, pt.y);
      this.region = { x: nb.x, y: nb.y, w: nb.w, h: nb.h };
      this.clampRegionToViewport();
      this.renderRegion();
      return;
    }

    // 区域标记：所有绘制动作都限制在区域内
    if (this.region) pt = this.clampToRegion(pt);

    if (d.kind === "draw") {
      const el = d.el;
      if (el.type === "pen" || el.type === "laser" || el.type === "highlighter") {
        const pts = el.pts ?? [];
        const last = pts[pts.length - 1];
        if (!last || Math.hypot(pt.x - last.x, pt.y - last.y) > 1.2) {
          pts.push(pt);
          el.pts = pts;
          if (el.type === "laser") {
            const laser = this.lasers[this.lasers.length - 1];
            if (laser) laser.pts = pts;
          }
        }
      } else {
        el.x2 = pt.x;
        el.y2 = pt.y;
        if (el.type === "rect") {
          if (e.shiftKey) this.snapSquare(el);
        } else if (el.type === "ellipse") {
          // 默认绘制椭圆，按住 Shift 则吸附为正圆
          if (e.shiftKey) this.snapCircle(el);
        }
      }
      this.syncNode(el);
      return;
    }

    if (d.kind === "move") {
      const dx = pt.x - d.ox;
      const dy = pt.y - d.oy;
      d.ox = pt.x;
      d.oy = pt.y;
      for (const id of d.ids) {
        const el = this.get(id);
        if (!el) continue;
        this.translate(el, dx, dy);
        this.syncNode(el);
      }
      this.renderSelection();
      return;
    }

    if (d.kind === "marquee") {
      if (this.marquee) {
        this.marquee.x1 = pt.x;
        this.marquee.y1 = pt.y;
      }
      this.renderSelection();
      return;
    }

    if (d.kind === "resize") {
      const nb = this.resizedBox(d.box, d.handle, pt.x, pt.y);
      this.applyBox(d.el, d.orig, d.box, nb, d.handle);
      this.syncNode(d.el);
      return;
    }

    if (d.kind === "part") {
      const el = d.el;
      const dx = pt.x - d.ox;
      const dy = pt.y - d.oy;
      d.ox = pt.x;
      d.oy = pt.y;
      if (d.part === "badge") {
        el.x1 += dx;
        el.y1 += dy;
      } else {
        el.x2 += dx;
        el.y2 += dy;
      }
      this.syncNode(el);
    }
  }

  /** 悬停在已有标注上时显示移动光标，提示可以直接拖动 */
  private updateHoverCursor(p: { x: number; y: number }, alt: boolean) {
    if (this.mode !== "draw") {
      if (this.hoverId) {
        this.hoverId = null;
        this.renderSelection();
      }
      this.svg.style.cursor = "default";
      return;
    }
    const hit = alt ? null : this.hitAt(p, 12);
    // 鼠标已经离开那个元素 → 解除锁定，之后可以正常拖动它
    if (!hit || hit.id !== this.grabLockId) this.grabLockId = null;
    const id = hit?.id ?? null;
    if (id !== this.hoverId) {
      this.hoverId = id;
      this.renderSelection();
    }
    this.svg.style.cursor = id ? "move" : "crosshair";
  }

  private onPointerUp(e: PointerEvent) {
    const d = this.drag;
    this.drag = null;
    try {
      this.svg.releasePointerCapture(e.pointerId);
    } catch {
      /* ignore */
    }
    if (!d) return;
    if (d.kind === "pick") {
      // 拖出一块区域 → 区域标注；只是点了一下 → 全屏标注
      const r = this.pickDraft;
      this.pickDraft = null;
      this.picking = false;
      this.renderPicking();
      if (r && (r.w >= 8 || r.h >= 8)) {
        this.region = r;
      }
      this.renderRegion();
      this.hooks.onPickingChange?.(false);
      return;
    }
    if (d.kind === "marquee") {
      const m = this.marquee;
      this.marquee = null;
      if (m) {
        const rx = Math.min(m.x0, m.x1);
        const ry = Math.min(m.y0, m.y1);
        const rw = Math.abs(m.x1 - m.x0);
        const rh = Math.abs(m.y1 - m.y0);
        if (rw > 3 || rh > 3) {
          const ids = this.els
            .filter((el) => {
              const b = this.bboxOf(el);
              return !(
                b.x > rx + rw ||
                b.x + b.w < rx ||
                b.y > ry + rh ||
                b.y + b.h < ry
              );
            })
            .map((el) => el.id);
          this.selectMany(ids);
        } else {
          this.select(null);
        }
      }
      this.renderSelection();
      return;
    }
    if (d.kind === "draw") {
      const el = d.el;
      let discarded = false;
      if (el.type === "pen" || el.type === "laser" || el.type === "highlighter") {
        const pts = el.pts ?? [];
        if (pts.length < 2) discarded = true;
      } else if (Math.hypot(el.x2 - el.x1, el.y2 - el.y1) < 3) {
        discarded = true;
      }
      // 激光笔是一次性的，不保留在标注列表里
      if (el.type === "laser") discarded = true;

      if (discarded) {
        this.els = this.els.filter((x) => x.id !== el.id);
        // 什么都没画出来：撤掉刚才那条无意义的撤销记录
        this.popUndo();
        this.render();
        return;
      }
      this.render();
      // 新画出的标注自动保持选中，可以直接调整颜色 / 粗细等样式
      this.select(el.id);
      // 鼠标还停在这条笔画上，先锁定，避免紧接着画下一笔时把它拖走
      this.grabLockId = el.id;
    }
  }

  private snapSquare(el: MarkEl) {
    const side = Math.max(Math.abs(el.x2 - el.x1), Math.abs(el.y2 - el.y1));
    el.x2 = el.x1 + (el.x2 < el.x1 ? -side : side);
    el.y2 = el.y1 + (el.y2 < el.y1 ? -side : side);
  }

  private snapCircle(el: MarkEl) {
    // 以包围盒中心为圆心，取长短边的一半为半径，得到正圆
    const r = Math.max(Math.abs(el.x2 - el.x1), Math.abs(el.y2 - el.y1)) / 2;
    const cx = (el.x1 + el.x2) / 2;
    const cy = (el.y1 + el.y2) / 2;
    el.x1 = cx - r;
    el.y1 = cy - r;
    el.x2 = cx + r;
    el.y2 = cy + r;
  }

  private translate(el: MarkEl, dx: number, dy: number) {
    el.x1 += dx;
    el.y1 += dy;
    el.x2 += dx;
    el.y2 += dy;
    if (el.pts) {
      for (const p of el.pts) {
        p.x += dx;
        p.y += dy;
      }
    }
    // 区域标记：拖动后仍然不能超出区域
    this.clampElToRegion(el);
  }

  // ------------------------------------------------------------ 选中框

  /** 元素的包围盒 */
  private bboxOf(el: MarkEl): BBox {
    switch (el.type) {
      case "pen":
      case "laser": {
        const pts = el.pts ?? [];
        if (!pts.length) return { x: el.x1, y: el.y1, w: 0, h: 0 };
        let minX = Infinity;
        let minY = Infinity;
        let maxX = -Infinity;
        let maxY = -Infinity;
        for (const p of pts) {
          minX = Math.min(minX, p.x);
          minY = Math.min(minY, p.y);
          maxX = Math.max(maxX, p.x);
          maxY = Math.max(maxY, p.y);
        }
        return { x: minX, y: minY, w: maxX - minX, h: maxY - minY };
      }
      case "text": {
        // 用实际渲染出来的位置与尺寸，框才会严丝合缝地贴住文字
        return {
          x: el.x1 + (el.measuredDX ?? 0),
          y: el.y1 + (el.measuredDY ?? 0),
          w: this.textWidth(el),
          h: this.textHeight(el),
        };
      }
      case "number": {
        const r = Math.max(12, el.fontSize * 0.62);
        const lw = this.textWidth(el);
        const lh = this.textHeight(el);
        const lx = el.x2 + (el.measuredDX ?? 0);
        const ly = el.y2 + (el.measuredDY ?? 0);
        const minX = Math.min(el.x1 - r, lx);
        const minY = Math.min(el.y1 - r, ly);
        const maxX = Math.max(el.x1 + r, lx + lw);
        const maxY = Math.max(el.y1 + r, ly + lh);
        return { x: minX, y: minY, w: maxX - minX, h: maxY - minY };
      }
      default: {
        return {
          x: Math.min(el.x1, el.x2),
          y: Math.min(el.y1, el.y2),
          w: Math.abs(el.x2 - el.x1),
          h: Math.abs(el.y2 - el.y1),
        };
      }
    }
  }

  /** 快照元素的可变几何信息 */
  private snapshot(el: MarkEl): Geom {
    return {
      x1: el.x1,
      y1: el.y1,
      x2: el.x2,
      y2: el.y2,
      pts: el.pts?.map((p) => ({ ...p })),
      text: el.text,
      fontSize: el.fontSize,
      wrapW: el.wrapW,
    };
  }

  /** 拖拽手柄后新的包围盒 */
  private resizedBox(b: BBox, handle: Handle, px: number, py: number): BBox {
    let x = b.x;
    let y = b.y;
    let w = b.w;
    let h = b.h;
    if (handle.includes("w")) {
      const nx = Math.min(px, b.x + b.w - 4);
      x = nx;
      w = b.x + b.w - nx;
    }
    if (handle.includes("e")) {
      w = Math.max(4, px - b.x);
    }
    if (handle.includes("n")) {
      const ny = Math.min(py, b.y + b.h - 4);
      y = ny;
      h = b.y + b.h - ny;
    }
    if (handle.includes("s")) {
      h = Math.max(4, py - b.y);
    }
    return { x, y, w, h };
  }

  /**
   * 将元素从原始包围盒缩放到新包围盒。
   * 必须基于拖拽开始时的快照计算，否则每帧都会重复缩放导致尺寸暴涨。
   */
  private applyBox(
    el: MarkEl,
    orig: Geom,
    box: BBox,
    nb: BBox,
    handle: Handle,
  ) {
    const sx = box.w <= 0.5 ? 1 : nb.w / box.w;
    const sy = box.h <= 0.5 ? 1 : nb.h / box.h;

    if (el.type === "text") {
      // 缩放系数：边手柄按该方向的比例，角手柄取较小值（保证文字始终在框内）
      const horizontal = handle.includes("w") || handle.includes("e");
      const vertical = handle.includes("n") || handle.includes("s");
      const scale =
        horizontal && vertical
          ? Math.min(sx, sy)
          : horizontal
            ? sx
            : vertical
              ? sy
              : 1;

      el.fontSize = Math.max(8, Math.round(orig.fontSize * scale));
      this.syncOutline(el);
      el.wrapW = Math.max(40, nb.w);
      el.text = orig.text;
      el.lines = this.wrap(orig.text ?? "", el.fontSize, el.wrapW);

      // 位置：左对齐以左边缘为准，居中文字以中心锚点为准
      const left = handle.includes("w") ? nb.x : box.x;
      const right = handle.includes("e") ? nb.x + nb.w : box.x + box.w;
      el.x1 = el.align === "center" ? (left + right) / 2 : left;
      el.y1 = handle.includes("n") ? nb.y : box.y;
      return;
    }

    const map = (px: number, py: number) => ({
      x: nb.x + (px - box.x) * sx,
      y: nb.y + (py - box.y) * sy,
    });

    const p1 = map(orig.x1, orig.y1);
    const p2 = map(orig.x2, orig.y2);
    el.x1 = p1.x;
    el.y1 = p1.y;
    el.x2 = p2.x;
    el.y2 = p2.y;
    if (orig.pts) {
      el.pts = orig.pts.map((p) => {
        const q = map(p.x, p.y);
        return { x: q.x, y: q.y, t: p.t };
      });
    }
    if (el.type === "number") {
      el.fontSize = Math.max(8, Math.round(orig.fontSize * Math.min(sx, sy)));
      this.syncOutline(el);
      el.text = orig.text;
      el.lines = this.wrap(
        orig.text ?? "",
        el.fontSize,
        orig.wrapW ?? TEXT_BOX_WIDTH,
      );
    }
  }

  /** 绘制选中态：虚线边框 + 缩放手柄 */
  private renderSelection() {
    this.selectionLayer.replaceChildren();

    // 框选矩形
    if (this.marquee) {
      const m = this.marquee;
      const x = Math.min(m.x0, m.x1);
      const y = Math.min(m.y0, m.y1);
      const w = Math.abs(m.x1 - m.x0);
      const h = Math.abs(m.y1 - m.y0);
      this.selectionLayer.appendChild(
        svg("rect", {
          x,
          y,
          width: w,
          height: h,
          fill: "rgba(10,132,255,0.12)",
          stroke: "#0a84ff",
          "stroke-width": 1.2,
          "stroke-dasharray": "6 4",
          "pointer-events": "none",
        }),
      );
    }

    // 标记模式：鼠标悬停在文字上时显示可拖动边框
    if (this.mode === "draw" && this.hoverId) {
      const hovered = this.get(this.hoverId);
      if (hovered && hovered.type === "text") {
        this.drawDashedBox(this.bboxOf(hovered));
      }
    }

    if (this.mode !== "select") return;
    if (!this.selectedIds.length) return;

    // 每个选中元素的边框
    for (const id of this.selectedIds) {
      const el = this.get(id);
      if (!el) continue;
      this.drawDashedBox(this.bboxOf(el));
    }

    // 多选时额外画一个整体包围盒
    if (this.selectedIds.length > 1) {
      this.drawDashedBox(this.groupBox());
    }

    // 单选时显示缩放手柄
    if (this.selectedIds.length === 1) {
      const el = this.get(this.selectedIds[0]);
      if (!el) return;
      const box = this.bboxOf(el);
      // 虚线框与真实包围盒重合，手柄落在真实角点上，
      // 这样抓住手柄时不会出现「一按就跳一下」的偏移。
      for (const handle of HANDLES) {
        const p = handlePoint(box.x, box.y, box.w, box.h, handle);
        this.selectionLayer.appendChild(
          svg("rect", {
            x: p.x - 5,
            y: p.y - 5,
            width: 10,
            height: 10,
            rx: 2,
            fill: "#ffffff",
            stroke: "#0a84ff",
            "stroke-width": 1.6,
            "data-handle": handle,
            class: "mk-handle",
            style: `cursor:${HANDLE_CURSOR[handle]}`,
          }),
        );
      }
    }
  }

  /** 白色实线外框 + 蓝色虚线内框 */
  private drawDashedBox(box: BBox) {
    const { x, y, w, h } = box;
    this.selectionLayer.appendChild(
      svg("rect", {
        x,
        y,
        width: w,
        height: h,
        fill: "none",
        stroke: "rgba(255,255,255,0.9)",
        "stroke-width": 1,
        "pointer-events": "none",
      }),
    );
    this.selectionLayer.appendChild(
      svg("rect", {
        x,
        y,
        width: w,
        height: h,
        fill: "none",
        stroke: "#0a84ff",
        "stroke-width": 1.6,
        "stroke-dasharray": "6 4",
        "pointer-events": "none",
      }),
    );
  }

  /** 所有选中元素的整体包围盒 */
  private groupBox(): BBox {
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const id of this.selectedIds) {
      const el = this.get(id);
      if (!el) continue;
      const b = this.bboxOf(el);
      minX = Math.min(minX, b.x);
      minY = Math.min(minY, b.y);
      maxX = Math.max(maxX, b.x + b.w);
      maxY = Math.max(maxY, b.y + b.h);
    }
    if (!Number.isFinite(minX)) return { x: 0, y: 0, w: 0, h: 0 };
    return { x: minX, y: minY, w: maxX - minX, h: maxY - minY };
  }

  /** 点是否落在文字的边框上（用于区分「拖动边框」与「进入编辑」） */
  private onTextBorder(el: MarkEl, p: { x: number; y: number }): boolean {
    const b = this.bboxOf(el);
    // 边框判定带较窄，避免点击文字本身被误判为拖动边框
    const tol = 6;
    if (
      p.x < b.x - tol ||
      p.x > b.x + b.w + tol ||
      p.y < b.y - tol ||
      p.y > b.y + b.h + tol
    ) {
      return false;
    }
    const d = Math.min(
      Math.abs(p.x - b.x),
      Math.abs(p.x - (b.x + b.w)),
      Math.abs(p.y - b.y),
      Math.abs(p.y - (b.y + b.h)),
    );
    return d <= tol;
  }

  // ------------------------------------------------------------ 创建元素

  /** 文字的白色描边宽度：随字号自适应，不跟随全局「线宽」 */
  private outlineWidth(fontSize: number): number {
    return Math.max(2, Math.round(fontSize * 0.14));
  }

  /** 字号变化后同步描边宽度 */
  private syncOutline(el: MarkEl) {
    if (el.type !== "text" && el.type !== "number") return;
    el.width = this.outlineWidth(el.fontSize);
  }

  private createEl(tool: Tool, pt: Pt): MarkEl {
    const el: MarkEl = {
      id: uid(),
      type: tool,
      x1: pt.x,
      y1: pt.y,
      x2: pt.x,
      y2: pt.y,
      pts: tool === "pen" || tool === "laser" || tool === "highlighter" ? [pt] : undefined,
      stroke: this.style.color,
      width: this.style.width,
      fill: this.style.fill,
      fontSize: this.style.fontSize,
      fontColor: this.style.fontColor,
    };
    // 文字类元素用独立的描边宽度，否则会继承图形工具的线宽
    if (tool === "text" || tool === "number") {
      el.width = this.outlineWidth(el.fontSize);
    }
    return el;
  }

  private createText(pt: Pt) {
    this.pushUndo();
    const el = this.createEl("text", pt);
    // 文字默认以点击位置为锚点水平居中
    el.align = "center";
    this.els.push(el);
    this.render();
    this.select(el.id);
    this.grabLockId = el.id;
    this.startEdit(el, "text", true, true);
  }

  private createNumber(pt: Pt) {
    this.pushUndo();
    this.seq += 1;
    const el = this.createEl("number", pt);
    el.num = this.seq;
    el.x2 = pt.x + 140;
    el.y2 = pt.y - 14;
    // 序号旁边的说明文字不换行，按内容长度伸展
    el.wrapW = 2000;
    this.els.push(el);
    this.render();
    this.select(el.id);
    this.grabLockId = el.id;
    this.hooks.onSeqChange?.(this.seq);
    this.startEdit(el, "label", true, true);
  }

  // ------------------------------------------------------------ 文字编辑

  private startEdit(
    el: MarkEl,
    part: "text" | "label",
    selectAll = true,
    created = false,
  ) {
    this.commitEdit();
    // 编辑既有标注时记录一次撤销，便于撤销文字修改
    if (!created) this.pushUndo();
    const ta = document.createElement("textarea");
    ta.className = "mk-editor";
    ta.spellcheck = false;
    const centered = el.align === "center";
    const isLabel = part === "label";
    const anchorX = isLabel ? el.x2 : el.x1;
    const anchorY = isLabel ? el.y2 : el.y1;
    const wrapW = el.wrapW ?? TEXT_BOX_WIDTH;

    // 左边缘：居中文字按换行宽度居中；其余对齐到实际渲染出来的左边缘
    const left = isLabel
      ? anchorX + (el.measuredDX ?? 0)
      : centered
        ? anchorX - wrapW / 2
        : anchorX + (el.measuredDX ?? 0);
    // 顶边：让编辑框第一行的基线与渲染出来的基线重合（否则提交时文字会跳）
    const dy = el.measuredDY ?? this.baselineOffset(el.fontSize);
    const top = anchorY + dy - this.halfLeading(el.fontSize);

    ta.style.left = `${left}px`;
    ta.style.top = `${top}px`;
    ta.style.width = `${
      isLabel ? Math.max(120, this.textWidth(el) + 24) : wrapW
    }px`;
    if (centered) ta.style.textAlign = "center";
    ta.style.fontSize = `${el.fontSize}px`;
    ta.style.color = el.fontColor;
    // 白色描边的近似，让编辑中的样子与最终渲染一致
    ta.style.textShadow = `0 0 ${Math.max(1, el.width / 2)}px #fff, 0 1px 3px rgba(0,0,0,0.85)`;
    ta.value = el.text ?? "";
    this.root.appendChild(ta);
    this.editor = ta;
    this.editing = { el, part, created, oldText: el.text ?? "" };

    ta.addEventListener("keydown", (ev) => {
      ev.stopPropagation();
      // 回车直接换行（textarea 默认行为）；Esc 结束编辑
      if (ev.key === "Escape") {
        ev.preventDefault();
        this.commitEdit();
      }
    });
    ta.addEventListener("blur", () => this.commitEdit());
    // textarea 在 height:auto 时高度由 rows 决定，量不到内容高度，
    // 必须先归零再读 scrollHeight，否则编辑框永远固定两行高。
    const autosize = () => {
      ta.style.height = "0px";
      ta.style.height = `${ta.scrollHeight}px`;
      if (isLabel) {
        // 序号说明不换行，宽度跟随内容
        ta.style.width = `${Math.max(
          120,
          this.measureTextWidth(ta.value, el.fontSize) + 24,
        )}px`;
      }
    };
    ta.addEventListener("input", autosize);
    // 延迟到下一帧再聚焦，确保不会被本次点击的默认行为抢走焦点
    requestAnimationFrame(() => {
      if (this.editor !== ta) return;
      ta.focus();
      if (selectAll) {
        ta.select();
      } else {
        ta.setSelectionRange(ta.value.length, ta.value.length);
      }
      autosize();
    });
  }

  private commitEdit() {
    const editing = this.editing;
    const ta = this.editor;
    if (!editing || !ta) return;
    this.editing = null;
    this.editor = null;
    const text = ta.value.trim();
    ta.remove();
    if (text) {
      editing.el.text = text;
      editing.el.lines = this.wrap(
        text,
        editing.el.fontSize,
        editing.el.wrapW ?? TEXT_BOX_WIDTH,
      );
    } else if (editing.el.type === "number") {
      // 序号即使没有文字也保留（圆点本身就是有效标注）
      editing.el.text = "";
      editing.el.lines = [""];
    } else {
      // 文字为空则丢弃
      this.els = this.els.filter((x) => x.id !== editing.el.id);
      if (editing.created) {
        // 新建的标注最终没有内容，等于什么都没发生：撤掉那次撤销记录
        this.popUndo();
      }
      this.render();
      this.select(null);
      return;
    }
    // 内容没有变化时不必留下撤销记录
    if (!editing.created && text === editing.oldText) {
      this.popUndo();
    }
    this.render();
    this.select(editing.el.id);
  }


  /** 修改选中元素的样式（颜色、粗细、填充、字号等） */
  applyStyleToSelected(patch: Partial<Style>) {
    if (!this.selectedIds.length) return;
    // 样式调整同样可以撤销（带标记，短时间内的连续拖动会合并为一步）
    if (this.styleDiffers(patch)) this.pushUndo("style");
    for (const id of this.selectedIds) {
      const el = this.get(id);
      if (!el) continue;
      if (patch.color !== undefined) {
        if (el.type === "text") {
          el.fontColor = patch.color;
        } else {
          el.stroke = patch.color;
        }
      }
      if (patch.width !== undefined) el.width = patch.width;
      if (patch.fill !== undefined) el.fill = patch.fill;
      if (patch.fontSize !== undefined) el.fontSize = patch.fontSize;
      if (patch.fontColor !== undefined) el.fontColor = patch.fontColor;
      this.syncOutline(el);
      if (el.type === "text" || el.type === "number") {
        el.lines = this.wrap(
          el.text ?? "",
          el.fontSize,
          el.wrapW ?? TEXT_BOX_WIDTH,
        );
      }
      this.syncNode(el);
    }
  }

  /** 判断所选标注的样式是否真的会被这次修改改变 */
  private styleDiffers(patch: Partial<Style>): boolean {
    for (const id of this.selectedIds) {
      const el = this.get(id);
      if (!el) continue;
      if (patch.color !== undefined) {
        const cur = el.type === "text" ? el.fontColor : el.stroke;
        if (cur !== patch.color) return true;
      }
      if (patch.width !== undefined && el.width !== patch.width) return true;
      if (patch.fill !== undefined && el.fill !== patch.fill) return true;
      if (patch.fontSize !== undefined && el.fontSize !== patch.fontSize)
        return true;
      if (patch.fontColor !== undefined && el.fontColor !== patch.fontColor)
        return true;
    }
    return false;
  }

  // ------------------------------------------------------------ 选择与移动

  select(id: string | null) {
    this.selectedIds = id ? [id] : [];
    this.applySelection();
    this.renderSelection();
    this.hooks.onSelect?.(this.selected, this.selectedIds.length);
  }

  /** 一次选中多个标注（框选） */
  selectMany(ids: string[]) {
    this.selectedIds = [...ids];
    this.applySelection();
    this.renderSelection();
    this.hooks.onSelect?.(this.selected, this.selectedIds.length);
  }

  /** 所有标注的包围盒（视口坐标，扁平化），供穿透模式判断鼠标是否停在标注上 */
  getMarkRects(): number[] {
    const out: number[] = [];
    for (const el of this.els) {
      const b = this.bboxOf(el);
      if (b.w <= 0.5 || b.h <= 0.5) continue;
      out.push(b.x, b.y, b.w, b.h);
    }
    return out;
  }

  /** 按 id 查找元素 */
  get(id: string): MarkEl | undefined {
    return this.els.find((e) => e.id === id);
  }

  get selected(): MarkEl | null {
    return this.els.find((e) => e.id === this.selectedIds[0]) ?? null;
  }

  deleteSelected() {
    if (!this.selectedIds.length) return;
    this.pushUndo();
    const ids = new Set(this.selectedIds);
    this.els = this.els.filter((e) => !ids.has(e.id));
    this.selectedIds = [];
    this.render();
  }

  // ------------------------------------------------------------ 撤销 / 清空

  /**
   * 记录一次撤销快照。
   * 带 tag 的调用会在短时间内合并（例如拖动取色器时连续触发），
   * 避免撤销栈被拖动过程淹没。
   */
  private pushUndo(tag?: string) {
    const now = performance.now();
    this.redoStack = [];
    if (tag && this.lastUndoTag === tag && now - this.lastUndoAt < 800) {
      // 同类操作正在进行中：保留最初的快照，跳过本次记录
      this.lastUndoAt = now;
      return;
    }
    this.undoStack.push(JSON.stringify(this.els));
    if (this.undoStack.length > 100) this.undoStack.shift();
    this.lastUndoTag = tag ?? null;
    this.lastUndoAt = now;
  }

  /** 撤销最近一次快照（用于「操作实际没有产生变化」的情况） */
  private popUndo() {
    this.undoStack.pop();
    this.lastUndoTag = null;
  }

  undo() {
    const last = this.undoStack.pop();
    if (!last) return;
    this.redoStack.push(JSON.stringify(this.els));
    this.els = JSON.parse(last) as MarkEl[];
    // 标注仍然存在时保留选中，方便继续调整样式
    this.selectedIds = this.selectedIds.filter((id) =>
      this.els.some((e) => e.id === id),
    );
    this.render();
  }

  redo() {
    const next = this.redoStack.pop();
    if (!next) return;
    this.undoStack.push(JSON.stringify(this.els));
    this.els = JSON.parse(next) as MarkEl[];
    this.selectedIds = this.selectedIds.filter((id) =>
      this.els.some((e) => e.id === id),
    );
    this.render();
  }

  get canUndo(): boolean {
    return this.undoStack.length > 0;
  }

  get canRedo(): boolean {
    return this.redoStack.length > 0;
  }

  clear() {
    if (this.els.length === 0) return;
    this.pushUndo();
    this.els = [];
    this.selectedIds = [];
    this.render();
  }

  // ------------------------------------------------------------ 键盘

  private bindKeyboard() {
    window.addEventListener("keydown", (e) => {
      if (this.editing) return;
      const mod = this.isMac ? e.metaKey : e.ctrlKey;
      const step = mod || e.shiftKey ? 10 : 1;

      switch (e.key) {
        case "Escape":
          e.preventDefault();
          // 选择范围阶段：取消这次标注
          if (this.picking) {
            this.stopPicking();
            void invoke("close_overlay");
            return;
          }
          // 区域标注中：先退出区域限制
          if (this.region) {
            this.endRegion();
            return;
          }
          void invoke("close_overlay");
          return;
        // 应用内快捷键：切换标注模式
        case "x":
        case "X":
          e.preventDefault();
          this.setMode(this.mode === "pass" ? "draw" : "pass");
          return;
        case "d":
        case "D":
          e.preventDefault();
          this.setMode("select");
          return;
        case "m":
        case "M":
          e.preventDefault();
          this.setMode("draw");
          return;
        // 应用内快捷键：白板
        case "w":
        case "W":
          e.preventDefault();
          this.command("board");
          return;
        case "Delete":
        case "Backspace":
          e.preventDefault();
          this.deleteSelected();
          return;
        case "ArrowUp":
        case "ArrowDown":
        case "ArrowLeft":
        case "ArrowRight": {
          if (!this.selectedIds.length) return;
          e.preventDefault();
          const dx =
            e.key === "ArrowLeft" ? -step : e.key === "ArrowRight" ? step : 0;
          const dy = e.key === "ArrowUp" ? -step : e.key === "ArrowDown" ? step : 0;
          this.pushUndo();
          for (const id of this.selectedIds) {
            const el = this.get(id);
            if (!el) continue;
            this.translate(el, dx, dy);
            this.syncNode(el);
          }
          this.renderSelection();
          return;
        }
        default:
          break;
      }

      // 切换工具：1 画笔 2 荧光笔 3 箭头 4 矩形 5 椭圆 6 直线 7 激光笔 T 文字 N 序号
      const tool = TOOL_KEYS[e.key];
      if (tool) {
        e.preventDefault();
        this.setTool(tool);
        return;
      }

      // ⌘/Ctrl + ⇧ + C：清空所有标注
      if ((e.key === "c" || e.key === "C") && mod && e.shiftKey) {
        e.preventDefault();
        this.clear();
        return;
      }

      // ⌘/Ctrl + C：复制效果图
      if ((e.key === "c" || e.key === "C") && mod) {
        e.preventDefault();
        this.command("copy");
        return;
      }

      // ⌘/Ctrl + S：保存图片
      if ((e.key === "s" || e.key === "S") && mod) {
        e.preventDefault();
        this.command("save");
        return;
      }

      if ((e.key === "z" || e.key === "Z") && mod) {
        e.preventDefault();
        if (e.shiftKey) {
          this.redo();
        } else {
          this.undo();
        }
        return;
      }
      if ((e.key === "y" || e.key === "Y") && mod) {
        e.preventDefault();
        this.redo();
        return;
      }
    });
  }

  private get isMac(): boolean {
    return navigator.platform.toLowerCase().includes("mac");
  }

  // ------------------------------------------------------------ 激光笔动画

  private loop() {
    const tick = () => {
      const now = performance.now();
      if (this.lasers.length) {
        this.lasers = this.lasers.filter((l) => now - l.born < LASER_LIFETIME);
        this.laserLayer.replaceChildren();
        for (const laser of this.lasers) {
          const age = now - laser.born;
          const opacity = Math.max(0, 1 - age / LASER_LIFETIME);
          const p = svg("path", {
            d: pathOf(laser.pts),
            fill: "none",
            stroke: "#ff2d55",
            "stroke-width": 6,
            "stroke-linecap": "round",
            "stroke-linejoin": "round",
            opacity,
          });
          this.laserLayer.appendChild(p);
        }
      }
      this.raf = requestAnimationFrame(tick);
    };
    this.raf = requestAnimationFrame(tick);
  }

  destroy() {
    cancelAnimationFrame(this.raf);
  }
}

function handlePoint(
  x: number,
  y: number,
  w: number,
  h: number,
  handle: Handle,
): { x: number; y: number } {
  switch (handle) {
    case "nw":
      return { x, y };
    case "n":
      return { x: x + w / 2, y };
    case "ne":
      return { x: x + w, y };
    case "e":
      return { x: x + w, y: y + h / 2 };
    case "se":
      return { x: x + w, y: y + h };
    case "s":
      return { x: x + w / 2, y: y + h };
    case "sw":
      return { x, y: y + h };
    case "w":
    default:
      return { x, y: y + h / 2 };
  }
}

/** 点是否在矩形内 */
function inRect(
  p: { x: number; y: number },
  r: { left: number; top: number; right: number; bottom: number },
): boolean {
  return (
    p.x >= r.left && p.x <= r.right && p.y >= r.top && p.y <= r.bottom
  );
}

/** 点到线段的距离 */
function distToSegment(
  p: { x: number; y: number },
  a: { x: number; y: number },
  b: { x: number; y: number },
): number {
  const abx = b.x - a.x;
  const aby = b.y - a.y;
  const len2 = abx * abx + aby * aby;
  if (len2 < 1e-6) return Math.hypot(p.x - a.x, p.y - a.y);
  let t = ((p.x - a.x) * abx + (p.y - a.y) * aby) / len2;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(p.x - (a.x + abx * t), p.y - (a.y + aby * t));
}

/** 点到矩形边框的距离（内部返回到最近边的距离） */
function distToRectBorder(
  p: { x: number; y: number },
  x1: number,
  y1: number,
  x2: number,
  y2: number,
): number {
  const dx = Math.max(x1 - p.x, 0, p.x - x2);
  const dy = Math.max(y1 - p.y, 0, p.y - y2);
  if (dx === 0 && dy === 0) {
    return Math.min(p.x - x1, x2 - p.x, p.y - y1, y2 - p.y);
  }
  return Math.hypot(dx, dy);
}

/** 给十六进制颜色加透明度 */
function withAlpha(hex: string, alpha: number): string {
  let h = hex.replace("#", "").trim();
  if (h.length === 3) h = h.split("").map((c) => c + c).join("");
  if (h.length !== 6) return hex;
  const r = parseInt(h.slice(0, 2), 16);
  const g = parseInt(h.slice(2, 4), 16);
  const b = parseInt(h.slice(4, 6), 16);
  if (Number.isNaN(r) || Number.isNaN(g) || Number.isNaN(b)) return hex;
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

/** 取图片源的像素尺寸 */
function sourceSize(src: CanvasImageSource): { w: number; h: number } {
  if (src instanceof HTMLImageElement) {
    return { w: src.naturalWidth || src.width, h: src.naturalHeight || src.height };
  }
  if (src instanceof HTMLVideoElement) {
    return { w: src.videoWidth, h: src.videoHeight };
  }
  if (src instanceof HTMLCanvasElement) {
    return { w: src.width, h: src.height };
  }
  return { w: 0, h: 0 };
}

function pathOf(pts: Pt[]): string {
  if (!pts.length) return "";
  return pts
    .map((p, i) => `${i === 0 ? "M" : "L"} ${p.x.toFixed(2)} ${p.y.toFixed(2)}`)
    .join(" ");
}
