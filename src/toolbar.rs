//! 浮动工具栏：模式切换、工具选择、样式调节。

use egui::{Align2, Color32, Context, Margin, Rect, Sense, Stroke, Ui, Vec2};

use crate::app::App;
use crate::model::{Mode, Tool};

pub const PALETTE: [Color32; 8] = [
    Color32::from_rgb(255, 59, 48),
    Color32::from_rgb(255, 149, 0),
    Color32::from_rgb(255, 204, 0),
    Color32::from_rgb(52, 199, 89),
    Color32::from_rgb(10, 132, 255),
    Color32::from_rgb(94, 92, 230),
    Color32::WHITE,
    Color32::from_rgb(17, 17, 17),
];

fn bar_bg() -> Color32 {
    Color32::from_rgba_unmultiplied(24, 26, 32, 238)
}
fn bar_border() -> Color32 {
    Color32::from_rgba_unmultiplied(255, 255, 255, 30)
}
fn accent() -> Color32 {
    Color32::from_rgb(10, 132, 255)
}
fn danger() -> Color32 {
    Color32::from_rgb(255, 69, 58)
}

/// 绘制工具栏
pub fn show(ui: &mut Ui, app: &mut App) {
    egui::Frame::new()
        .fill(bar_bg())
        .stroke(Stroke::new(1.0, bar_border()))
        .corner_radius(12.0)
        .inner_margin(Margin::symmetric(10, 8))
        .show(ui, |ui| {
            ui.horizontal_wrapped(|ui| {
                for m in [Mode::Draw, Mode::Pass, Mode::Select] {
                    let selected = app.mode == m;
                    let text = egui::RichText::new(m.label()).strong().size(13.0);
                    let resp = ui.selectable_label(selected, text);
                    if resp.clicked() {
                        app.set_mode(m);
                    }
                    if resp.hovered() {
                        ui.ctx().set_cursor_icon(egui::CursorIcon::PointingHand);
                    }
                }

                ui.separator();

                for t in Tool::ALL {
                    let selected = app.tool == t;
                    let text = egui::RichText::new(t.label()).size(13.0);
                    let resp = ui.selectable_label(selected, text).on_hover_text(t.hint());
                    if resp.clicked() {
                        app.tool = t;
                    }
                }
            });

            ui.horizontal_wrapped(|ui| {
                // 粗细
                ui.label(egui::RichText::new("粗细").size(12.0));
                let mut width = app.engine.style.width;
                if ui
                    .add_sized(
                        [90.0, 18.0],
                        egui::Slider::new(&mut width, 1.0..=30.0).text(""),
                    )
                    .changed()
                {
                    app.set_style_width(width);
                }
                ui.label(egui::RichText::new(format!("{}", width as i32)).size(12.0));

                ui.separator();

                // 颜色
                for c in PALETTE {
                    let (rect, resp) = ui.allocate_exact_size(Vec2::splat(18.0), Sense::click());
                    ui.painter().rect_filled(rect, 9.0, c);
                    let active = app.engine.style.color == c;
                    ui.painter().rect_stroke(
                        rect,
                        9.0,
                        Stroke::new(
                            if active { 2.0 } else { 1.0 },
                            if active { accent() } else { bar_border() },
                        ),
                        egui::StrokeKind::Middle,
                    );
                    if resp.clicked() {
                        app.set_style_color(c);
                    }
                    if resp.hovered() {
                        ui.ctx().set_cursor_icon(egui::CursorIcon::PointingHand);
                    }
                }
                let mut color = app.engine.style.color;
                if ui.color_edit_button_srgba(&mut color).changed() {
                    app.set_style_color(color);
                }

                ui.separator();

                // 填充
                let mut fill_on = app.engine.style.fill.is_some();
                if ui.checkbox(&mut fill_on, "填充").changed() {
                    app.set_style_fill(if fill_on {
                        Some(app.engine.style.fill.unwrap_or(app.engine.style.color))
                    } else {
                        None
                    });
                }
                if let Some(mut fc) = app.engine.style.fill {
                    if ui.color_edit_button_srgba(&mut fc).changed() {
                        app.set_style_fill(Some(fc));
                    }
                }

                ui.separator();

                // 字号
                ui.label(egui::RichText::new("字号").size(12.0));
                let mut fs = app.engine.style.font_size;
                if ui
                    .add_sized(
                        [90.0, 18.0],
                        egui::Slider::new(&mut fs, 10.0..=72.0).text(""),
                    )
                    .changed()
                {
                    app.set_style_font_size(fs);
                }
                ui.label(egui::RichText::new(format!("{}", fs as i32)).size(12.0));
                let mut fcolor = app.engine.style.font_color;
                if ui.color_edit_button_srgba(&mut fcolor).changed() {
                    app.set_style_font_color(fcolor);
                }

                ui.separator();

                if ui.button(egui::RichText::new("撤销").size(13.0)).clicked() {
                    app.undo();
                }
                if ui.button(egui::RichText::new("清空").size(13.0)).clicked() {
                    app.engine.clear();
                }
                if ui
                    .button(egui::RichText::new("退出").size(13.0).color(danger()))
                    .clicked()
                {
                    let ctx = ui.ctx().clone();
                    app.close(&ctx);
                }
            });
        });
}

/// 底部提示条
pub fn show_hint(ctx: &Context, rect: Rect, text: &str) {
    egui::Area::new(egui::Id::unique("mk-hint"))
        .anchor(Align2::CENTER_BOTTOM, Vec2::new(0.0, -18.0))
        .interactable(false)
        .show(ctx, |ui| {
            egui::Frame::new()
                .fill(Color32::from_rgba_unmultiplied(24, 26, 32, 210))
                .stroke(Stroke::new(1.0, bar_border()))
                .corner_radius(999.0)
                .inner_margin(Margin::symmetric(16, 6))
                .show(ui, |ui| {
                    ui.label(egui::RichText::new(text).size(12.0).color(Color32::WHITE));
                });
        });
    let _ = rect;
}
