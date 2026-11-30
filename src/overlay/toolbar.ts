import { invoke } from "@tauri-apps/api/core";
import type { Engine } from "./engine";
import {
  DEFAULT_STYLE,
  type MarkEl,
  type Mode,
  type Style,
  type Tool,
} from "./types";

/** 图标库（24×24 线性图标） */
const ICONS = {
  mark: `<path d="M12 20h8"/><path d="M16.4 3.6a2.1 2.1 0 0 1 3 3L7.2 18.8 3 20l1.2-4.2Z"/>`,
  select: `<path d="M5 3 19 11l-6.2 1.7L10.3 19 5 3Z"/>`,
  pass: `<rect x="7.5" y="2.5" width="9" height="19" rx="4.5"/><path d="M12 6.5V10"/><path d="M3 3l18 18"/>`,
  undo: `<path d="M9 14 4 9l5-5"/><path d="M4 9h11a5 5 0 0 1 0 10h-4"/>`,
  redo: `<path d="m15 14 5-5-5-5"/><path d="M20 9H9a5 5 0 0 0 0 10h4"/>`,
  clear: `<path d="M4 7h16"/><path d="M9.5 7V4.5h5V7"/><path d="M6.5 7 7.5 20h9L17.5 7"/><path d="M10.5 11v5.5M13.5 11v5.5"/>`,
  exit: `<path d="M18 6 6 18M6 6l12 12"/>`,
  pen: `<path d="M3 18c3.5 0 3-6.5 6.5-6.5S13 18 16.5 18 21 11 21 11"/>`,
  arrow: `<path d="M4.5 12h13.7"/><path d="m13.4 6.6 5.4 5.4-5.4 5.4"/>`,
  line: `<path d="M5.2 18.6 18.8 5.4"/>`,
  laser: `<path d="M12 3.5v3.5M12 17v3.5M3.5 12H7M17 12h3.5"/><circle cx="12" cy="12" r="2.4"/>`,
  rect: `<rect x="3.5" y="5.5" width="17" height="13" rx="1.5"/>`,
  ellipse: `<ellipse cx="12" cy="12" rx="8.5" ry="6.5"/>`,
  number: `<circle cx="6" cy="12" r="3.2"/><path d="M12 8.2h8v7.6h-8z"/>`,
  palette: `<path d="M12 3a9 9 0 1 0 0 18h1.4a2 2 0 0 0 0-4H13a2 2 0 0 1 0-4h3.2A4.8 4.8 0 0 0 21 8c0-3-4-5-9-5Z"/><circle cx="7.6" cy="11.4" r="1"/><circle cx="10.2" cy="7.4" r="1"/><circle cx="15" cy="7.4" r="1"/>`,
  width: `<path d="M3.5 8.5h17" stroke-width="1.4"/><path d="M3.5 15.5h17" stroke-width="4.5"/>`,
  fontsize: `<path d="M2.5 18 6 6h1.2l3.5 12"/><path d="M3.9 13.6h5.4"/><path d="M13.5 18 16.2 10h1L20 18"/><path d="M14.6 15.2h4.3"/>`,
  fill: `<path d="M6.2 10.4 12 4.6l7 7-6.2 6.2H8.6Z"/><path d="M8.6 4.6 4.6 8.6"/><path d="M19 14.5s2 2.6 2 4a2 2 0 1 1-4 0c0-1.4 2-4 2-4Z"/>`,
} as const;

type IconName = keyof typeof ICONS;

const ICON = (name: IconName): string =>
  `<svg class="mk-ico" viewBox="0 0 24 24" aria-hidden="true">${ICONS[name]}</svg>`;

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

  /** 工具栏结构：
   *  1) 标记/选取/穿透 · 撤销/重做 · 清空 · 退出
   *  2) 画笔/箭头/直线/激光笔 · 矩形/椭圆/序号
   *  3) 颜色 · 粗细/字号 · 填充
   */
  private markup(): string {
    const modeBtns = (
      [
        ["draw", "标记", "mark"],
        ["select", "选取", "select"],
        ["pass", "穿透", "pass"],
      ] as const
    )
      .map(
        ([id, label, icon]) =>
          `<button class="mk-btn mk-icon-btn mk-mode-btn" data-mode="${id}" title="${label}模式">${ICON(
            icon,
          )}<span>${label}</span></button>`,
      )
      .join("");

    const toolBtns = (
      [
        ["pen", "画笔", "pen"],
        ["arrow", "箭头", "arrow"],
        ["line", "直线", "line"],
        ["laser", "激光笔", "laser"],
      ] as const
    )
      .map(
        ([id, label, icon]) =>
          `<button class="mk-btn mk-icon-btn" data-tool="${id}" title="${label}">${ICON(
            icon,
          )}<span>${label}</span></button>`,
      )
      .join("");

    const shapeBtns = (
      [
        ["rect", "矩形", "rect"],
        ["ellipse", "椭圆", "ellipse"],
        ["number", "序号", "number"],
      ] as const
    )
      .map(
        ([id, label, icon]) =>
          `<button class="mk-btn mk-icon-btn" data-tool="${id}" title="${label}">${ICON(
            icon,
          )}<span>${label}</span></button>`,
      )
      .join("");

    const swatches = PALETTE.map(
      (c) =>
        `<button class="mk-swatch" data-color="${c}" style="background:${c}" title="${c}"></button>`,
    ).join("");

    return `
      <div class="mk-row">
        <div class="mk-group">${modeBtns}</div>
        <div class="mk-sep"></div>
        <div class="mk-group">
          <button class="mk-btn mk-icon-btn" id="mk-undo" title="撤销 (⌘Z)">${ICON(
            "undo",
          )}<span>撤销</span></button>
          <button class="mk-btn mk-icon-btn" id="mk-redo" title="重做 (⌘⇧Z)">${ICON(
            "redo",
          )}<span>重做</span></button>
          <button class="mk-btn mk-icon-btn" id="mk-clear" title="清空所有标注">${ICON(
            "clear",
          )}<span>清空</span></button>
          <button class="mk-btn mk-icon-btn mk-danger" id="mk-exit" title="退出标注 (Esc)">${ICON(
            "exit",
          )}<span>退出</span></button>
        </div>
      </div>

      <div class="mk-row">
        <div class="mk-group">${toolBtns}</div>
        <div class="mk-sep"></div>
        <div class="mk-group">${shapeBtns}</div>
      </div>

      <div class="mk-row mk-row-style">
        <div class="mk-field">
          ${ICON("palette")}
          <span class="mk-field-label">颜色</span>
          <div class="mk-swatches">${swatches}
            <input class="mk-color" id="mk-color" type="color" title="自定义颜色" />
          </div>
        </div>

        <div class="mk-sep"></div>

        <div class="mk-field">
          ${ICON("width")}
          <span class="mk-field-label">粗细</span>
          <div class="mk-field-ctl">
            <input class="mk-range" id="mk-width" type="range" min="1" max="30" step="1" />
            <span class="mk-value" id="mk-width-val">4</span>
          </div>
        </div>

        <div class="mk-field">
          ${ICON("fontsize")}
          <span class="mk-field-label">字号</span>
          <div class="mk-field-ctl">
            <input class="mk-range" id="mk-font" type="range" min="10" max="72" step="1" />
            <span class="mk-value" id="mk-font-val">22</span>
          </div>
        </div>

        <div class="mk-sep"></div>

        <div class="mk-field">
          ${ICON("fill")}
          <span class="mk-field-label">填充</span>
          <div class="mk-field-ctl">
            <label class="mk-check"><input type="checkbox" id="mk-fill-toggle" /><span>开启</span></label>
            <input class="mk-color" id="mk-fill" type="color" title="填充颜色" />
          </div>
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
      this.syncHistory();
    });
    this.el.querySelector("#mk-redo")!.addEventListener("click", () => {
      this.engine.redo();
      this.syncHistory();
    });
    this.el.querySelector("#mk-clear")!.addEventListener("click", () => {
      this.engine.clear();
      this.syncHistory();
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
    const fill = this.el.querySelector<HTMLInputElement>("#mk-fill")!;
    const fillToggle = this.el.querySelector<HTMLInputElement>("#mk-fill-toggle")!;

    width.value = String(this.style.width);
    font.value = String(this.style.fontSize);
    color.value = this.style.color;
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
      .forEach((b) => b.classList.toggle("active", b.dataset.mode === mode));
  }

  /** 撤销 / 重做按钮的可用状态 */
  syncHistory() {
    const undo = this.el.querySelector<HTMLButtonElement>("#mk-undo");
    const redo = this.el.querySelector<HTMLButtonElement>("#mk-redo");
    if (undo) undo.disabled = !this.engine.canUndo;
    if (redo) redo.disabled = !this.engine.canRedo;
  }

  setHint(text: string) {
    this.hintEl.textContent = text;
  }
}
