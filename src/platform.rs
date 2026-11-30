//! 平台相关操作：窗口查找、鼠标穿透、窗口层级与显示器。
//!
//! macOS 通过 objc2 直接调用 AppKit；其他平台提供最小可用实现。

/// 覆盖层窗口标题（用于在系统窗口列表中定位）
pub const WINDOW_TITLE: &str = "markr-overlay";

/// 显示器区域（逻辑像素，左上角为原点）
#[derive(Clone, Copy, Debug)]
pub struct ScreenRect {
    pub x: f32,
    pub y: f32,
    pub w: f32,
    pub h: f32,
}

/// 平台封装
pub struct Platform {
    #[cfg(target_os = "macos")]
    window: Option<objc2::rc::Retained<objc2_app_kit::NSWindow>>,
}

impl Default for Platform {
    fn default() -> Self {
        Self::new()
    }
}

impl Platform {
    pub fn new() -> Self {
        Self {
            #[cfg(target_os = "macos")]
            window: None,
        }
    }

    /// 定位覆盖层窗口（惰性查找）
    #[cfg(target_os = "macos")]
    pub fn window(&mut self) -> Option<&objc2::rc::Retained<objc2_app_kit::NSWindow>> {
        if self.window.is_none() {
            self.window = find_window();
        }
        self.window.as_ref()
    }

    /// 是否忽略鼠标事件（穿透模式）
    pub fn set_click_through(&mut self, ignore: bool) {
        #[cfg(target_os = "macos")]
        {
            if let Some(w) = self.window() {
                w.setIgnoresMouseEvents(ignore);
            }
        }
        #[cfg(not(target_os = "macos"))]
        {
            let _ = ignore;
        }
    }

    /// 设置窗口透明度（0 = 完全隐藏）
    pub fn set_alpha(&mut self, alpha: f32) {
        #[cfg(target_os = "macos")]
        {
            if let Some(w) = self.window() {
                w.setAlphaValue(alpha as f64);
            }
        }
        #[cfg(not(target_os = "macos"))]
        {
            let _ = alpha;
        }
    }

    /// 置顶窗口层级
    pub fn set_always_on_top(&mut self, on: bool) {
        #[cfg(target_os = "macos")]
        {
            if let Some(w) = self.window() {
                w.setLevel(if on {
                    objc2_app_kit::NSFloatingWindowLevel
                } else {
                    objc2_app_kit::NSNormalWindowLevel
                });
            }
        }
        #[cfg(not(target_os = "macos"))]
        {
            let _ = on;
        }
    }

    /// 窗口当前是否拥有键盘焦点
    pub fn is_key(&self) -> bool {
        #[cfg(target_os = "macos")]
        {
            if let Some(w) = self.window.as_ref() {
                return w.isKeyWindow();
            }
        }
        false
    }

    /// 鼠标所在显示器
    pub fn screen_under_cursor(&self) -> ScreenRect {
        #[cfg(target_os = "macos")]
        {
            if let Some(r) = macos_screen_under_cursor() {
                return r;
            }
        }
        ScreenRect {
            x: 0.0,
            y: 0.0,
            w: 1920.0,
            h: 1080.0,
        }
    }
}

/// 在系统窗口列表中按标题查找窗口
#[cfg(target_os = "macos")]
fn find_window() -> Option<objc2::rc::Retained<objc2_app_kit::NSWindow>> {
    use objc2::MainThreadMarker;
    use objc2_app_kit::NSApplication;

    let mtm = MainThreadMarker::new()?;
    let app = NSApplication::sharedApplication(mtm);
    for w in app.windows().iter() {
        let title = w.title();
        if title.to_string() == WINDOW_TITLE {
            return Some(w.clone());
        }
    }
    None
}

/// 鼠标所在显示器（macOS）
///
/// 直接使用 CoreGraphics：其全局坐标原点就在主屏左上角，
/// 与 CGEvent 光标坐标、winit 窗口坐标完全一致，无需任何换算。
#[cfg(target_os = "macos")]
fn macos_screen_under_cursor() -> Option<ScreenRect> {
    use mouse_position::mouse_position::Mouse;
    use objc2_core_foundation::CGPoint;
    use objc2_core_graphics::{
        CGDirectDisplayID, CGDisplayBounds, CGGetDisplaysWithPoint,
    };

    let (cx, cy) = match Mouse::get_mouse_position() {
        Mouse::Position { x, y } => (x as f64, y as f64),
        Mouse::Error => return None,
    };

    let mut display: CGDirectDisplayID = 0;
    let mut count: u32 = 0;
    unsafe {
        CGGetDisplaysWithPoint(
            CGPoint { x: cx, y: cy },
            1,
            &mut display,
            &mut count,
        );
    }
    if count == 0 {
        return None;
    }
    let bounds = unsafe { CGDisplayBounds(display) };
    Some(ScreenRect {
        x: bounds.origin.x as f32,
        y: bounds.origin.y as f32,
        w: bounds.size.width as f32,
        h: bounds.size.height as f32,
    })
}
