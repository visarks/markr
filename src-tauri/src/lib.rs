//! markr —— 屏幕标注工具后端
//!
//! 职责：
//! * 创建并管理覆盖全屏的透明标注窗口（overlay）
//! * 注册全局快捷键（打开标注 / 切换模式 / 退出）
//! * 切换「穿透模式」时让鼠标事件穿透到下层应用
//! * 在主窗口与标注窗口之间同步默认样式设置

use std::collections::HashMap;
use std::str::FromStr;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::Duration;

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
    /// 工具栏在覆盖层窗口内的矩形 (x, y, w, h)，由前端上报
    toolbar_rect: Mutex<Option<[f64; 4]>>,
    /// 覆盖层窗口在全局屏幕上的原点
    window_origin: Mutex<[f64; 2]>,
    /// 所有标注的包围盒（视口坐标），由前端上报，
    /// 穿透模式下鼠标悬停在标注上时同样恢复可点击
    mark_rects: Mutex<Vec<[f64; 4]>>,
    /// 当前是否开启了鼠标穿透
    click_through: AtomicBool,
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

/// 统一设置鼠标穿透（必须在主线程执行）
fn apply_click_through(app: &AppHandle, ignore: bool) {
    let state = app.state::<AppState>();
    if state.click_through.swap(ignore, Ordering::Relaxed) == ignore {
        return;
    }
    let handle = app.clone();
    let inner = handle.clone();
    let _ = handle.run_on_main_thread(move || {
        if let Some(w) = inner.get_webview_window(OVERLAY_LABEL) {
            let _ = w.set_ignore_cursor_events(ignore);
        }
    });
}

fn set_mode(app: &AppHandle, mode: Mode) {
    *app.state::<AppState>().mode.lock().unwrap() = mode;

    // 穿透模式：默认整窗穿透，后台线程会在鼠标移到工具栏时恢复可点
    apply_click_through(app, mode == Mode::Pass);

    if let Some(w) = overlay(app) {
        if mode != Mode::Pass {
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
    *app.state::<AppState>().window_origin.lock().unwrap() = [x, y];
    // 注意：不要清空 toolbar_rect。
    // 工具栏矩形是相对覆盖层视口的坐标，前端只在矩形变化时才上报；
    // 一旦这里清空，而窗口尺寸又和上次相同，前端就不会再上报，
    // 穿透模式下工具栏将永远无法点击。
    app.state::<AppState>().mark_rects.lock().unwrap().clear();
    apply_click_through(app, false);
    let _ = w.show();
    let _ = w.set_focus();

    set_mode(app, Mode::Draw);
    let _ = w.emit("overlay:open", ());

    if let Some(m) = app.get_webview_window(MAIN_LABEL) {
        let _ = m.hide();
    }
    activate_app();
}

/// 把应用激活到前台（macOS），避免主面板被其它窗口挡住
#[cfg(target_os = "macos")]
fn activate_app() {
    use objc2::MainThreadMarker;
    use objc2_app_kit::NSApplication;
    if let Some(mtm) = MainThreadMarker::new() {
        let ns_app = NSApplication::sharedApplication(mtm);
        // macOS 14+ 推荐使用 activate
        ns_app.activate();
    }
}

#[cfg(not(target_os = "macos"))]
fn activate_app() {}

/// 显示主控制面板并置于前台
fn show_main_panel(app: &AppHandle) {
    if let Some(m) = app.get_webview_window(MAIN_LABEL) {
        let _ = m.show();
        let _ = m.unminimize();
        let _ = m.set_focus();
    }
    activate_app();
}

fn hide_overlay(app: &AppHandle) {
    if let Some(w) = overlay(app) {
        apply_click_through(app, false);
        let _ = w.hide();
        let _ = w.emit("overlay:close", ());
    }
    set_mode(app, Mode::Draw);
    show_main_panel(app);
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

/// 菜单栏（托盘）图标
fn setup_tray(app: &AppHandle) {
    use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
    use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};

    let open = MenuItem::with_id(app, "open", "开始标注", true, None::<&str>)
        .expect("创建菜单项失败");
    let panel = MenuItem::with_id(app, "panel", "显示控制面板", true, None::<&str>)
        .expect("创建菜单项失败");
    let quit = PredefinedMenuItem::quit(app, Some("退出 markr")).unwrap();
    let sep = PredefinedMenuItem::separator(app).unwrap();
    let menu = Menu::with_items(app, &[&open, &panel, &sep, &quit])
        .expect("创建菜单失败");

    let builder = TrayIconBuilder::with_id("markr-tray")
        .menu(&menu)
        .icon(tray_icon())
        .icon_as_template(true)
        .tooltip("markr · 屏幕标注工具")
        .on_menu_event(|app, event| match event.id().as_ref() {
            "open" => {
                show_overlay(app);
            }
            "panel" => {
                show_main_panel(app);
            }
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            // macOS 左键点击托盘图标 → 直接唤起标注层
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                let app = tray.app_handle();
                show_overlay(app);
            }
        });

    let _ = builder.build(app);
}

/// 菜单栏图标：圆角选框（模板图，macOS 自动适配深浅色）
fn tray_icon() -> tauri::image::Image<'static> {
    const S: usize = 32;
    let mut px = vec![0u8; S * S * 4];
    for y in 0..S {
        for x in 0..S {
            let edge = x < 3 || x >= S - 3 || y < 3 || y >= S - 3;
            // 四个角切角，像一个选框
            let corner = (x < 6 && y < 6)
                || (x >= S - 6 && y < 6)
                || (x < 6 && y >= S - 6)
                || (x >= S - 6 && y >= S - 6);
            if edge && !corner {
                let i = (y * S + x) * 4;
                px[i] = 0;
                px[i + 1] = 0;
                px[i + 2] = 0;
                px[i + 3] = 255;
            }
        }
    }
    tauri::image::Image::new_owned(px, S as u32, S as u32)
}

/// 把主控制面板叫到前台（供前端在窗口加载完成后调用）
#[tauri::command]
fn show_panel(app: AppHandle) {
    show_main_panel(&app);
}

/// 前端上报工具栏在窗口内的矩形，供穿透模式判断鼠标是否悬停在工具栏上
#[tauri::command]
fn set_toolbar_rect(app: AppHandle, rect: Vec<f64>) {
    if rect.len() != 4 {
        return;
    }
    let state = app.state::<AppState>();
    let mut guard = state.toolbar_rect.lock().unwrap();
    *guard = Some([rect[0], rect[1], rect[2], rect[3]]);
}

/// 前端上报所有标注的包围盒（视口坐标，每 4 个一组），
/// 穿透模式下鼠标停在标注上时同样可以点击选中
#[tauri::command]
fn set_mark_rects(app: AppHandle, rects: Vec<f64>) {
    let state = app.state::<AppState>();
    let mut guard = state.mark_rects.lock().unwrap();
    guard.clear();
    for chunk in rects.chunks_exact(4) {
        guard.push([chunk[0], chunk[1], chunk[2], chunk[3]]);
    }
}

// ---------------------------------------------------------------- 启动

pub fn run() {
    let toggle = Shortcut::from_str(HOTKEY_TOGGLE).expect("解析全局快捷键失败");
    let pass = Shortcut::from_str(HOTKEY_PASS).expect("解析全局快捷键失败");
    let select = Shortcut::from_str(HOTKEY_SELECT).expect("解析全局快捷键失败");
    let draw = Shortcut::from_str(HOTKEY_DRAW).expect("解析全局快捷键失败");
    // Esc 只在穿透模式下动态注册（此时覆盖层没有键盘焦点），
    // 但必须由同一个 handler 处理，否则按 Esc 没有任何反应。
    let escape = Shortcut::from_str("Escape").expect("解析全局快捷键失败");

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
                    } else if shortcut == &escape {
                        // 穿透模式下退出标注
                        hide_overlay(app);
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
                toolbar_rect: Mutex::new(None),
                window_origin: Mutex::new([0.0, 0.0]),
                mark_rects: Mutex::new(Vec::new()),
                click_through: AtomicBool::new(false),
            });

            // 穿透模式下的动态穿透：
            // 鼠标移到工具栏区域时临时恢复可点击，方便切回其它模式
            let poll_handle = app.handle().clone();
            std::thread::spawn(move || {
                loop {
                    let mode = *poll_handle.state::<AppState>().mode.lock().unwrap();
                    if mode != Mode::Pass {
                        std::thread::sleep(Duration::from_millis(200));
                        continue;
                    }
                    let rect = *poll_handle.state::<AppState>().toolbar_rect.lock().unwrap();
                    let marks = poll_handle.state::<AppState>().mark_rects.lock().unwrap().clone();
                    let origin = *poll_handle.state::<AppState>().window_origin.lock().unwrap();
                    if let Mouse::Position { x: cx, y: cy } = Mouse::get_mouse_position() {
                        let (cx, cy) = (cx as f64, cy as f64);
                        let hit = |r: &[f64; 4]| {
                            let gx = origin[0] + r[0];
                            let gy = origin[1] + r[1];
                            cx >= gx && cx <= gx + r[2] && cy >= gy && cy <= gy + r[3]
                        };
                        // 悬停在工具栏或自己的标注上时不穿透，其余区域继续穿透
                        let inside = rect.map(|r| hit(&r)).unwrap_or(false)
                            || marks.iter().any(|r| hit(r));
                        apply_click_through(&poll_handle, !inside);
                    }
                    std::thread::sleep(Duration::from_millis(40));
                }
            });

            // 启动时把主控制面板置于前台，避免启动后找不到窗口
            show_main_panel(app.handle());

            // 菜单栏常驻图标：随时可以唤起标注层 / 找回控制面板
            setup_tray(app.handle());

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
            set_toolbar_rect,
            set_mark_rects,
            show_panel,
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
            // 点击 Dock 图标时，把主控制面板叫到前台
            let _ = has_visible_windows;
            show_main_panel(app);
        }
    });
}
