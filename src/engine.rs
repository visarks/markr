//! 标注引擎：元素集合、几何运算、命中测试、包围盒与缩放。

use egui::{pos2, Context, FontId, Pos2, Rect, Vec2};

use crate::model::{Hit, MarkEl, Part, Style, Tool};

/// 文字排版默认宽度
pub const DEFAULT_WRAP_W: f32 = 320.0;
/// 激光笔存活时间（毫秒）
pub const LASER_LIFETIME: f32 = 1000.0;

/// 激光笔笔迹
#[derive(Clone, Debug)]
pub struct Laser {
    pub pts: Vec<Pos2>,
    pub born: f64,
}

/// 拖拽手柄
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Handle {
    Nw,
    N,
    Ne,
    E,
    Se,
    S,
    Sw,
    W,
}

pub const HANDLES: [Handle; 8] = [
    Handle::Nw,
    Handle::N,
    Handle::Ne,
    Handle::E,
    Handle::Se,
    Handle::S,
    Handle::Sw,
    Handle::W,
];

impl Handle {
    pub fn cursor(self) -> egui::CursorIcon {
        use egui::CursorIcon;
        match self {
            Handle::Nw | Handle::Se => CursorIcon::ResizeNwSe,
            Handle::Ne | Handle::Sw => CursorIcon::ResizeNeSw,
            Handle::N | Handle::S => CursorIcon::ResizeVertical,
            Handle::E | Handle::W => CursorIcon::ResizeHorizontal,
        }
    }

    /// 手柄是否影响水平方向
    pub fn horizontal(self) -> Option<bool> {
        match self {
            Handle::Nw | Handle::Sw | Handle::W => Some(true),
            Handle::Ne | Handle::Se | Handle::E => Some(false),
            Handle::N | Handle::S => None,
        }
    }
}

/// 缩放时的几何快照，保证每帧都相对原始状态计算
#[derive(Clone, Debug)]
pub struct Geom {
    pub x1: f32,
    pub y1: f32,
    pub x2: f32,
    pub y2: f32,
    pub pts: Option<Vec<Pos2>>,
    pub text: Option<String>,
    pub font_size: f32,
}

/// 标注引擎
pub struct Engine {
    pub els: Vec<MarkEl>,
    pub style: Style,
    pub selected: Option<u64>,
    pub seq: u32,
    pub lasers: Vec<Laser>,
    next_id: u64,
    undo: Vec<Vec<MarkEl>>,
}

impl Default for Engine {
    fn default() -> Self {
        Self::new()
    }
}

impl Engine {
    pub fn new() -> Self {
        Self {
            els: Vec::new(),
            style: Style::default(),
            selected: None,
            seq: 0,
            lasers: Vec::new(),
            next_id: 1,
            undo: Vec::new(),
        }
    }

    // ------------------------------------------------------------ 基础操作

    pub fn next_id(&mut self) -> u64 {
        let id = self.next_id;
        self.next_id += 1;
        id
    }

    pub fn get(&self, id: u64) -> Option<&MarkEl> {
        self.els.iter().find(|e| e.id == id)
    }

    pub fn get_mut(&mut self, id: u64) -> Option<&mut MarkEl> {
        self.els.iter_mut().find(|e| e.id == id)
    }

    pub fn push_undo(&mut self) {
        self.undo.push(self.els.clone());
        if self.undo.len() > 100 {
            self.undo.remove(0);
        }
    }

    pub fn undo(&mut self) {
        if let Some(prev) = self.undo.pop() {
            self.els = prev;
            self.selected = None;
        }
    }

    pub fn clear(&mut self) {
        if self.els.is_empty() {
            return;
        }
        self.push_undo();
        self.els.clear();
        self.selected = None;
    }

    pub fn remove(&mut self, id: u64) {
        self.els.retain(|e| e.id != id);
        if self.selected == Some(id) {
            self.selected = None;
        }
    }

    /// 用当前样式创建一个新元素
    pub fn new_el(&mut self, kind: Tool, p: Pos2) -> MarkEl {
        MarkEl {
            id: self.next_id(),
            kind,
            x1: p.x,
            y1: p.y,
            x2: p.x,
            y2: p.y,
            pts: matches!(kind, Tool::Pen | Tool::Laser).then(|| vec![p]),
            text: None,
            num: None,
            stroke: self.style.color,
            width: self.style.width,
            fill: self.style.fill,
            font_size: self.style.font_size,
            font_color: self.style.font_color,
            wrap_w: DEFAULT_WRAP_W,
        }
    }

    /// 把样式应用到指定元素
    pub fn apply_style(&mut self, id: u64, style: &Style) {
        if let Some(el) = self.get_mut(id) {
            if el.kind == Tool::Text {
                el.font_color = style.font_color;
            } else {
                el.stroke = style.color;
            }
            el.width = style.width;
            el.fill = style.fill;
            el.font_size = style.font_size;
            el.font_color = style.font_color;
        }
    }

    // ------------------------------------------------------------ 几何

    pub fn translate(el: &mut MarkEl, dx: f32, dy: f32) {
        el.x1 += dx;
        el.y1 += dy;
        el.x2 += dx;
        el.y2 += dy;
        if let Some(pts) = el.pts.as_mut() {
            for p in pts.iter_mut() {
                p.x += dx;
                p.y += dy;
            }
        }
    }

    /// 元素包围盒
    pub fn bbox(ctx: &Context, el: &MarkEl) -> Rect {
        match el.kind {
            Tool::Pen | Tool::Laser => {
                let pts = el.pts.clone().unwrap_or_default();
                if pts.is_empty() {
                    return Rect::from_min_max(pos2(el.x1, el.y1), pos2(el.x2, el.y2));
                }
                let mut min = pts[0];
                let mut max = pts[0];
                for p in &pts {
                    min = min.min(*p);
                    max = max.max(*p);
                }
                Rect::from_min_max(min, max)
            }
            Tool::Text => {
                let font = FontId::proportional(el.font_size);
                let lines = wrap_text(ctx, &font, el.text.as_deref().unwrap_or(""), el.wrap_w);
                let w = lines
                    .iter()
                    .map(|l| text_width(ctx, &font, l))
                    .fold(0.0f32, f32::max)
                    .max(8.0);
                let h = lines.len().max(1) as f32 * el.font_size * 1.3;
                Rect::from_min_max(pos2(el.x1, el.y1), pos2(el.x1 + w, el.y1 + h))
            }
            Tool::Number => {
                let r = Engine::badge_radius(el);
                let font = FontId::proportional(el.font_size);
                let lines = wrap_text(ctx, &font, el.text.as_deref().unwrap_or(""), el.wrap_w);
                let lw = lines
                    .iter()
                    .map(|l| text_width(ctx, &font, l))
                    .fold(0.0f32, f32::max);
                let lh = lines.len().max(1) as f32 * el.font_size * 1.3;
                let min = pos2(el.x1 - r, el.y1 - r).min(pos2(el.x2, el.y2));
                let max = pos2(el.x1 + r, el.y1 + r).max(pos2(el.x2 + lw, el.y2 + lh));
                Rect::from_min_max(min, max)
            }
            _ => Rect::from_min_max(
                pos2(el.x1.min(el.x2), el.y1.min(el.y2)),
                pos2(el.x1.max(el.x2), el.y1.max(el.y2)),
            ),
        }
    }

    /// 序号圆点半径
    pub fn badge_radius(el: &MarkEl) -> f32 {
        (el.font_size * 0.62).max(12.0)
    }

    /// 命中测试：返回最上层被点中的元素
    pub fn hit_test(&self, ctx: &Context, p: Pos2) -> Option<Hit> {
        for el in self.els.iter().rev() {
            if let Some(part) = hit_part(ctx, el, p) {
                return Some(Hit { id: el.id, part: Some(part) });
            }
        }
        None
    }

    /// 拖拽手柄命中测试
    pub fn hit_handle(&self, ctx: &Context, p: Pos2) -> Option<(u64, Handle)> {
        let el = self.get(self.selected?)?;
        let box_ = Self::bbox(ctx, el);
        for h in HANDLES {
            let hp = handle_point(box_, h);
            if (hp - p).length() <= 9.0 {
                return Some((el.id, h));
            }
        }
        None
    }

    /// 拖拽手柄后新的包围盒
    pub fn resized_box(b: Rect, h: Handle, p: Pos2) -> Rect {
        let mut x = b.min.x;
        let mut y = b.min.y;
        let mut w = b.width();
        let mut hh = b.height();
        match h {
            Handle::W => {
                let nx = p.x.min(b.max.x - 4.0);
                x = nx;
                w = b.max.x - nx;
            }
            Handle::E => {
                w = (p.x - b.min.x).max(4.0);
            }
            Handle::N => {
                let ny = p.y.min(b.max.y - 4.0);
                y = ny;
                hh = b.max.y - ny;
            }
            Handle::S => {
                hh = (p.y - b.min.y).max(4.0);
            }
            Handle::Nw => {
                let nx = p.x.min(b.max.x - 4.0);
                let ny = p.y.min(b.max.y - 4.0);
                x = nx;
                y = ny;
                w = b.max.x - nx;
                hh = b.max.y - ny;
            }
            Handle::Ne => {
                let ny = p.y.min(b.max.y - 4.0);
                y = ny;
                hh = b.max.y - ny;
                w = (p.x - b.min.x).max(4.0);
            }
            Handle::Sw => {
                let nx = p.x.min(b.max.x - 4.0);
                x = nx;
                w = b.max.x - nx;
                hh = (p.y - b.min.y).max(4.0);
            }
            Handle::Se => {
                w = (p.x - b.min.x).max(4.0);
                hh = (p.y - b.min.y).max(4.0);
            }
        }
        Rect::from_min_size(pos2(x, y), Vec2::new(w, hh))
    }

    /// 依据原始快照把元素缩放到新包围盒
    pub fn apply_box(el: &mut MarkEl, orig: &Geom, old: Rect, new: Rect, h: Handle) {
        let sx = if old.width() <= 0.5 {
            1.0
        } else {
            new.width() / old.width()
        };
        let sy = if old.height() <= 0.5 {
            1.0
        } else {
            new.height() / old.height()
        };

        if el.kind == Tool::Text {
            // 文字以左上角为锚点：只移动被拖动的那一侧
            el.x1 = if h.horizontal() == Some(true) {
                new.min.x
            } else {
                old.min.x
            };
            el.y1 = if matches!(h, Handle::N | Handle::Nw | Handle::Ne) {
                new.min.y
            } else {
                old.min.y
            };
            el.font_size = (orig.font_size * sy).max(8.0);
            el.wrap_w = new.width().max(40.0);
            el.text = orig.text.clone();
            return;
        }

        let map = |px: f32, py: f32| -> Pos2 {
            pos2(
                new.min.x + (px - old.min.x) * sx,
                new.min.y + (py - old.min.y) * sy,
            )
        };
        let p1 = map(orig.x1, orig.y1);
        let p2 = map(orig.x2, orig.y2);
        el.x1 = p1.x;
        el.y1 = p1.y;
        el.x2 = p2.x;
        el.y2 = p2.y;
        if let Some(pts) = &orig.pts {
            el.pts = Some(pts.iter().map(|p| map(p.x, p.y)).collect());
        }
        if el.kind == Tool::Number {
            el.font_size = (orig.font_size * sx.min(sy)).max(8.0);
            el.text = orig.text.clone();
        }
    }

    /// 元素几何快照
    pub fn snapshot(el: &MarkEl) -> Geom {
        Geom {
            x1: el.x1,
            y1: el.y1,
            x2: el.x2,
            y2: el.y2,
            pts: el.pts.clone(),
            text: el.text.clone(),
            font_size: el.font_size,
        }
    }
}

// ---------------------------------------------------------------- 辅助函数

/// 手柄在包围盒上的位置
pub fn handle_point(b: Rect, h: Handle) -> Pos2 {
    match h {
        Handle::Nw => b.left_top(),
        Handle::N => pos2(b.center().x, b.top()),
        Handle::Ne => b.right_top(),
        Handle::E => pos2(b.right(), b.center().y),
        Handle::Se => b.right_bottom(),
        Handle::S => pos2(b.center().x, b.bottom()),
        Handle::Sw => b.left_bottom(),
        Handle::W => pos2(b.left(), b.center().y),
    }
}

/// 文本宽度
pub fn text_width(ctx: &Context, font: &FontId, text: &str) -> f32 {
    ctx.fonts_mut(|f| text.chars().map(|c| f.glyph_width(font, c)).sum())
}

/// 按宽度换行（中文逐字断行，西文按空格断行）
pub fn wrap_text(ctx: &Context, font: &FontId, text: &str, max_width: f32) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for para in text.split('\n') {
        if para.is_empty() {
            out.push(String::new());
            continue;
        }
        let tokens = tokenize(para);
        let mut line = String::new();
        let mut line_w = 0.0f32;
        for tk in tokens {
            let w = text_width(ctx, font, &tk);
            if !line.is_empty() && line_w + w > max_width {
                out.push(line.trim_end().to_string());
                line = tk.trim_start().to_string();
                line_w = text_width(ctx, font, &line);
            } else {
                line.push_str(&tk);
                line_w += w;
            }
        }
        out.push(line);
    }
    if out.is_empty() {
        out.push(String::new());
    }
    out
}

/// 把字符串切成可断行的 token
fn tokenize(s: &str) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    let mut buf = String::new();
    for ch in s.chars() {
        let is_cjk = ('\u{4e00}'..='\u{9fff}').contains(&ch)
            || ('\u{3000}'..='\u{303f}').contains(&ch)
            || ('\u{ff00}'..='\u{ffef}').contains(&ch);
        if is_cjk {
            if !buf.is_empty() {
                out.push(std::mem::take(&mut buf));
            }
            out.push(ch.to_string());
        } else if ch.is_whitespace() {
            if !buf.is_empty() {
                out.push(std::mem::take(&mut buf));
            }
            out.push(ch.to_string());
        } else {
            buf.push(ch);
        }
    }
    if !buf.is_empty() {
        out.push(buf);
    }
    out
}

/// 点到线段的距离
fn dist_to_segment(p: Pos2, a: Pos2, b: Pos2) -> f32 {
    let ab = b - a;
    let len2 = ab.length_sq();
    if len2 < 1e-6 {
        return (p - a).length();
    }
    let t = (((p - a).dot(ab)) / len2).clamp(0.0, 1.0);
    (p - (a + ab * t)).length()
}

/// 判断点是否命中某个元素，返回命中的部分
pub fn hit_part(ctx: &Context, el: &MarkEl, p: Pos2) -> Option<Part> {
    let tol = (el.width.max(4.0) / 2.0 + 4.0).max(8.0);
    match el.kind {
        Tool::Pen | Tool::Laser => {
            let pts = el.pts.as_ref()?;
            for w in pts.windows(2) {
                if dist_to_segment(p, w[0], w[1]) <= tol {
                    return Some(Part::Badge);
                }
            }
            None
        }
        Tool::Line | Tool::Arrow => {
            if dist_to_segment(p, pos2(el.x1, el.y1), pos2(el.x2, el.y2)) <= tol {
                Some(Part::Badge)
            } else {
                None
            }
        }
        Tool::Rect => {
            let r = Rect::from_min_max(
                pos2(el.x1.min(el.x2), el.y1.min(el.y2)),
                pos2(el.x1.max(el.x2), el.y1.max(el.y2)),
            )
            .expand(2.0);
            if r.contains(p) { Some(Part::Badge) } else { None }
        }
        Tool::Ellipse => {
            let c = pos2((el.x1 + el.x2) / 2.0, (el.y1 + el.y2) / 2.0);
            let r = Vec2::new(
                (el.x2 - el.x1).abs() / 2.0 + 2.0,
                (el.y2 - el.y1).abs() / 2.0 + 2.0,
            );
            if r.x <= 0.0 || r.y <= 0.0 {
                return None;
            }
            let d = (p - c) / r;
            if d.length() <= 1.0 { Some(Part::Badge) } else { None }
        }
        Tool::Text => {
            let b = Engine::bbox(ctx, el).expand(2.0);
            if b.contains(p) { Some(Part::Badge) } else { None }
        }
        Tool::Number => {
            let r = Engine::badge_radius(el);
            if (p - pos2(el.x1, el.y1)).length() <= r + 6.0 {
                return Some(Part::Badge);
            }
            let font = FontId::proportional(el.font_size);
            let lines = wrap_text(ctx, &font, el.text.as_deref().unwrap_or(""), el.wrap_w);
            let lw = lines
                .iter()
                .map(|l| text_width(ctx, &font, l))
                .fold(0.0f32, f32::max);
            let lh = lines.len().max(1) as f32 * el.font_size * 1.3;
            let b = Rect::from_min_max(pos2(el.x2, el.y2), pos2(el.x2 + lw, el.y2 + lh)).expand(2.0);
            if b.contains(p) {
                return Some(Part::Label);
            }
            None
        }
    }
}
