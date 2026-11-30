//! markr —— 屏幕标注工具后端
//!
//! 职责：
//! * 创建并管理覆盖全屏的透明标注窗口（overlay）
//! * 注册全局快捷键（打开标注 / 切换模式 / 退出）
//! * 切换「穿透模式」时让鼠标事件穿透到下层应用
//! * 在主窗口与标注窗口之间同步默认样式设置

use std::collections::HashMap;
use std::str::FromStr;
use std::sync::Mutex;

use tauri::{
    AppHandle, Emitter, LogicalPosition, LogicalSize, Manager, RunEvent, State, WebviewUrl,
    WebviewWindowBuilder,
};
use mouse_position::mouse_position::Mouse;
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut, ShortcutState};

/// 显示 / 隐藏标注层
const HOTKEY_TOGGLE: &str = "CmdOrCtrl+Shift+M";
/// 穿透模式（鼠标事件穿透到下层应用）
const HOTKEY_PASS: &str = "CmdOrCtrl+Shift+P";
/// 选取模式
const HOTKEY_SELECT: &str = "CmdOrCtrl+Shift+S";
/// 标记模式
const HOTKEY_DRAW: &str = "CmdOrCtrl+Shift+D";

const OVERLAY_LABEL: &str = "overlay";
const MAIN_LABEL: &str = "main";

#[derive(Clone, Copy, PartialEq, Eq, Debug, Default)]
pub enum Mode {
    #[default]
    Draw,
    Pass,
    Select,
}

impl Mode {
    fn as_str(self) -> &'static str {
        match self {
            Mode::Draw => "draw",
            Mode::Pass => "pass",
            Mode::Select => "select",
        }
    }

    fn from_str(s: &str) -> Mode {
        match s {
            "pass" => Mode::Pass,
            "select" => Mode::Select,
            _ => Mode::Draw,
        }
    }
}

#[derive(Default)]
pub struct AppState {
    settings: Mutex<HashMap<String, String>>,
    mode: Mutex<Mode>,
}

fn default_settings() -> HashMap<String, String> {
    let mut m = HashMap::new();
    m.insert("color".into(), "#ff3b30".into());
    m.insert("width".into(), "4".into());
    m.insert("fill".into(), String::new());
    m.insert("fontSize".into(), "22".into());
    m.insert("fontColor".into(), "#ff3b30".into());
    m
}

// ---------------------------------------------------------------- 窗口控制

fn overlay(app: &AppHandle) -> Option<tauri::WebviewWindow> {
    app.get_webview_window(OVERLAY_LABEL)
}

/// 鼠标当前所在显示器的逻辑矩形（逻辑像素，左上角为原点）
fn target_rect(app: &AppHandle) -> (f64, f64, f64, f64) {
    let monitors = app.available_monitors().unwrap_or_default();

    if let Mouse::Position { x: cx, y: cy } = Mouse::get_mouse_position() {
        for m in &monitors {
            let sf = m.scale_factor();
            let p = m.position();
            let s = m.size();
            let (x, y) = (p.x as f64 / sf, p.y as f64 / sf);
            let (w, h) = (s.width as f64 / sf, s.height as f64 / sf);
            let (cx, cy) = (cx as f64, cy as f64);
            if cx >= x && cx < x + w && cy >= y && cy < y + h {
                return (x, y, w, h);
            }
        }
    }

    let fallback = app
        .primary_monitor()
        .ok()
        .flatten()
        .or_else(|| monitors.first().cloned());
    if let Some(m) = fallback {
        let sf = m.scale_factor();
        let p = m.position();
        let s = m.size();
        return (
            p.x as f64 / sf,
            p.y as f64 / sf,
            s.width as f64 / sf,
            s.height as f64 / sf,
        );
    }
    (0.0, 0.0, 1440.0, 900.0)
}

fn set_mode(app: &AppHandle, mode: Mode) {
    *app.state::<AppState>().mode.lock().unwrap() = mode;

    if let Some(w) = overlay(app) {
        let pass = mode == Mode::Pass;
        let _ = w.set_ignore_cursor_events(pass);
        if !pass {
            let _ = w.set_focus();
        }
    }

    // 穿透模式下窗口没有键盘焦点，需要一个全局 Esc 才能退出；
    // 其余模式由网页层处理 Esc，避免与文字输入冲突。
    let esc = Shortcut::from_str("Escape");
    if let Ok(esc) = esc {
        if mode == Mode::Pass {
            let _ = app.global_shortcut().register(esc);
        } else {
            let _ = app.global_shortcut().unregister(esc);
        }
    }

    let _ = app.emit("mode:changed", mode.as_str());
}

fn show_overlay(app: &AppHandle) {
    let Some(w) = overlay(app) else { return };

    let (x, y, width, height) = target_rect(app);
    let _ = w.set_position(LogicalPosition::new(x, y));
    let _ = w.set_size(LogicalSize::new(width, height));
    let _ = w.set_ignore_cursor_events(false);
    let _ = w.show();
    let _ = w.set_focus();

    set_mode(app, Mode::Draw);
    let _ = w.emit("overlay:open", ());

    if let Some(m) = app.get_webview_window(MAIN_LABEL) {
        let _ = m.hide();
    }
}

fn hide_overlay(app: &AppHandle) {
    if let Some(w) = overlay(app) {
        let _ = w.set_ignore_cursor_events(false);
        let _ = w.hide();
        let _ = w.emit("overlay:close", ());
    }
    set_mode(app, Mode::Draw);
    if let Some(m) = app.get_webview_window(MAIN_LABEL) {
        let _ = m.show();
        let _ = m.set_focus();
    }
}

// ---------------------------------------------------------------- 命令

#[tauri::command]
fn get_settings(state: State<AppState>) -> HashMap<String, String> {
    state.settings.lock().unwrap().clone()
}

#[tauri::command]
fn set_settings(app: AppHandle, state: State<AppState>, settings: HashMap<String, String>) {
    {
        let mut s = state.settings.lock().unwrap();
        for (k, v) in settings {
            s.insert(k, v);
        }
    }
    let _ = app.emit("settings:changed", ());
}

#[tauri::command]
fn open_overlay(app: AppHandle) {
    show_overlay(&app);
}

#[tauri::command]
fn close_overlay(app: AppHandle) {
    hide_overlay(&app);
}

#[tauri::command]
fn set_mode_cmd(app: AppHandle, mode: String) {
    set_mode(&app, Mode::from_str(&mode));
}

#[tauri::command]
fn get_mode(state: State<AppState>) -> String {
    state.mode.lock().unwrap().as_str().to_string()
}

#[tauri::command]
fn quit_app(app: AppHandle) {
    app.exit(0);
}

// ---------------------------------------------------------------- 启动

pub fn run() {
    let toggle = Shortcut::from_str(HOTKEY_TOGGLE).expect("解析全局快捷键失败");
    let pass = Shortcut::from_str(HOTKEY_PASS).expect("解析全局快捷键失败");
    let select = Shortcut::from_str(HOTKEY_SELECT).expect("解析全局快捷键失败");
    let draw = Shortcut::from_str(HOTKEY_DRAW).expect("解析全局快捷键失败");

    let app = tauri::Builder::default()
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(move |app, shortcut, event| {
                    if event.state() != ShortcutState::Pressed {
                        return;
                    }
                    if shortcut == &toggle {
                        let visible = app
                            .get_webview_window(OVERLAY_LABEL)
                            .and_then(|w| w.is_visible().ok())
                            .unwrap_or(false);
                        if visible {
                            hide_overlay(app);
                        } else {
                            show_overlay(app);
                        }
                    } else if shortcut == &pass {
                        let current = *app.state::<AppState>().mode.lock().unwrap();
                        set_mode(
                            app,
                            if current == Mode::Pass {
                                Mode::Draw
                            } else {
                                Mode::Pass
                            },
                        );
                    } else if shortcut == &select {
                        set_mode(app, Mode::Select);
                    } else if shortcut == &draw {
                        set_mode(app, Mode::Draw);
                    }
                })
                .build(),
        )
        .plugin(tauri_plugin_opener::init())
        .setup(|app| {
            let handle = app.handle().clone();
            app.manage(AppState {
                settings: Mutex::new(default_settings()),
                mode: Mutex::new(Mode::Draw),
            });

            // 覆盖全屏的透明标注层
            WebviewWindowBuilder::new(
                &handle,
                OVERLAY_LABEL,
                WebviewUrl::App("overlay.html".into()),
            )
            .title("markr 标注层")
            .inner_size(1280.0, 800.0)
            .decorations(false)
            .transparent(true)
            .always_on_top(true)
            .skip_taskbar(true)
            .shadow(false)
            .resizable(false)
            .focused(true)
            .visible(false)
            .build()?;

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            get_settings,
            set_settings,
            open_overlay,
            close_overlay,
            set_mode_cmd,
            get_mode,
            quit_app,
        ])
        .build(tauri::generate_context!())
        .expect("构建 Tauri 应用失败");

    for s in [&toggle, &pass, &select, &draw] {
        if let Err(e) = app.global_shortcut().register(*s) {
            eprintln!("注册全局快捷键失败: {e}");
        }
    }

    app.run(move |app, event| {
        if let RunEvent::Reopen {
            has_visible_windows,
            ..
        } = event
        {
            if !has_visible_windows {
                if let Some(m) = app.get_webview_window(MAIN_LABEL) {
                    let _ = m.show();
                }
            }
        }
    });
}
