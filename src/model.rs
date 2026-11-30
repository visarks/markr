//! 数据模型：工具、模式、样式与标注元素。

use egui::{Color32, Pos2};

/// 标注工具
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Tool {
    Pen,
    Arrow,
    Line,
    Laser,
    Text,
    Number,
    Ellipse,
    Rect,
}

impl Tool {
    pub const ALL: [Tool; 8] = [
        Tool::Pen,
        Tool::Arrow,
        Tool::Line,
        Tool::Laser,
        Tool::Text,
        Tool::Number,
        Tool::Ellipse,
        Tool::Rect,
    ];

    pub fn label(self) -> &'static str {
        match self {
            Tool::Pen => "画笔",
            Tool::Arrow => "箭头",
            Tool::Line => "直线",
            Tool::Laser => "激光笔",
            Tool::Text => "文字",
            Tool::Number => "序号",
            Tool::Ellipse => "椭圆",
            Tool::Rect => "矩形",
        }
    }

    pub fn hint(self) -> &'static str {
        match self {
            Tool::Pen => "自由绘制",
            Tool::Arrow => "拖拽绘制箭头",
            Tool::Line => "拖拽绘制直线",
            Tool::Laser => "1 秒内渐隐消失",
            Tool::Text => "点击后输入文字",
            Tool::Number => "点击添加自动编号标注",
            Tool::Ellipse => "按住 Shift 绘制正圆",
            Tool::Rect => "按住 Shift 绘制正方形",
        }
    }
}

/// 标注模式
#[derive(Clone, Copy, PartialEq, Eq, Debug, Default)]
pub enum Mode {
    /// 标记模式：正常绘制
    #[default]
    Draw,
    /// 穿透模式：鼠标事件穿透到下层应用
    Pass,
    /// 选取模式：选中 / 移动 / 缩放 / 删除
    Select,
}

impl Mode {
    pub fn label(self) -> &'static str {
        match self {
            Mode::Draw => "标记",
            Mode::Pass => "穿透",
            Mode::Select => "选取",
        }
    }
}

/// 当前样式
#[derive(Clone, Copy, Debug)]
pub struct Style {
    /// 描边颜色
    pub color: Color32,
    /// 描边粗细
    pub width: f32,
    /// 填充色，`None` 表示不填充
    pub fill: Option<Color32>,
    /// 字号
    pub font_size: f32,
    /// 文字颜色
    pub font_color: Color32,
}

impl Default for Style {
    fn default() -> Self {
        Self {
            color: Color32::from_rgb(255, 59, 48),
            width: 4.0,
            fill: None,
            font_size: 22.0,
            font_color: Color32::from_rgb(255, 59, 48),
        }
    }
}

/// 一个标注元素
#[derive(Clone, Debug)]
pub struct MarkEl {
    pub id: u64,
    pub kind: Tool,
    /// 起点（序号模式下为圆点中心）
    pub x1: f32,
    pub y1: f32,
    /// 终点（序号模式下为文本框左上角）
    pub x2: f32,
    pub y2: f32,
    /// 画笔 / 激光笔轨迹
    pub pts: Option<Vec<Pos2>>,
    /// 文字内容
    pub text: Option<String>,
    /// 序号
    pub num: Option<u32>,
    pub stroke: Color32,
    pub width: f32,
    pub fill: Option<Color32>,
    pub font_size: f32,
    pub font_color: Color32,
    /// 文字排版宽度（缩放后可能变化）
    pub wrap_w: f32,
}

/// 序号的组成部分
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Part {
    Badge,
    Label,
}

/// 命中的元素信息
#[derive(Clone, Copy, Debug)]
pub struct Hit {
    pub id: u64,
    pub part: Option<Part>,
}
