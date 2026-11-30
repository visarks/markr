//! 渲染：把标注元素画到 egui 的 Painter 上。

use egui::{pos2, Align2, Color32, Context, FontId, Painter, Pos2, Rect, Shape, Stroke, Vec2};

use crate::engine::{handle_point, wrap_text, Engine, LASER_LIFETIME, HANDLES};
use crate::model::{MarkEl, Mode, Tool};

/// 选中框颜色
fn select_white() -> Color32 {
    Color32::from_rgba_unmultiplied(255, 255, 255, 230)
}
fn select_blue() -> Color32 {
    Color32::from_rgb(10, 132, 255)
}

/// 绘制全部标注
pub fn paint_all(
    ctx: &Context,
    painter: &Painter,
    engine: &Engine,
    mode: Mode,
    time: f64,
) {
    // 激光笔：1 秒内逐渐淡出
    for laser in &engine.lasers {
        let age = (time - laser.born) as f32;
        if age >= LASER_LIFETIME {
            continue;
        }
        let a = (1.0 - age / LASER_LIFETIME).clamp(0.0, 1.0);
        let color = Color32::from_rgba_unmultiplied(255, 45, 85, (a * 255.0) as u8);
        if laser.pts.len() >= 2 {
            painter.add(Shape::line(laser.pts.clone(), Stroke::new(6.0, color)));
        }
    }

    for el in &engine.els {
        paint_el(ctx, painter, el);
    }

    if mode == Mode::Select {
        if let Some(el) = engine.selected.and_then(|id| engine.get(id)) {
            paint_selection(ctx, painter, el);
        }
    }
}

/// 绘制单个元素
fn paint_el(ctx: &Context, painter: &Painter, el: &MarkEl) {
    match el.kind {
        Tool::Pen => {
            if let Some(pts) = &el.pts {
                if pts.len() >= 2 {
                    painter.add(Shape::line(pts.clone(), Stroke::new(el.width, el.stroke)));
                }
            }
        }
        Tool::Laser => {
            // 激光笔笔迹由 lasers 单独绘制
        }
        Tool::Line => {
            painter.add(Shape::line_segment(
                [pos2(el.x1, el.y1), pos2(el.x2, el.y2)],
                Stroke::new(el.width, el.stroke),
            ));
        }
        Tool::Arrow => {
            painter.add(Shape::line_segment(
                [pos2(el.x1, el.y1), pos2(el.x2, el.y2)],
                Stroke::new(el.width, el.stroke),
            ));
            painter.add(arrow_head(el));
        }
        Tool::Rect => {
            let r = Rect::from_min_max(
                pos2(el.x1.min(el.x2), el.y1.min(el.y2)),
                pos2(el.x1.max(el.x2), el.y1.max(el.y2)),
            );
            if let Some(fill) = el.fill {
                painter.add(Shape::rect_filled(r, 2.0, fill.gamma_multiply(0.35)));
            }
            painter.add(Shape::rect_stroke(
                r,
                2.0,
                Stroke::new(el.width, el.stroke),
                egui::StrokeKind::Middle,
            ));
        }
        Tool::Ellipse => {
            let c = pos2((el.x1 + el.x2) / 2.0, (el.y1 + el.y2) / 2.0);
            let r = Vec2::new((el.x2 - el.x1).abs() / 2.0, (el.y2 - el.y1).abs() / 2.0);
            if let Some(fill) = el.fill {
                painter.add(Shape::ellipse_filled(c, r, fill.gamma_multiply(0.35)));
            }
            painter.add(Shape::ellipse_stroke(c, r, Stroke::new(el.width, el.stroke)));
        }
        Tool::Text => {
            let font = FontId::proportional(el.font_size);
            let lines = wrap_text(ctx, &font, el.text.as_deref().unwrap_or(""), el.wrap_w);
            let mut y = el.y1;
            for line in lines {
                draw_outlined_text(painter, pos2(el.x1, y), &line, &font, el.font_color);
                y += el.font_size * 1.3;
            }
        }
        Tool::Number => {
            let r = Engine::badge_radius(el);
            let c = pos2(el.x1, el.y1);
            // 连接线：序号圆点 → 文本框
            let font = FontId::proportional(el.font_size);
            let lines = wrap_text(ctx, &font, el.text.as_deref().unwrap_or(""), el.wrap_w);
            let lh = lines.len().max(1) as f32 * el.font_size * 1.3;
            let target = pos2(el.x2, el.y2 + lh / 2.0);
            let ang = (target - c).angle();
            let start = c + Vec2::new(ang.cos(), ang.sin()) * (r + 2.0);
            draw_dashed_line(painter, start, target, el.stroke, (el.width * 0.6).max(1.5), 6.0, 4.0);

            // 圆点
            painter.add(Shape::circle_filled(c, r, el.stroke));
            painter.add(Shape::circle_stroke(c, r, Stroke::new(2.0, Color32::WHITE)));
            let badge_font = FontId::proportional(r * 1.05);
            painter.text(
                c,
                Align2::CENTER_CENTER,
                &el.num.unwrap_or(1).to_string(),
                badge_font,
                Color32::WHITE,
            );

            // 说明文字
            let mut y = el.y2;
            for line in lines {
                draw_outlined_text(painter, pos2(el.x2, y), &line, &font, el.font_color);
                y += el.font_size * 1.3;
            }
        }
    }
}

/// 带白色描边的文字
fn draw_outlined_text(
    painter: &Painter,
    pos: Pos2,
    text: &str,
    font: &FontId,
    color: Color32,
) {
    for (dx, dy) in [(-1.0, 0.0), (1.0, 0.0), (0.0, -1.0), (0.0, 1.0)] {
        painter.text(
            pos + Vec2::new(dx, dy),
            Align2::LEFT_TOP,
            text,
            font.clone(),
            Color32::WHITE,
        );
    }
    painter.text(pos, Align2::LEFT_TOP, text, font.clone(), color);
}

/// 箭头头部
fn arrow_head(el: &MarkEl) -> Shape {
    let a = pos2(el.x1, el.y1);
    let b = pos2(el.x2, el.y2);
    let ang = (b - a).angle();
    let size = (el.width * 3.2).max(10.0);
    let spread: f32 = 0.42;
    let p1 = b;
    let p2 = b - Vec2::new(ang.cos() - spread.sin(), ang.sin() + spread.cos()) * size;
    let p3 = b - Vec2::new(ang.cos() + spread.sin(), ang.sin() - spread.cos()) * size;
    Shape::convex_polygon(vec![p1, p2, p3], el.stroke, Stroke::NONE)
}

/// 虚线
fn draw_dashed_line(
    painter: &Painter,
    a: Pos2,
    b: Pos2,
    color: Color32,
    width: f32,
    dash: f32,
    gap: f32,
) {
    let total = (b - a).length();
    if total <= 0.1 {
        return;
    }
    let dir = (b - a) / total;
    let mut t = 0.0;
    while t < total {
        let t2 = (t + dash).min(total);
        painter.add(Shape::line_segment(
            [a + dir * t, a + dir * t2],
            Stroke::new(width, color),
        ));
        t += dash + gap;
    }
}

/// 绘制选中态：虚线边框 + 缩放手柄
fn paint_selection(ctx: &Context, painter: &Painter, el: &MarkEl) {
    let b = Engine::bbox(ctx, el);
    // 白色实线外框
    painter.add(Shape::rect_stroke(
        b,
        0.0,
        Stroke::new(1.0, select_white()),
        egui::StrokeKind::Middle,
    ));
    // 蓝色虚线内框
    draw_dashed_rect(painter, b, select_blue(), 1.6, 6.0, 4.0);

    for h in HANDLES {
        let p = handle_point(b, h);
        let r = Rect::from_center_size(p, Vec2::splat(10.0));
        painter.add(Shape::rect_filled(r, 2.0, Color32::WHITE));
        painter.add(Shape::rect_stroke(
            r,
            2.0,
            Stroke::new(1.6, select_blue()),
            egui::StrokeKind::Middle,
        ));
    }
}

/// 虚线矩形
fn draw_dashed_rect(
    painter: &Painter,
    r: Rect,
    color: Color32,
    width: f32,
    dash: f32,
    gap: f32,
) {
    let a = r.left_top();
    let b = r.right_top();
    let c = r.right_bottom();
    let d = r.left_bottom();
    draw_dashed_line(painter, a, b, color, width, dash, gap);
    draw_dashed_line(painter, b, c, color, width, dash, gap);
    draw_dashed_line(painter, c, d, color, width, dash, gap);
    draw_dashed_line(painter, d, a, color, width, dash, gap);
}
