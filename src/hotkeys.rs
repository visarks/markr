//! 全局快捷键注册与事件分发。

use std::str::FromStr;
use std::sync::mpsc::Sender;
use std::sync::Arc;

use global_hotkey::hotkey::HotKey;
use global_hotkey::{GlobalHotKeyEvent, GlobalHotKeyManager, HotKeyState};

/// 全局快捷键触发的动作
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Action {
    /// 打开 / 关闭标注层
    Toggle,
    /// 切换穿透模式
    Pass,
    /// 切换选取模式
    Select,
    /// 切换标记模式
    Draw,
    /// 退出标注
    Escape,
}

/// 全局快捷键管理器
pub struct Hotkeys {
    manager: GlobalHotKeyManager,
    toggle: HotKey,
    pass: HotKey,
    select: HotKey,
    draw: HotKey,
    escape: HotKey,
}

impl Hotkeys {
    /// 注册全部全局快捷键。
    ///
    /// macOS 要求在主线程、且事件循环已启动后创建，因此由 App 在首帧调用。
    pub fn install(tx: Sender<Action>, ctx: Arc<egui::Context>) -> Option<Self> {
        let toggle = HotKey::from_str("CmdOrCtrl+Shift+M").ok()?;
        let pass = HotKey::from_str("CmdOrCtrl+Shift+P").ok()?;
        let select = HotKey::from_str("CmdOrCtrl+Shift+S").ok()?;
        let draw = HotKey::from_str("CmdOrCtrl+Shift+D").ok()?;
        let escape = HotKey::from_str("Escape").ok()?;

        let manager = GlobalHotKeyManager::new().ok()?;

        let ids = (
            toggle.id(),
            pass.id(),
            select.id(),
            draw.id(),
            escape.id(),
        );
        GlobalHotKeyEvent::set_event_handler(Some(move |ev: GlobalHotKeyEvent| {
            if ev.state != HotKeyState::Pressed {
                return;
            }
            let action = if ev.id == ids.0 {
                Action::Toggle
            } else if ev.id == ids.1 {
                Action::Pass
            } else if ev.id == ids.2 {
                Action::Select
            } else if ev.id == ids.3 {
                Action::Draw
            } else if ev.id == ids.4 {
                Action::Escape
            } else {
                return;
            };
            let _ = tx.send(action);
            // 唤醒事件循环，处理动作
            ctx.request_repaint();
        }));

        let this = Self {
            manager,
            toggle,
            pass,
            select,
            draw,
            escape,
        };
        this.register_core();
        Some(this)
    }

    fn register_core(&self) {
        for h in [&self.toggle, &self.pass, &self.select, &self.draw] {
            if let Err(e) = self.manager.register(*h) {
                eprintln!("注册全局快捷键失败: {e}");
            }
        }
    }

    /// 穿透模式下窗口没有键盘焦点，需要系统级 Esc 才能退出。
    pub fn set_escape(&self, enabled: bool) {
        let res = if enabled {
            self.manager.register(self.escape)
        } else {
            self.manager.unregister(self.escape)
        };
        if let Err(e) = res {
            eprintln!("注册/注销 Esc 全局快捷键失败: {e}");
        }
    }
}
