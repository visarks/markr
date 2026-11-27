import { invoke } from "@tauri-apps/api/core";
import type { Engine } from "./engine";
import {
  DEFAULT_STYLE,
  type MarkEl,
  type Mode,
  type Style,
  type Tool,
} from "./types";

const TYPE_LABEL: Record<string, string> = {
  pen: "画笔",
  arrow: "箭头",
  line: "直线",
  laser: "激光笔",
  text: "文字",
  number: "序号",
  ellipse: "椭圆",
  rect: "矩形",
};

const PALETTE = [
  "#ff3b30",
  "#ff9500",
  "#ffcc00",
  "#34c759",
  "#0a84ff",
  "#5e5ce6",
  "#ffffff",
  "#111111",
];

const TOOLS: { id: Tool; label: string; hint: string }[] = [
  { id: "pen", label: "画笔", hint: "自由绘制" },
  { id: "arrow", label: "箭头", hint: "拖拽绘制箭头" },
  { id: "line", label: "直线", hint: "拖拽绘制直线" },
  { id: "laser", label: "激光笔", hint: "1 秒内渐隐消失" },
  { id: "text", label: "文字", hint: "点击后输入文字" },
  { id: "number", label: "序号", hint: "点击添加自动编号标注" },
  { id: "ellipse", label: "椭圆", hint: "按住 Shift 绘制正圆" },
  { id: "rect", label: "矩形", hint: "按住 Shift 绘制正方形" },
];

const MODES: { id: Mode; label: string }[] = [
  { id: "draw", label: "标记" },
  { id: "pass", label: "穿透" },
  { id: "select", label: "选取" },
];

export class Toolbar {
  readonly el: HTMLElement;
  readonly hintEl: HTMLElement;
  private engine: Engine;
  private style: Style = { ...DEFAULT_STYLE };

  constructor(engine: Engine) {
    this.engine = engine;
    this.el = document.createElement("div");
    this.el.className = "mk-toolbar";
    this.el.innerHTML = this.markup();

    this.hintEl = document.createElement("div");
    this.hintEl.className = "mk-hint";

    this.bind();
    this.syncStyle();
  }

  private markup(): string {
    const modeBtns = MODES.map(
      (m) =>
        `<button class="mk-btn mk-mode-btn" data-mode="${m.id}" title="${m.label}模式">${m.label}</button>`,
    ).join("");

    const toolBtns = TOOLS.map(
      (t) =>
        `<button class="mk-btn mk-tool-btn" data-tool="${t.id}" title="${t.hint}">${t.label}</button>`,
    ).join("");

    const swatches = PALETTE.map(
      (c) =>
        `<button class="mk-swatch" data-color="${c}" style="background:${c}"></button>`,
    ).join("");

    return `
      <div class="mk-bar">
        <div class="mk-group">${modeBtns}</div>
        <span class="mk-badge" id="mk-sel">未选中</span>
        <div class="mk-sep"></div>
        <div class="mk-group mk-tools">${toolBtns}</div>
        <div class="mk-sep"></div>
        <div class="mk-group">
          <span class="mk-label">粗细</span>
          <input class="mk-range" id="mk-width" type="range" min="1" max="30" step="1" />
          <span class="mk-value" id="mk-width-val">4</span>
        </div>
        <div class="mk-group mk-swatches">${swatches}
          <input class="mk-color" id="mk-color" type="color" title="自定义颜色" />
        </div>
        <div class="mk-sep"></div>
        <div class="mk-group">
          <label class="mk-check"><input type="checkbox" id="mk-fill-toggle" /><span>填充</span></label>
          <input class="mk-color" id="mk-fill" type="color" title="填充颜色" />
        </div>
        <div class="mk-group">
          <span class="mk-label">字号</span>
          <input class="mk-range" id="mk-font" type="range" min="10" max="72" step="1" />
          <span class="mk-value" id="mk-font-val">22</span>
        </div>
        <div class="mk-group">
          <input class="mk-color" id="mk-font-color" type="color" title="文字颜色" />
        </div>
        <div class="mk-sep"></div>
        <div class="mk-group">
          <button class="mk-btn" id="mk-undo" title="撤销 (⌘Z)">撤销</button>
          <button class="mk-btn" id="mk-clear" title="清空所有标注">清空</button>
          <button class="mk-btn mk-danger" id="mk-exit" title="退出标注 (Esc)">退出</button>
        </div>
      </div>`;
  }

  private bind() {
    this.el.querySelectorAll<HTMLButtonElement>("[data-mode]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const mode = btn.dataset.mode as Mode;
        // 本地立即生效，同时同步给后端（后端负责鼠标穿透等系统级行为）
        this.engine.setMode(mode);
        this.engine.select(null);
        void invoke("set_mode_cmd", { mode }).catch(() => undefined);
      });
    });

    this.el.querySelectorAll<HTMLButtonElement>("[data-tool]").forEach((btn) => {
      btn.addEventListener("click", () => {
        this.engine.setTool(btn.dataset.tool as Tool);
        this.syncTool();
      });
    });

    this.el.querySelectorAll<HTMLButtonElement>("[data-color]").forEach((btn) => {
      btn.addEventListener("click", () => {
        this.applyStyle({ color: btn.dataset.color as string });
      });
    });

    const width = this.el.querySelector<HTMLInputElement>("#mk-width")!;
    width.addEventListener("input", () => {
      this.applyStyle({ width: Number(width.value) });
    });

    const font = this.el.querySelector<HTMLInputElement>("#mk-font")!;
    font.addEventListener("input", () => {
      this.applyStyle({ fontSize: Number(font.value) });
    });

    const color = this.el.querySelector<HTMLInputElement>("#mk-color")!;
    color.addEventListener("input", () => this.applyStyle({ color: color.value }));

    const fontColor = this.el.querySelector<HTMLInputElement>("#mk-font-color")!;
    fontColor.addEventListener("input", () =>
      this.applyStyle({ fontColor: fontColor.value }),
    );

    const fillToggle = this.el.querySelector<HTMLInputElement>("#mk-fill-toggle")!;
    fillToggle.addEventListener("change", () => {
      this.applyStyle({
        fill: fillToggle.checked ? this.style.fill ?? this.style.color : null,
      });
    });

    const fill = this.el.querySelector<HTMLInputElement>("#mk-fill")!;
    fill.addEventListener("input", () => {
      this.applyStyle({ fill: fill.value });
      fillToggle.checked = true;
    });

    this.el.querySelector("#mk-undo")!.addEventListener("click", () => {
      this.engine.undo();
    });
    this.el.querySelector("#mk-clear")!.addEventListener("click", () => {
      this.engine.clear();
    });
    this.el.querySelector("#mk-exit")!.addEventListener("click", () => {
      void invoke("close_overlay");
    });

    this.enableDrag();
  }

  /** 工具栏可拖动，避免遮挡屏幕中央 */
  private enableDrag() {
    let startX = 0;
    let startY = 0;
    let originX = 0;
    let originY = 0;
    let dragging = false;

    this.el.addEventListener("pointerdown", (e) => {
      const target = e.target as HTMLElement;
      if (target.closest("button, input")) return;
      dragging = true;
      startX = e.clientX;
      startY = e.clientY;
      const rect = this.el.getBoundingClientRect();
      originX = rect.left;
      originY = rect.top;
      this.el.setPointerCapture(e.pointerId);
      this.el.classList.add("mk-dragging");
    });

    this.el.addEventListener("pointermove", (e) => {
      if (!dragging) return;
      const x = originX + (e.clientX - startX);
      const y = originY + (e.clientY - startY);
      this.el.style.left = `${x}px`;
      this.el.style.top = `${y}px`;
      this.el.style.right = "auto";
      this.el.style.transform = "none";
    });

    const stop = (e: PointerEvent) => {
      if (!dragging) return;
      dragging = false;
      this.el.classList.remove("mk-dragging");
      try {
        this.el.releasePointerCapture(e.pointerId);
      } catch {
        /* ignore */
      }
    };
    this.el.addEventListener("pointerup", stop);
    this.el.addEventListener("pointercancel", stop);
  }

  private applyStyle(patch: Partial<Style>) {
    this.style = { ...this.style, ...patch };
    this.engine.setStyle(this.style);
    // 若当前有选中元素，样式改动同时作用于它
    if (this.engine.selected) {
      this.engine.applyStyleToSelected(patch);
    }
    this.syncStyle();
    void this.persist();
  }

  /** 取选中元素的样式 */
  private styleOf(el: MarkEl | null): Style | null {
    if (!el) return null;
    return {
      color: el.type === "text" ? el.fontColor : el.stroke,
      width: el.width,
      fill: el.fill,
      fontSize: el.fontSize,
      fontColor: el.fontColor,
    };
  }

  /** 同步选中状态 */
  syncSelection(el: MarkEl | null) {
    const badge = this.el.querySelector("#mk-sel");
    if (badge) {
      badge.textContent = el ? `已选中：${TYPE_LABEL[el.type]}` : "未选中";
      badge.classList.toggle("active", !!el);
    }
    if (el) {
      const st = this.styleOf(el);
      if (st) this.style = st;
      this.syncStyle();
    }
  }

  private async persist() {
    try {
      await invoke("set_settings", {
        settings: {
          color: this.style.color,
          width: String(this.style.width),
          fill: this.style.fill ?? "",
          fontSize: String(this.style.fontSize),
          fontColor: this.style.fontColor,
        },
      });
    } catch {
      /* 忽略持久化错误 */
    }
  }

  /** 从后端读取已保存的设置 */
  async loadSettings() {
    try {
      const saved = await invoke<Record<string, string>>("get_settings");
      const fill = saved.fill ? saved.fill : null;
      this.style = {
        color: saved.color || this.style.color,
        width: Number(saved.width || this.style.width),
        fill,
        fontSize: Number(saved.fontSize || this.style.fontSize),
        fontColor: saved.fontColor || this.style.fontColor,
      };
      this.engine.setStyle(this.style);
      this.syncStyle();
    } catch {
      /* 忽略读取错误 */
    }
  }

  syncStyle() {
    const width = this.el.querySelector<HTMLInputElement>("#mk-width")!;
    const font = this.el.querySelector<HTMLInputElement>("#mk-font")!;
    const color = this.el.querySelector<HTMLInputElement>("#mk-color")!;
    const fontColor = this.el.querySelector<HTMLInputElement>("#mk-font-color")!;
    const fill = this.el.querySelector<HTMLInputElement>("#mk-fill")!;
    const fillToggle = this.el.querySelector<HTMLInputElement>("#mk-fill-toggle")!;

    width.value = String(this.style.width);
    font.value = String(this.style.fontSize);
    color.value = this.style.color;
    fontColor.value = this.style.fontColor;
    fill.value = this.style.fill ?? this.style.color;
    fillToggle.checked = !!this.style.fill;

    this.el.querySelector("#mk-width-val")!.textContent = String(this.style.width);
    this.el.querySelector("#mk-font-val")!.textContent = String(this.style.fontSize);

    this.el
      .querySelectorAll<HTMLButtonElement>("[data-color]")
      .forEach((b) =>
        b.classList.toggle("active", b.dataset.color === this.style.color),
      );
  }

  syncTool() {
    this.el
      .querySelectorAll<HTMLButtonElement>("[data-tool]")
      .forEach((b) =>
        b.classList.toggle("active", b.dataset.tool === this.engine.tool),
      );
  }

  syncMode(mode: Mode) {
    this.el
      .querySelectorAll<HTMLButtonElement>("[data-mode]")
      .forEach((b) =>
        b.classList.toggle("active", b.dataset.mode === mode),
      );
  }

  setHint(text: string) {
    this.hintEl.textContent = text;
  }
}
