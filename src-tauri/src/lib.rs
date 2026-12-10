//! markr —— 屏幕标注工具后端
//!
//! 程序启动后 **不显示任何窗口**，只在系统托盘（菜单栏）常驻：
//! * 左键点击托盘图标 → 开始标注 / 再次点击结束标注
//! * 右键点击托盘图标 → 菜单（设置… / 退出）
//!
//! 其余职责：
//! * 创建并管理覆盖全屏的透明标注窗口（overlay）
//! * 注册全局快捷键（打开标注 / 切换模式 / 退出），支持用户在设置里修改
//! * 切换「穿透模式」时让鼠标事件穿透到下层应用
//! * 持久化设置（样式 / 主题 / 快捷键）

use std::collections::HashMap;
use std::path::PathBuf;
use std::str::FromStr;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::Duration;

use mouse_position::mouse_position::Mouse;
use tauri::{
    menu::{Menu, MenuItem, PredefinedMenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Emitter, LogicalPosition, LogicalSize, Manager, RunEvent, State, Theme, WebviewUrl,
    WebviewWindowBuilder,
};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut, ShortcutState};

/// 标注层是否被排除在系统截屏之外。
///
/// * macOS：`NSWindow.sharingType = .none` 的窗口不会出现在 screencapture 结果里
/// * Windows：`SetWindowDisplayAffinity(WDA_EXCLUDEFROMCAPTURE)`（同理）
/// * 其它系统没有对应能力，导出时仍然临时隐藏标注层
#[cfg(target_os = "macos")]
const OVERLAY_EXCLUDED_FROM_CAPTURE: bool = true;
#[cfg(not(target_os = "macos"))]
const OVERLAY_EXCLUDED_FROM_CAPTURE: bool = false;

const OVERLAY_LABEL: &str = "overlay";
const UPDATE_LABEL: &str = "update";
const TOAST_LABEL: &str = "toast";
const SETTINGS_LABEL: &str = "settings";
const TRAY_ID: &str = "markr-tray";

/// 可在设置页修改的全局快捷键：(名称, 默认值)
/// 模式切换（穿透 / 选取 / 标记）属于应用内快捷键，由标注层自行处理。
const DEFAULT_HOTKEYS: [(&str, &str); 1] = [("toggle", "CmdOrCtrl+Shift+M")];

/// 快捷键名称对应的中文名，用于冲突提示
const HOTKEY_LABELS: [(&str, &str); 1] = [("toggle", "开始 / 结束标注")];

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

/// 托盘菜单里与标注模式相关的条目。
/// 空闲时显示「全屏标记 / 区域标记」，进入任意标注模式后换成「结束标记」。
struct TrayItems {
    menu: Menu<tauri::Wry>,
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
    /// 当前生效的全局快捷键
    shortcuts: Mutex<HashMap<String, Shortcut>>,
    /// 打开标注层之前设置窗口是否可见（关闭标注层后恢复）
    settings_visible: AtomicBool,
    /// 当前是否处于「区域标记」状态（只在这块区域内标注）
    region_active: AtomicBool,
    /// 托盘菜单条目，用于按标注状态切换菜单内容
    tray: Mutex<Option<TrayItems>>,
    /// 已下载、等待用户确认安装的更新包
    pending_update: Mutex<Option<PendingUpdate>>,
    /// 更新窗口要展示的版本信息
    update_info: Mutex<Option<UpdateInfo>>,
    /// 轻提示窗口要显示的内容
    toast_msg: Mutex<Option<String>>,
    /// 设置窗口应该切换到的页面
    nav_view: Mutex<Option<String>>,
}

/// 已下载、等待用户确认安装的更新包
struct PendingUpdate {
    update: tauri_plugin_updater::Update,
    bytes: Vec<u8>,
}

/// 默认保存目录：用户桌面（不存在则用主目录）
fn default_save_dir() -> String {
    let home = std::env::var("HOME").unwrap_or_else(|_| ".".to_string());
    let desktop = format!("{home}/Desktop");
    if std::path::Path::new(&desktop).is_dir() {
        desktop
    } else {
        home
    }
}

fn default_settings() -> HashMap<String, String> {
    let mut m = HashMap::new();
    // 默认样式
    m.insert("color".into(), "#ff3b30".into());
    m.insert("width".into(), "4".into());
    m.insert("fill".into(), String::new());
    m.insert("fontSize".into(), "22".into());
    m.insert("fontColor".into(), "#ff3b30".into());
    m.insert("boardColor".into(), "#ffffff".into());
    // 常规
    m.insert("theme".into(), "system".into());
    m.insert("saveDir".into(), default_save_dir());
    // 快捷键
    for (name, acc) in DEFAULT_HOTKEYS {
        m.insert(format!("hotkey.{name}"), acc.into());
    }
    m
}

// ---------------------------------------------------------------- 设置持久化

fn settings_path(app: &AppHandle) -> Option<PathBuf> {
    let dir = app.path().app_config_dir().ok()?;
    std::fs::create_dir_all(&dir).ok()?;
    Some(dir.join("settings.json"))
}

/// 从磁盘读取设置，缺省值用默认值补齐
fn load_settings(app: &AppHandle) -> HashMap<String, String> {
    let mut m = default_settings();
    let mut saved: HashMap<String, String> = HashMap::new();
    if let Some(path) = settings_path(app) {
        if let Ok(text) = std::fs::read_to_string(&path) {
            if let Ok(s) = serde_json::from_str::<HashMap<String, String>>(&text) {
                saved = s;
            }
        }
    }
    for (k, v) in &saved {
        m.insert(k.clone(), v.clone());
    }

    // 旧版本「开始/结束标注」的默认快捷键是 ⌘⇧D，现在这个组合分配给了
    // 「开始/结束区域标注」。用户没有自定义过（保存文件里没有 region 项）
    // 时，把旧默认值迁移到 ⌘⇧M，避免两个功能抢同一个快捷键。
    let region_default = DEFAULT_HOTKEYS
        .iter()
        .find(|(n, _)| *n == "region")
        .map(|(_, v)| v.to_string())
        .unwrap_or_default();
    if saved.get("hotkey.region").is_none()
        && m.get("hotkey.toggle").map(|s| s.as_str()) == Some(region_default.as_str())
    {
        m.insert("hotkey.toggle".into(), "CmdOrCtrl+Shift+M".into());
    }

    m
}

fn save_settings(app: &AppHandle, settings: &HashMap<String, String>) {
    if let Some(path) = settings_path(app) {
        if let Ok(text) = serde_json::to_string_pretty(settings) {
            let _ = std::fs::write(path, text);
        }
    }
}

// ---------------------------------------------------------------- 窗口控制

fn overlay(app: &AppHandle) -> Option<tauri::WebviewWindow> {
    app.get_webview_window(OVERLAY_LABEL)
}

fn overlay_visible(app: &AppHandle) -> bool {
    app.get_webview_window(OVERLAY_LABEL)
        .and_then(|w| w.is_visible().ok())
        .unwrap_or(false)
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
    // 只有目标显示器真的变了才调整窗口：
    // 无谓的 resize 会让网页重新排版，工具栏就会跳一下
    let cur_pos = w.outer_position().ok();
    let cur_size = w.inner_size().ok();
    let moved = cur_pos
        .map(|p| (p.x as f64 - x).abs() > 1.0 || (p.y as f64 - y).abs() > 1.0)
        .unwrap_or(true);
    let resized = cur_size
        .map(|s| (s.width as f64 - width).abs() > 1.0 || (s.height as f64 - height).abs() > 1.0)
        .unwrap_or(true);
    if moved {
        let _ = w.set_position(LogicalPosition::new(x, y));
    }
    if resized {
        let _ = w.set_size(LogicalSize::new(width, height));
    }
    *app.state::<AppState>().window_origin.lock().unwrap() = [x, y];
    // 注意：不要清空 toolbar_rect。
    // 工具栏矩形是相对覆盖层视口的坐标，前端只在矩形变化时才上报；
    // 一旦这里清空，而窗口尺寸又和上次相同，前端就不会再上报，
    // 穿透模式下工具栏将永远无法点击。
    app.state::<AppState>().mark_rects.lock().unwrap().clear();
    // 每次打开标注层都是新的一次会话，区域标记状态复位
    app.state::<AppState>()
        .region_active
        .store(false, Ordering::Relaxed);
    apply_click_through(app, false);
    let _ = w.show();
    let _ = w.set_focus();

    set_mode(app, Mode::Draw);
    let _ = w.emit("overlay:open", ());

    // 设置窗口让位给标注层，关闭标注层后再恢复
    if let Some(s) = app.get_webview_window(SETTINGS_LABEL) {
        let visible = s.is_visible().unwrap_or(false);
        app.state::<AppState>()
            .settings_visible
            .store(visible, Ordering::Relaxed);
        if visible {
            let _ = s.hide();
        }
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
    // 关闭标注层时区域标记状态也要复位
    app.state::<AppState>()
        .region_active
        .store(false, Ordering::Relaxed);

    // 之前打开着设置窗口的话，恢复它
    if app
        .state::<AppState>()
        .settings_visible
        .swap(false, Ordering::Relaxed)
    {
        show_settings(app);
    }
}

/// 开始 / 结束标注（托盘左键点击、菜单项、快捷键都走这里）
fn toggle_overlay(app: &AppHandle) {
    if overlay_visible(app) {
        hide_overlay(app);
    } else {
        show_overlay(app);
    }
}

/// 让标注层不参与系统截屏。
///
/// macOS 上 `NSWindow.sharingType = .none` 的窗口不会出现在 screencapture 的结果里，
/// 这样导出时就不用隐藏标注层：屏幕上的标注、工具栏始终可见，
/// 截图得到的却是干净的背景。
#[cfg(target_os = "macos")]
fn exclude_overlay_from_capture(w: &tauri::WebviewWindow) {
    let Ok(ptr) = w.ns_window() else { return };
    unsafe {
        use objc2::msg_send;
        use objc2::runtime::AnyObject;
        // NSWindowSharingType::None == 0
        let _: () = msg_send![ptr as *mut AnyObject, setSharingType: 0usize];
    }
}

/// 其它系统暂时没有对应能力，导出时仍然采用「临时隐藏标注层」的方案
#[cfg(not(target_os = "macos"))]
fn exclude_overlay_from_capture(_w: &tauri::WebviewWindow) {}

/// 把应用激活到前台（macOS），避免窗口被其它应用挡住
#[cfg(target_os = "macos")]
fn activate_app() {
    use objc2::MainThreadMarker;
    use objc2_app_kit::NSApplication;
    if let Some(mtm) = MainThreadMarker::new() {
        let ns_app = NSApplication::sharedApplication(mtm);
        // 隐藏 Dock 图标后应用属于辅助型（Accessory），需要显式激活才能把窗口提到最前
        #[allow(deprecated)]
        ns_app.activateIgnoringOtherApps(true);
        ns_app.activate();
    }
}

#[cfg(not(target_os = "macos"))]
fn activate_app() {}

/// 打开设置窗口并切换到指定页面
fn show_settings_view(app: &AppHandle, view: &str) {
    show_settings(app);
    // 记下目标页面：窗口刚创建还没加载完时事件会丢，
    // 页面加载后会自己来取一次
    {
        let state = app.state::<AppState>();
        let mut guard = state.nav_view.lock().unwrap();
        *guard = Some(view.to_string());
    }
    let _ = app.emit("settings:navigate", view);
}

/// 托盘菜单「检查更新」：直接检查，不打扰设置窗口。
/// 有新版本就弹一个独立的小更新窗口，已是最新则用系统弹窗提示。
fn check_for_updates(app: &AppHandle) {
    let handle = app.clone();
    tauri::async_runtime::spawn(async move {
        match check_update_inner(&handle).await {
            Ok(Some(info)) => {
                let _ = open_update_window(handle.clone(), info);
            }
            Ok(None) => {
                // 轻提示即可，不用弹系统对话框
                let _ = show_toast(
                    handle.clone(),
                    format!("已是最新版本（{}）", handle.package_info().version),
                );
            }
            Err(e) => {
                let _ = show_toast(handle.clone(), format!("检查更新失败：{e}"));
            }
        }
    });
}

/// 显示设置窗口并置于前台
fn show_settings(app: &AppHandle) {
    if let Some(w) = app.get_webview_window(SETTINGS_LABEL) {
        let _ = w.show();
        let _ = w.unminimize();
        let _ = w.set_focus();
    }
    activate_app();
}

// ---------------------------------------------------------------- 命令

#[tauri::command]
fn get_settings(state: State<AppState>) -> HashMap<String, String> {
    state.settings.lock().unwrap().clone()
}

#[tauri::command]
fn set_settings(app: AppHandle, state: State<AppState>, settings: HashMap<String, String>) {
    let theme_changed = {
        let mut s = state.settings.lock().unwrap();
        let before = s.get("theme").cloned();
        for (k, v) in settings {
            s.insert(k, v);
        }
        let after = s.get("theme").cloned();
        before != after
    };

    {
        let snapshot = state.settings.lock().unwrap().clone();
        save_settings(&app, &snapshot);
    }

    if theme_changed {
        apply_theme(&app);
    }
    let _ = app.emit("settings:changed", ());
}

/// 应用主题到设置窗口（跟随系统时传 None）
fn apply_theme(app: &AppHandle) {
    let theme = app
        .state::<AppState>()
        .settings
        .lock()
        .unwrap()
        .get("theme")
        .cloned()
        .unwrap_or_else(|| "system".to_string());
    let native = match theme.as_str() {
        "dark" => Some(Theme::Dark),
        "light" => Some(Theme::Light),
        _ => None,
    };
    if let Some(w) = app.get_webview_window(SETTINGS_LABEL) {
        let _ = w.set_theme(native);
    }
    let _ = app.emit("theme:changed", theme);
}

/// 修改全局快捷键
#[tauri::command]
fn set_hotkey(
    app: AppHandle,
    state: State<AppState>,
    name: String,
    shortcut: String,
) -> Result<(), String> {
    if !DEFAULT_HOTKEYS.iter().any(|(n, _)| *n == name) {
        return Err(format!("未知的快捷键: {name}"));
    }
    let parsed = Shortcut::from_str(&shortcut)
        .map_err(|e| format!("无法识别的快捷键组合: {shortcut} ({e})"))?;

    // 同一个组合不能同时绑定给两个功能
    {
        let shortcuts = state.shortcuts.lock().unwrap();
        for (other, s) in shortcuts.iter() {
            if other != &name && *s == parsed {
                let label = HOTKEY_LABELS
                    .iter()
                    .find(|(n, _)| n == other)
                    .map(|(_, l)| *l)
                    .unwrap_or(other);
                return Err(format!("该快捷键已被「{label}」占用"));
            }
        }
    }

    // 先取出旧快捷键，释放锁后再操作系统快捷键，避免与事件回调互相等待
    let old = state.shortcuts.lock().unwrap().get(&name).copied();
    if let Some(o) = old {
        let _ = app.global_shortcut().unregister(o);
    }

    if let Err(e) = app.global_shortcut().register(parsed) {
        // 注册失败：回滚到原来的快捷键
        if let Some(o) = old {
            let _ = app.global_shortcut().register(o);
        }
        return Err(format!("注册快捷键失败: {e}"));
    }
    state.shortcuts.lock().unwrap().insert(name.clone(), parsed);

    {
        let mut s = state.settings.lock().unwrap();
        s.insert(format!("hotkey.{name}"), shortcut.clone());
    }
    {
        let snapshot = state.settings.lock().unwrap().clone();
        save_settings(&app, &snapshot);
    }
    Ok(())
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

/// 标注层内部（Esc / 工具栏）改变区域标记状态时同步给后端，
/// 这样托盘菜单 / 快捷键才知道当前是「开始」还是「结束」区域标记
#[tauri::command]
fn set_region_active(app: AppHandle, active: bool) {
    app.state::<AppState>()
        .region_active
        .store(active, Ordering::Relaxed);
}

#[tauri::command]
fn get_mode(state: State<AppState>) -> String {
    state.mode.lock().unwrap().as_str().to_string()
}

#[tauri::command]
fn quit_app(app: AppHandle) {
    app.exit(0);
}

/// 把 base64 编码的 PNG 保存到指定目录，返回保存后的完整路径
#[tauri::command]
fn save_image(
    app: AppHandle,
    state: State<AppState>,
    dir: Option<String>,
    data: String,
) -> Result<String, String> {
    let target_dir = dir
        .filter(|d| !d.trim().is_empty())
        .or_else(|| {
            state
                .settings
                .lock()
                .unwrap()
                .get("saveDir")
                .cloned()
        })
        .unwrap_or_else(default_save_dir);

    std::fs::create_dir_all(&target_dir)
        .map_err(|e| format!("无法创建目录 {target_dir}: {e}"))?;

    let bytes = base64_decode(&data).map_err(|e| format!("图片数据解码失败: {e}"))?;

    let name = format!("markr-{}.png", timestamp());
    let path = std::path::Path::new(&target_dir).join(name);
    std::fs::write(&path, bytes).map_err(|e| format!("保存失败: {e}"))?;

    let path = path.to_string_lossy().to_string();
    let _ = app.emit("image:saved", &path);
    Ok(path)
}

/// 把 base64 编码的 PNG 复制到系统剪贴板
#[tauri::command]
fn copy_image(app: AppHandle, data: String) -> Result<(), String> {
    let bytes = base64_decode(&data).map_err(|e| format!("图片数据解码失败: {e}"))?;

    // macOS 通过 NSPasteboard 写入，且必须在主线程执行
    #[cfg(target_os = "macos")]
    {
        if objc2::MainThreadMarker::new().is_some() {
            return copy_png_to_clipboard(&bytes);
        }
        // 不在主线程时切过去执行
        let (tx, rx) = std::sync::mpsc::channel();
        app.run_on_main_thread(move || {
            let _ = tx.send(copy_png_to_clipboard(&bytes));
        })
        .map_err(|e| e.to_string())?;
        rx.recv().map_err(|e| e.to_string())?
    }

    // 其它系统尚未实现图片写入剪贴板
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (app, bytes);
        copy_png_to_clipboard(&[])
    }
}

/// base64 编码
fn base64_encode(data: &[u8]) -> String {
    use base64::Engine;
    base64::engine::general_purpose::STANDARD.encode(data)
}

/// base64 解码（去掉可能存在的 data URL 前缀）
fn base64_decode(data: &str) -> Result<Vec<u8>, String> {
    use base64::Engine;
    let raw = data.strip_prefix("data:image/png;base64,").unwrap_or(data);
    base64::engine::general_purpose::STANDARD
        .decode(raw.trim())
        .map_err(|e| e.to_string())
}

/// 时间戳：YYYYMMDD-HHMMSS
fn timestamp() -> String {
    use std::time::{SystemTime, UNIX_EPOCH};
    let secs = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    // UTC 时间戳 -> 年月日时分秒
    let days = secs / 86_400;
    let rem = secs % 86_400;
    let (h, m, sec) = (rem / 3600, (rem % 3600) / 60, rem % 60);
    // 1970-01-01 起的天数 -> 日期
    let mut year = 1970i64;
    let mut month = 1i64;
    let mut day = 1i64;
    let mut d = days as i64;
    loop {
        let leap = (year % 4 == 0 && year % 100 != 0) || year % 400 == 0;
        let len = if leap { 366 } else { 365 };
        if d < len {
            break;
        }
        d -= len;
        year += 1;
    }
    let leap = (year % 4 == 0 && year % 100 != 0) || year % 400 == 0;
    let months = [
        31,
        if leap { 29 } else { 28 },
        31,
        30,
        31,
        30,
        31,
        31,
        30,
        31,
        30,
        31,
    ];
    for (i, len) in months.iter().enumerate() {
        if d < *len as i64 {
            month = i as i64 + 1;
            day = d + 1;
            break;
        }
        d -= *len as i64;
    }
    format!("{year:04}{month:02}{day:02}-{h:02}{m:02}{sec:02}")
}

/// 截取标注层所在显示器的屏幕内容（返回 base64 PNG）。
/// 截图前会临时隐藏标注层，避免把标注层本身截进去。
#[tauri::command]
async fn capture_screen(app: AppHandle) -> Result<String, String> {
    // 标注层所在的显示器序号（screencapture 的 -D 从 1 开始）
    let origin = *app.state::<AppState>().window_origin.lock().unwrap();
    let monitors = app.available_monitors().unwrap_or_default();
    let display_index = monitors
        .iter()
        .position(|m| {
            let sf = m.scale_factor();
            let x = m.position().x as f64 / sf;
            let y = m.position().y as f64 / sf;
            let w = m.size().width as f64 / sf;
            let h = m.size().height as f64 / sf;
            origin[0] >= x - 1.0 && origin[0] < x + w && origin[1] >= y - 1.0 && origin[1] < y + h
        })
        .map(|i| i + 1)
        .unwrap_or(1);

    // 支持「标注层不参与截屏」的系统（macOS / Windows）直接截图即可，
    // 标注层不会出现在截图里，屏幕上的标注也就不会闪一下再消失。
    // 其它系统没有这个能力，只能临时隐藏标注层。
    let hidden = if OVERLAY_EXCLUDED_FROM_CAPTURE {
        false
    } else {
        let visible = app
            .get_webview_window(OVERLAY_LABEL)
            .and_then(|w| w.is_visible().ok())
            .unwrap_or(false);
        if visible {
            let h2 = app.clone();
            app.run_on_main_thread(move || {
                if let Some(w) = h2.get_webview_window(OVERLAY_LABEL) {
                    let _ = w.hide();
                }
            })
            .map_err(|e| e.to_string())?;
            // 等待窗口真正消失
            std::thread::sleep(Duration::from_millis(220));
        }
        visible
    };

    // 截图
    let path = std::env::temp_dir().join(format!("markr-shot-{}.png", std::process::id()));
    let out = std::process::Command::new("screencapture")
        .args([
            "-x",
            "-t",
            "png",
            "-D",
            &display_index.to_string(),
            path.to_string_lossy().as_ref(),
        ])
        .output();

    // 恢复标注层（只有临时隐藏过才需要）
    if hidden {
        let h2 = app.clone();
        let _ = app.run_on_main_thread(move || {
            if let Some(w) = h2.get_webview_window(OVERLAY_LABEL) {
                let _ = w.show();
                let _ = w.set_focus();
            }
        });
    }

    match out {
        Ok(o) if o.status.success() => {}
        Ok(o) => return Err(format!("截屏失败: {}", String::from_utf8_lossy(&o.stderr))),
        Err(e) => return Err(format!("截屏失败: {e}")),
    }

    let bytes = std::fs::read(&path).map_err(|e| format!("读取截图失败: {e}"))?;
    let _ = std::fs::remove_file(&path);
    Ok(base64_encode(&bytes))
}

/// macOS：把 PNG 写入系统剪贴板
#[cfg(target_os = "macos")]
fn copy_png_to_clipboard(bytes: &[u8]) -> Result<(), String> {
    use objc2_app_kit::{NSPasteboard, NSPasteboardTypePNG};
    use objc2_foundation::NSData;

    // NSPasteboard 必须在主线程使用
    if objc2::MainThreadMarker::new().is_none() {
        return Err("必须在主线程调用".to_string());
    }
    let pasteboard = NSPasteboard::generalPasteboard();
    pasteboard.clearContents();

    let data = NSData::with_bytes(bytes);
    let ok = unsafe { pasteboard.setData_forType(Some(&data), NSPasteboardTypePNG) };
    if !ok {
        return Err("写入剪贴板失败".to_string());
    }
    Ok(())
}

#[cfg(not(target_os = "macos"))]
fn copy_png_to_clipboard(_bytes: &[u8]) -> Result<(), String> {
    Err("当前平台暂不支持复制图片到剪贴板".to_string())
}

/// ------------------------------------------------------------ 自动更新

/// 可用更新的信息
#[derive(Clone, serde::Serialize, serde::Deserialize)]
struct UpdateInfo {
    /// 新版本号
    version: String,
    /// 当前版本号
    current_version: String,
    /// 更新说明
    body: Option<String>,
}

/// 检查是否有新版本
#[tauri::command]
async fn check_update(app: AppHandle) -> Result<Option<UpdateInfo>, String> {
    check_update_inner(&app).await
}

/// 检查更新（内部实现，设置页与托盘菜单共用）
async fn check_update_inner(app: &AppHandle) -> Result<Option<UpdateInfo>, String> {
    use tauri_plugin_updater::UpdaterExt;

    let updater = app.updater().map_err(|e| e.to_string())?;
    let update = updater.check().await.map_err(|e| e.to_string())?;
    Ok(update.map(|u| UpdateInfo {
        version: u.version.clone(),
        current_version: u.current_version.clone(),
        body: u.body.clone(),
    }))
}

/// 打开独立的更新窗口（不打扰设置窗口）
#[tauri::command]
fn open_update_window(app: AppHandle, info: UpdateInfo) -> Result<(), String> {
    // 记下要展示的信息，窗口页面加载完成后自己来取
    {
        let state = app.state::<AppState>();
        let mut guard = state.update_info.lock().unwrap();
        *guard = Some(info);
    }

    if let Some(w) = app.get_webview_window(UPDATE_LABEL) {
        let _ = w.show();
        let _ = w.unminimize();
        let _ = w.set_focus();
        return Ok(());
    }

    WebviewWindowBuilder::new(
        &app,
        UPDATE_LABEL,
        WebviewUrl::App("update.html".into()),
    )
    .title("Markr 更新")
    .inner_size(440.0, 340.0)
    .min_inner_size(400.0, 300.0)
    .center()
    .resizable(false)
    .always_on_top(true)
    .build()
    .map_err(|e| e.to_string())?;

    Ok(())
}

/// 显示一个轻提示（类似 message.info），几秒后自动消失
#[tauri::command]
fn show_toast(app: AppHandle, message: String) -> Result<(), String> {
    {
        let state = app.state::<AppState>();
        let mut guard = state.toast_msg.lock().unwrap();
        *guard = Some(message);
    }

    // 已经存在就直接复用并重新显示
    if let Some(w) = app.get_webview_window(TOAST_LABEL) {
        let _ = w.show();
        let _ = app.emit("toast:show", ());
        return Ok(());
    }

    // 贴在当前显示器底部中央，不抢焦点
    let (dx, dy, dw, dh) = target_rect(&app);
    let (tw, th) = (360.0_f64, 64.0_f64);
    let tx = dx + (dw - tw) / 2.0;
    let ty = dy + dh - th - 90.0;

    WebviewWindowBuilder::new(&app, TOAST_LABEL, WebviewUrl::App("toast.html".into()))
        .title("提示")
        .inner_size(tw, th)
        .position(tx, ty)
        .decorations(false)
        .transparent(true)
        .always_on_top(true)
        .focused(false)
        .skip_taskbar(true)
        .shadow(false)
        .build()
        .map_err(|e| e.to_string())?;

    Ok(())
}

/// 取轻提示的内容
#[tauri::command]
fn get_toast_msg(state: State<AppState>) -> Option<String> {
    state.toast_msg.lock().unwrap().clone()
}

/// 关闭轻提示窗口
#[tauri::command]
fn close_toast(app: AppHandle) {
    if let Some(w) = app.get_webview_window(TOAST_LABEL) {
        let _ = w.close();
    }
}

/// 设置窗口应该切换到的页面（页面加载后自己来取，避免错过事件）
#[tauri::command]
fn get_nav_view(state: State<AppState>) -> Option<String> {
    state.nav_view.lock().unwrap().clone()
}

/// 取待展示的更新信息（更新窗口加载时调用）
#[tauri::command]
fn get_update_info(state: State<AppState>) -> Option<UpdateInfo> {
    state.update_info.lock().unwrap().clone()
}

/// 只下载更新包，不做安装。下载完成后等用户点「安装」再装。
#[tauri::command]
async fn download_update(app: AppHandle) -> Result<(), String> {
    use tauri_plugin_updater::UpdaterExt;

    let updater = app.updater().map_err(|e| e.to_string())?;
    let update = updater
        .check()
        .await
        .map_err(|e| e.to_string())?
        .ok_or_else(|| "没有可用的更新".to_string())?;

    let handle = app.clone();
    let bytes = update
        .download(
            move |chunk_length, content_length| {
                let _ = handle.emit(
                    "update:progress",
                    UpdateProgress {
                        chunk_length,
                        content_length,
                    },
                );
            },
            || {},
        )
        .await
        .map_err(|e| e.to_string())?;

    let state = app.state::<AppState>();
    let mut guard = state.pending_update.lock().unwrap();
    *guard = Some(PendingUpdate { update, bytes });
    Ok(())
}

/// 安装已经下载好的更新包，然后重启应用
#[tauri::command]
async fn install_update(app: AppHandle) -> Result<(), String> {
    let pending = {
        let state = app.state::<AppState>();
        let mut guard = state.pending_update.lock().unwrap();
        guard.take()
    };
    let Some(pending) = pending else {
        return Err("更新包不存在，请重新下载".to_string());
    };

    pending.update.install(&pending.bytes).map_err(|e| e.to_string())?;

    // 安装完成后重启应用（该调用不会返回）
    app.request_restart();
    #[allow(unreachable_code)]
    Ok(())
}

/// 下载进度
#[derive(Clone, serde::Serialize)]
struct UpdateProgress {
    /// 本次收到的字节数
    chunk_length: usize,
    /// 总字节数（未知时为 None）
    content_length: Option<u64>,
}

/// 应用信息（关于页）
#[tauri::command]
fn get_app_info(app: AppHandle) -> HashMap<String, String> {
    let info = app.package_info();
    let mut m = HashMap::new();
    m.insert("name".into(), info.name.clone());
    m.insert("version".into(), info.version.to_string());
    m.insert("authors".into(), info.authors.to_string());
    m.insert("description".into(), info.description.to_string());
    m
}

// ---------------------------------------------------------------- 托盘

/// 菜单栏（托盘）图标
fn setup_tray(app: &AppHandle) {
    let mk_item = |id: &str, text: &str| -> Option<MenuItem<tauri::Wry>> {
        match MenuItem::with_id(app, id, text, true, None::<&str>) {
            Ok(i) => Some(i),
            Err(e) => {
                eprintln!("创建托盘菜单项失败: {e}");
                None
            }
        }
    };
    let Some(update) = mk_item("update", "检查更新") else {
        return;
    };
    let Some(about) = mk_item("about", "关于") else {
        return;
    };
    let Some(settings) = mk_item("settings", "设置…") else {
        return;
    };
    let sep = match PredefinedMenuItem::separator(app) {
        Ok(i) => i,
        Err(e) => {
            eprintln!("创建托盘菜单项失败: {e}");
            return;
        }
    };
    let quit = match PredefinedMenuItem::quit(app, Some("退出")) {
        Ok(i) => i,
        Err(e) => {
            eprintln!("创建托盘菜单项失败: {e}");
            return;
        }
    };
    // 菜单：关于 / 检查更新 / 设置 ── 退出
    let menu = match Menu::with_items(app, &[&about, &update, &settings, &sep, &quit]) {
        Ok(m) => m,
        Err(e) => {
            eprintln!("创建托盘菜单失败: {e}");
            return;
        }
    };

    let builder = TrayIconBuilder::with_id(TRAY_ID)
        .menu(&menu)
        // 左键点击只做「开始 / 结束标注」，菜单留到右键
        .show_menu_on_left_click(false)
        .icon(tray_icon())
        .icon_as_template(false)
        .tooltip("markr · 屏幕标注工具")
        .on_menu_event(|app, event| match event.id().as_ref() {
            "update" => check_for_updates(app),
            "about" => show_settings_view(app, "about"),
            "settings" => show_settings(app),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            // macOS 左键点击托盘图标 → 开始 / 结束标注
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                let app = tray.app_handle();
                toggle_overlay(app);
            }
        });

    if let Err(e) = builder.build(app) {
        eprintln!("托盘图标创建失败: {e}");
        return;
    }

    // 记下菜单条目，进入 / 退出标注时用来切换菜单内容
    let state = app.state::<AppState>();
    let mut guard = state.tray.lock().unwrap();
    *guard = Some(TrayItems { menu });
}

/// 菜单栏图标：彩色画笔（编译进二进制，不依赖外部文件）
fn tray_icon() -> tauri::image::Image<'static> {
    const PNG: &[u8] = include_bytes!("../icons/tray.png");
    tauri::image::Image::from_bytes(PNG).expect("加载托盘图标失败")
}

// ---------------------------------------------------------------- 命令（前端上报）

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
    let escape = Shortcut::from_str("Escape").expect("解析全局快捷键失败");

    let app = tauri::Builder::default()
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(move |app, shortcut, event| {
                    if event.state() != ShortcutState::Pressed {
                        return;
                    }

                    // Esc 只在穿透模式下注册，用来退出标注
                    if *shortcut == escape {
                        hide_overlay(app);
                        return;
                    }

                    let state = app.state::<AppState>();
                    let name = {
                        let shortcuts = state.shortcuts.lock().unwrap();
                        shortcuts
                            .iter()
                            .find(|(_, s)| *s == shortcut)
                            .map(|(k, _)| k.clone())
                    };

                    let Some(name) = name else { return };

                    if name == "toggle" {
                        toggle_overlay(app);
                    }
                })
                .build(),
        )
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        // 自动更新
        .plugin(tauri_plugin_updater::Builder::new().build())
        .on_window_event(|window, event| {
            // 关闭设置窗口时只隐藏，应用继续驻留在托盘
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                if window.label() == SETTINGS_LABEL {
                    api.prevent_close();
                    let _ = window.hide();
                }
            }
        })
        .setup(|app| {
            let handle = app.handle().clone();

            // 读取持久化的设置
            let settings = load_settings(app.handle());
            let mut shortcuts = HashMap::new();
            for (name, _) in DEFAULT_HOTKEYS {
                let fallback = DEFAULT_HOTKEYS
                    .iter()
                    .find(|(n, _)| *n == name)
                    .map(|(_, v)| v.to_string())
                    .unwrap_or_default();
                let acc = settings
                    .get(&format!("hotkey.{name}"))
                    .cloned()
                    .unwrap_or(fallback);
                if let Ok(s) = Shortcut::from_str(&acc) {
                    shortcuts.insert(name.to_string(), s);
                }
            }

            app.manage(AppState {
                settings: Mutex::new(settings),
                mode: Mutex::new(Mode::Draw),
                toolbar_rect: Mutex::new(None),
                window_origin: Mutex::new([0.0, 0.0]),
                mark_rects: Mutex::new(Vec::new()),
                click_through: AtomicBool::new(false),
                shortcuts: Mutex::new(shortcuts),
                settings_visible: AtomicBool::new(false),
                region_active: AtomicBool::new(false),
                tray: Mutex::new(None),
                pending_update: Mutex::new(None),
                update_info: Mutex::new(None),
                toast_msg: Mutex::new(None),
                nav_view: Mutex::new(None),
            });

            // 注册全局快捷键（setup 钩子里 state 才可用）
            {
                let state = app.state::<AppState>();
                let shortcuts = state.shortcuts.lock().unwrap().clone();
                for (_name, s) in shortcuts {
                    if let Err(e) = app.global_shortcut().register(s) {
                        eprintln!("注册全局快捷键失败: {e}");
                    }
                }
            }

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

            // 托盘常驻图标（先创建托盘，再隐藏 Dock 图标）
            setup_tray(app.handle());


            // macOS：隐藏 Dock 图标，程序只以托盘图标的形式存在
            #[cfg(target_os = "macos")]
            {
                let _ = handle.set_dock_visibility(false);
            }

            // 覆盖全屏的透明标注层（默认隐藏）
            // 一开始就按目标显示器的大小与位置创建，首次打开时不会出现跳动
            let (ox, oy, ow, oh) = target_rect(app.handle());
            WebviewWindowBuilder::new(
                &handle,
                OVERLAY_LABEL,
                WebviewUrl::App("overlay.html".into()),
            )
            .title("markr 标注层")
            .position(ox, oy)
            .inner_size(ow, oh)
            .decorations(false)
            .transparent(true)
            .always_on_top(true)
            .skip_taskbar(true)
            .shadow(false)
            .resizable(false)
            .focused(true)
            .visible(false)
            .build()?;

            // 标注层不参与系统截屏：导出时无需隐藏，标注不会闪一下再消失
            if let Some(w) = app.get_webview_window(OVERLAY_LABEL) {
                exclude_overlay_from_capture(&w);
            }


            // 应用主题
            apply_theme(app.handle());

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            get_settings,
            set_settings,
            set_hotkey,
            open_overlay,
            close_overlay,
            set_mode_cmd,
            set_region_active,
            get_mode,
            quit_app,
            get_app_info,
            check_update,
            download_update,
            install_update,
            open_update_window,
            get_update_info,
            show_toast,
            get_toast_msg,
            close_toast,
            get_nav_view,
            save_image,
            copy_image,
            capture_screen,
            set_toolbar_rect,
            set_mark_rects,
        ])
        .build(tauri::generate_context!())
        .expect("构建 Tauri 应用失败");

    app.run(move |app, event| {
        // RunEvent::Reopen 只在 macOS/iOS 上存在（点击 Dock 图标），
        // 其它平台没有这个变体，必须按平台条件化，否则编译不过。
        #[cfg(any(target_os = "macos", target_os = "ios"))]
        if let RunEvent::Reopen { .. } = event {
            // 点击 Dock 图标时打开设置窗口
            show_settings(app);
        }
    });
}
