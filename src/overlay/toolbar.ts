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
  highlighter: `<path d="M14.5 3.5 20.5 9.5 11 19H6l-2-5Z"/><path d="M4 21h7"/>`,
  arrow: `<path d="M4 12h15"/><path d="m13 6 6 6-6 6"/>`,
  line: `<path d="M5.2 18.6 18.8 5.4"/>`,
  laser: `<path d="M12 3.5v3.5M12 17v3.5M3.5 12H7M17 12h3.5"/><circle cx="12" cy="12" r="2.4"/>`,
  text: `<path d="M5 6.5h14"/><path d="M12 6.5V19"/>`,
  number: `<circle cx="6" cy="12" r="3.2"/><path d="M12 8.2h8v7.6h-8z"/>`,
  rect: `<rect x="3.5" y="5.5" width="17" height="13" rx="1.5"/>`,
  ellipse: `<ellipse cx="12" cy="12" rx="8.5" ry="6.5"/>`,
  board: `<rect x="3" y="4.5" width="18" height="15" rx="2"/><path d="M3 15.5 8.5 11l4 3.5 3-2.5L21 16.5"/>`,
  copy: `<rect x="9" y="9" width="12" height="12" rx="2"/><path d="M15 6.5A2.5 2.5 0 0 0 12.5 4H5.5A2.5 2.5 0 0 0 3 6.5v7A2.5 2.5 0 0 0 5.5 16"/>`,
  save: `<path d="M12 3.5v11"/><path d="m7.5 10.5 4.5 4.5 4.5-4.5"/><path d="M4.5 19.5h15"/>`,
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

/** 样式字段 */
type FieldKey = "color" | "width" | "fill" | "fontSize" | "fontColor";

interface FieldDef {
  key: FieldKey;
  label: string;
}

/**
 * 每个工具可调节的样式。
 * 例如选中「矩形」时提供：边框颜色 / 粗细 / 填充颜色。
 */
const TOOL_FIELDS: Record<string, FieldDef[]> = {
  pen: [
    { key: "color", label: "颜色" },
    { key: "width", label: "线宽" },
  ],
  highlighter: [
    { key: "color", label: "颜色" },
    { key: "width", label: "线宽" },
  ],
  laser: [
    { key: "color", label: "颜色" },
    { key: "width", label: "线宽" },
  ],
  line: [
    { key: "color", label: "颜色" },
    { key: "width", label: "线宽" },
  ],
  arrow: [
    { key: "color", label: "颜色" },
    { key: "width", label: "线宽" },
    { key: "fill", label: "填充" },
  ],
  rect: [
    { key: "color", label: "颜色" },
    { key: "width", label: "线宽" },
    { key: "fill", label: "填充" },
  ],
  ellipse: [
    { key: "color", label: "颜色" },
    { key: "width", label: "线宽" },
    { key: "fill", label: "填充" },
  ],
  text: [
    { key: "fontColor", label: "文字颜色" },
    { key: "fontSize", label: "字号" },
  ],
  number: [
    { key: "color", label: "颜色" },
    { key: "fontSize", label: "字号" },
  ],
};

export class Toolbar {
  readonly el: HTMLElement;
  readonly hintEl: HTMLElement;
  private engine: Engine;
  private style: Style = { ...DEFAULT_STYLE };
  private fieldsRow: HTMLElement;

  constructor(engine: Engine) {
    this.engine = engine;
    this.el = document.createElement("div");
    this.el.className = "mk-toolbar";
    this.el.innerHTML = this.markup();

    this.fieldsRow = this.el.querySelector(".mk-fields") as HTMLElement;

    this.hintEl = document.createElement("div");
    this.hintEl.className = "mk-hint";

    this.bind();
    this.renderFields();
    this.syncStyle();
  }

  /**
   * 工具栏结构：
   *  第一行 标记/选取/穿透 | 各种画笔 | 撤销/重做 | 清空/退出
   *  第二行 随所选工具动态变化的样式项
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
        ["pen", "画笔", "pen", "1"],
        ["highlighter", "荧光笔", "highlighter", "2"],
        ["arrow", "箭头", "arrow", "3"],
        ["rect", "矩形", "rect", "4"],
        ["ellipse", "椭圆", "ellipse", "5"],
        ["line", "直线", "line", "6"],
        ["laser", "激光笔", "laser", "7"],
        ["text", "文字", "text", "T"],
        ["number", "序号", "number", "N"],
      ] as const
    )
      .map(
        ([id, label, icon, key]) =>
          `<button class="mk-btn mk-icon-btn" data-tool="${id}" title="${label} (${key})">${ICON(
            icon,
          )}<span>${label}</span></button>`,
      )
      .join("");

    return `
      <div class="mk-row mk-row-main">
        <div class="mk-group">${modeBtns}</div>
        <div class="mk-sep"></div>
        <div class="mk-group">${toolBtns}</div>
        <div class="mk-sep"></div>
        <div class="mk-group">
          <button class="mk-btn mk-icon-btn" id="mk-undo" title="撤销 (⌘Z)">${ICON(
            "undo",
          )}<span>撤销</span></button>
          <button class="mk-btn mk-icon-btn" id="mk-redo" title="重做 (⌘⇧Z)">${ICON(
            "redo",
          )}<span>重做</span></button>
        </div>
        <div class="mk-sep"></div>
        <div class="mk-group">
          <button class="mk-btn mk-icon-btn" id="mk-board" title="白板 (W)">${ICON(
            "board",
          )}<span>白板</span></button>
          <button class="mk-btn mk-icon-btn" id="mk-copy" title="复制效果图 (⌘C)">${ICON(
            "copy",
          )}<span>复制</span></button>
          <button class="mk-btn mk-icon-btn" id="mk-save" title="保存图片 (⌘S)">${ICON(
            "save",
          )}<span>保存</span></button>
        </div>
        <div class="mk-sep"></div>
        <div class="mk-group">
          <button class="mk-btn mk-icon-btn" id="mk-clear" title="清空所有标注 (⌘⇧C)">${ICON(
            "clear",
          )}<span>清空</span></button>
          <button class="mk-btn mk-icon-btn mk-danger" id="mk-exit" title="退出标注 (Esc)">${ICON(
            "exit",
          )}<span>退出</span></button>
        </div>
      </div>

      <div class="mk-row mk-row-style">
        <div class="mk-fields"></div>
      </div>`;
  }

  // ------------------------------------------------------------ 动态样式行

  /** 根据当前工具重建样式行 */
  private renderFields() {
    const defs = TOOL_FIELDS[this.engine.tool] ?? TOOL_FIELDS.pen;
    this.fieldsRow.innerHTML = defs.map((d) => this.fieldMarkup(d)).join("");
    this.bindFields();
  }

  private fieldMarkup(def: FieldDef): string {
    switch (def.key) {
      case "color":
      case "fontColor": {
        const swatches = PALETTE.map(
          (c) =>
            `<button class="mk-swatch" data-swatch="${c}" data-bind="${def.key}" style="background:${c}" title="${c}"></button>`,
        ).join("");
        const cur = def.key === "color" ? this.style.color : this.style.fontColor;
        return `<div class="mk-field">
          <span class="mk-field-label">${def.label}</span>
          <div class="mk-field-ctl">
            <div class="mk-swatches mk-swatches-row">${swatches}</div>
            <input class="mk-color" data-bind="${def.key}" type="color" value="${cur}" title="自定义颜色" />
          </div>
        </div>`;
      }
      case "width":
      case "fontSize": {
        const isWidth = def.key === "width";
        const cur = isWidth ? this.style.width : this.style.fontSize;
        const max = isWidth ? 30 : 72;
        return `<div class="mk-field">
          <span class="mk-field-label">${def.label}</span>
          <div class="mk-field-ctl">
            <input class="mk-range" data-bind="${def.key}" type="range" min="1" max="${max}" step="1" value="${cur}" />
            <span class="mk-value">${Math.round(cur)}</span>
          </div>
        </div>`;
      }
      case "fill": {
        const cur = this.style.fill ?? this.style.color;
        return `<div class="mk-field">
          <div class="mk-field-ctl">
            <label class="mk-check"><input type="checkbox" data-bind="fill" ${
              this.style.fill ? "checked" : ""
            }/><span>填充</span></label>
            <input class="mk-color" data-bind="fillColor" type="color" value="${cur}" title="填充颜色" />
          </div>
        </div>`;
      }
    }
  }

  private bindFields() {
    this.fieldsRow
      .querySelectorAll<HTMLButtonElement>("[data-swatch]")
      .forEach((btn) => {
        btn.addEventListener("click", () => {
          const key = btn.dataset.bind as "color" | "fontColor";
          this.applyStyle({ [key]: btn.dataset.swatch } as Partial<Style>);
        });
      });

    this.fieldsRow
      .querySelectorAll<HTMLInputElement>("input[type=color]")
      .forEach((input) => {
        input.addEventListener("input", () => {
          const bind = input.dataset.bind;
          if (bind === "fillColor") {
            this.applyStyle({ fill: input.value });
          } else if (bind === "color" || bind === "fontColor") {
            this.applyStyle({ [bind]: input.value } as Partial<Style>);
          }
        });
      });

    this.fieldsRow
      .querySelectorAll<HTMLInputElement>("input[type=range]")
      .forEach((input) => {
        input.addEventListener("input", () => {
          const key = input.dataset.bind as "width" | "fontSize";
          this.applyStyle({ [key]: Number(input.value) } as Partial<Style>);
        });
      });

    const fillToggle = this.fieldsRow.querySelector<HTMLInputElement>(
      'input[type=checkbox][data-bind="fill"]',
    );
    fillToggle?.addEventListener("change", () => {
      this.applyStyle({
        fill: fillToggle.checked ? this.style.fill ?? this.style.color : null,
      });
    });
  }

  // ------------------------------------------------------------ 事件绑定

  private bind() {
    this.el.querySelectorAll<HTMLButtonElement>("[data-mode]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const mode = btn.dataset.mode as Mode;
        // 本地立即生效，同时同步给后端（后端负责鼠标穿透等系统级行为）
        // 后端同步由引擎的 onModeChange 钩子统一处理，这里不再重复调用
        // 注意不要清空选中状态：刚画完的标注应该保持选中，
        // 切到选取模式时直接就能看到选中框与手柄
        this.engine.setMode(mode);
      });
    });

    this.el.querySelectorAll<HTMLButtonElement>("[data-tool]").forEach((btn) => {
      btn.addEventListener("click", () => {
        // 在穿透 / 选取模式下点选画笔类工具时，自动切回标记模式
        if (this.engine.mode === "pass" || this.engine.mode === "select") {
          this.engine.setMode("draw");
          this.syncMode("draw");
        }
        this.engine.setTool(btn.dataset.tool as Tool);
        this.syncTool();
        // 样式行随工具变化
        this.renderFields();
        this.syncStyle();
      });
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
    this.el.querySelector("#mk-board")!.addEventListener("click", () => {
      this.engine.command("board");
    });
    this.el.querySelector("#mk-copy")!.addEventListener("click", () => {
      this.engine.command("copy");
    });
    this.el.querySelector("#mk-save")!.addEventListener("click", () => {
      this.engine.command("save");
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

  // ------------------------------------------------------------ 状态同步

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

  /** 同步选中状态：把选中标注的样式回填到样式行 */
  syncSelection(el: MarkEl | null, _count = 1) {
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
    this.fieldsRow
      .querySelectorAll<HTMLInputElement>("input[type=range]")
      .forEach((input) => {
        const key = input.dataset.bind as "width" | "fontSize";
        const cur = key === "width" ? this.style.width : this.style.fontSize;
        if (document.activeElement !== input) input.value = String(cur);
        const label = input.parentElement?.querySelector(".mk-value");
        if (label) label.textContent = String(Math.round(cur));
      });

    this.fieldsRow
      .querySelectorAll<HTMLInputElement>("input[type=color]")
      .forEach((input) => {
        const bind = input.dataset.bind;
        const cur =
          bind === "fillColor"
            ? (this.style.fill ?? this.style.color)
            : bind === "fontColor"
              ? this.style.fontColor
              : this.style.color;
        if (document.activeElement !== input) input.value = cur;
      });

    const fillToggle = this.fieldsRow.querySelector<HTMLInputElement>(
      'input[type=checkbox][data-bind="fill"]',
    );
    if (fillToggle) fillToggle.checked = !!this.style.fill;

    this.fieldsRow
      .querySelectorAll<HTMLButtonElement>("[data-swatch]")
      .forEach((b) => {
        const key = b.dataset.bind as "color" | "fontColor";
        const current = key === "color" ? this.style.color : this.style.fontColor;
        b.classList.toggle("active", b.dataset.swatch === current);
      });
  }

  syncTool() {
    this.el
      .querySelectorAll<HTMLButtonElement>("[data-tool]")
      .forEach((b) =>
        b.classList.toggle("active", b.dataset.tool === this.engine.tool),
      );
  }

  /** 同步白板按钮的选中状态 */
  syncBoard(on: boolean) {
    const btn = this.el.querySelector<HTMLButtonElement>("#mk-board");
    btn?.classList.toggle("active", on);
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
