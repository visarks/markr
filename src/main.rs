//! markr —— 纯 Rust 屏幕标注工具
//!
//! 技术栈：egui / eframe（渲染与交互）+ global-hotkey（全局快捷键）
//!         + objc2（macOS 窗口穿透等系统能力），不依赖 Tauri / WebView / JavaScript。

mod app;
mod engine;
mod hotkeys;
mod model;
mod paint;
mod platform;
mod toolbar;

use eframe::egui::{Color32, FontId, ViewportBuilder};

fn main() {
    let options = eframe::NativeOptions {
        viewport: ViewportBuilder::default()
            .with_title(platform::WINDOW_TITLE)
            .with_decorations(false)
            .with_transparent(true)
            .with_always_on_top()
            .with_inner_size([1600.0, 900.0]),
        ..Default::default()
    };

    eframe::run_native(
        "markr",
        options,
        Box::new(|cc| {
            // 覆盖层窗口透明，背景必须完全透明
            cc.egui_ctx.set_visuals(eframe::egui::Visuals::dark());
            // 窗口隐藏时也持续跑帧，保证全局快捷键始终可用
            cc.egui_ctx
                .send_viewport_cmd(egui::ViewportCommand::RequestPaintWhileHidden);
            let _ = FontId::proportional(13.0);
            let _ = Color32::WHITE;
            Ok(Box::new(app::App::new(cc)))
        }),
    )
    .expect("启动 markr 失败");
}
