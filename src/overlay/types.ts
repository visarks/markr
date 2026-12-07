/** 标注模式：绘制 / 穿透 / 选取 */
export type Mode = "draw" | "pass" | "select";

/** 标注工具 */
export type Tool =
  | "pen"
  | "highlighter"
  | "arrow"
  | "line"
  | "laser"
  | "text"
  | "number"
  | "ellipse"
  | "rect";

export interface Pt {
  x: number;
  y: number;
  t: number;
}

/** 一个标注元素 */
export interface MarkEl {
  id: string;
  type: Tool;
  /** 起点（序号模式下为圆点中心） */
  x1: number;
  y1: number;
  /** 终点（序号模式下为文本框左上角） */
  x2: number;
  y2: number;
  /** 画笔 / 激光笔的轨迹点 */
  pts?: Pt[];
  /** 文字内容 */
  text?: string;
  /** 文字换行后的行（渲染用） */
  lines?: string[];
  /** 文字排版宽度（缩放后可变化） */
  wrapW?: number;
  /** 文字对齐：left = 左对齐（序号说明），center = 以锚点水平居中 */
  align?: "left" | "center";
  /** 文字在 SVG 中实际渲染出来的尺寸（比 canvas 度量更准确） */
  measuredW?: number;
  measuredH?: number;
  /** 文字实际渲染位置相对锚点的偏移（锚点与渲染基线并不重合） */
  measuredDX?: number;
  measuredDY?: number;
  /** 序号 */
  num?: number;
  /** 描边颜色 */
  stroke: string;
  /** 描边粗细 */
  width: number;
  /** 填充色，null 表示不填充 */
  fill: string | null;
  /** 字号 */
  fontSize: number;
  /** 文字颜色 */
  fontColor: string;
}

/** 当前样式 */
export interface Style {
  color: string;
  width: number;
  fill: string | null;
  fontSize: number;
  fontColor: string;
}

export const DEFAULT_STYLE: Style = {
  color: "#ff3b30",
  width: 4,
  fill: null,
  fontSize: 22,
  fontColor: "#ff3b30",
};
