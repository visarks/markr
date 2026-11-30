//! 应用主体：状态机、模式切换、指针交互、文字编辑与全局快捷键分发。

use std::sync::mpsc::{channel, Receiver, Sender};

use egui::{pos2, Align2, Color32, Context, FontId, FontSelection, Id, Key, Modifiers, Pos2, Rect, Sense, Vec2};

use crate::engine::{Engine, Geom, Handle, LASER_LIFETIME};
use crate::hotkeys::{Action, Hotkeys};
use crate::model::{MarkEl, Mode, Part, Tool};
use crate::paint::paint_all;
use crate::platform::Platform;
use crate::toolbar;

/// 拖拽状态
#[derive(Clone, Debug)]
enum Drag {
    /// 正在绘制新元素
    Draw { id: u64 },
    /// 整体移动
    Move { id: u64, last: Pos2 },
    /// 拖动序号的圆点或文本框
    Part { id: u64, part: Part, last: Pos2 },
    /// 缩放
    Resize {
        id: u64,
        handle: Handle,
        orig: Geom,
        bbox: Rect,
    },
}

/// 正在编辑的文字
#[derive(Clone, Debug)]
struct Editing {
    id: u64,
    part: Part,
    text: String,
    focus_requested: bool,
}

/// 主应用
pub struct App {
    pub engine: Engine,
    pub mode: Mode,
    pub tool: Tool,
    /// 标注层是否打开
    pub open: bool,
    drag: Option<Drag>,
    editing: Option<Editing>,
    toolbar_rect: Rect,
    actions_tx: Sender<Action>,
    actions_rx: Receiver<Action>,
    ctx: std::sync::Arc<egui::Context>,
    hotkeys: Option<Hotkeys>,
    platform: Platform,
    /// 是否已注册系统级 Esc（窗口失去焦点时兜底）
    esc_registered: bool,
    /// 是否已经完成首次启动
    started: bool,
}

impl App {
    pub fn new(cc: &eframe::CreationContext<'_>) -> Self {
        let (tx, rx) = channel();
        let ctx = std::sync::Arc::new(cc.egui_ctx.clone());
        let mut platform = Platform::new();
        // 初始状态：窗口不可见且不吃鼠标事件
        platform.set_click_through(true);
        platform.set_alpha(0.0);
        Self {
            ctx,
            engine: Engine::new(),
            mode: Mode::Draw,
            tool: Tool::Pen,
            open: false,
            drag: None,
            editing: None,
            toolbar_rect: Rect::NOTHING,
            actions_tx: tx,
            actions_rx: rx,
            hotkeys: None,
            platform,
            esc_registered: false,
            started: false,
        }
    }

    // ------------------------------------------------------------ 模式与样式

    pub fn set_mode(&mut self, mode: Mode) {
        self.mode = mode;
        if mode != Mode::Select {
            self.engine.selected = None;
        }
        // 穿透模式：鼠标事件穿透到下层应用
        self.platform.set_click_through(mode == Mode::Pass);
        if let Some(hk) = &self.hotkeys {
            hk.set_escape(mode == Mode::Pass);
        }
    }

    pub fn set_style_color(&mut self, c: Color32) {
        self.engine.style.color = c;
        self.apply_style_to_selection();
    }

    pub fn set_style_width(&mut self, w: f32) {
        self.engine.style.width = w;
        self.apply_style_to_selection();
    }

    pub fn set_style_fill(&mut self, f: Option<Color32>) {
        self.engine.style.fill = f;
        self.apply_style_to_selection();
    }

    pub fn set_style_font_size(&mut self, s: f32) {
        self.engine.style.font_size = s;
        self.apply_style_to_selection();
    }

    pub fn set_style_font_color(&mut self, c: Color32) {
        self.engine.style.font_color = c;
        self.apply_style_to_selection();
    }

    /// 样式调整同时作用于选中的标注
    fn apply_style_to_selection(&mut self) {
        if let Some(id) = self.engine.selected {
            let style = self.engine.style;
            self.engine.apply_style(id, &style);
        }
    }

    pub fn undo(&mut self) {
        self.engine.undo();
    }

    // ------------------------------------------------------------ 开关标注层

    pub fn toggle(&mut self, ctx: &Context) {
        if self.open {
            self.close(ctx);
        } else {
            self.open(ctx);
        }
    }

    pub fn open(&mut self, ctx: &Context) {
        let screen = self.platform.screen_under_cursor();
        ctx.send_viewport_cmd(egui::ViewportCommand::OuterPosition(pos2(
            screen.x, screen.y,
        )));
        ctx.send_viewport_cmd(egui::ViewportCommand::InnerSize(Vec2::new(
            screen.w, screen.h,
        )));
        self.platform.set_always_on_top(true);
        self.platform.set_alpha(1.0);
        self.platform.set_click_through(false);
        self.open = true;
        self.engine.clear();
        self.engine.selected = None;
        self.set_mode(Mode::Draw);
        ctx.request_repaint();
    }

    pub fn close(&mut self, ctx: &Context) {
        self.open = false;
        self.drag = None;
        self.editing = None;
        self.platform.set_click_through(true);
        self.platform.set_alpha(0.0);
        self.set_mode(Mode::Draw);
        ctx.request_repaint();
    }

    // ------------------------------------------------------------ 主循环

    /// 每帧都会调用（即使窗口隐藏），用于处理全局快捷键与窗口显隐
    pub fn logic(&mut self, ctx: &Context, frame: &mut eframe::Frame) {
        let _ = frame;
        if self.hotkeys.is_none() {
            self.hotkeys = Hotkeys::install(self.actions_tx.clone(), self.ctx.clone());
        }

        if !self.started {
            self.started = true;
            self.open(ctx);
        }

        self.handle_actions(ctx);
        self.prune_lasers(ctx);

        // 窗口失去键盘焦点时，网页/egui 收不到 Esc，用系统级快捷键兜底
        let need_esc = !self.platform.is_key();
        if need_esc != self.esc_registered {
            if let Some(hk) = &self.hotkeys {
                hk.set_escape(need_esc);
            }
            self.esc_registered = need_esc;
        }

        if self.open {
            // 激光笔等动画需要持续重绘
            ctx.request_repaint();
        }
    }

    /// 窗口可见时调用，负责绘制与交互
    pub fn ui(&mut self, ui: &mut egui::Ui, frame: &mut eframe::Frame) {
        let _ = frame;
        let ctx = ui.ctx().clone();
        let screen = ctx.viewport_rect();

        self.handle_keys(&ctx);
        self.handle_pointer(&ctx);

        // 悬停在缩放手柄上时显示对应的缩放光标
        if self.mode == Mode::Select {
            if let Some(pos) = ctx.input(|i| i.pointer.hover_pos()) {
                if let Some((_, h)) = self.engine.hit_handle(&ctx, pos) {
                    ctx.set_cursor_icon(h.cursor());
                }
            }
        }

        // 画布
        egui::Area::new(Id::unique("mk-canvas"))
            .fixed_pos(screen.min)
            .interactable(false)
            .show(&ctx, |ui| {
                let _ = ui.allocate_exact_size(screen.size(), Sense::hover());
                paint_all(&ctx, ui.painter(), &self.engine, self.mode, ctx.input(|i| i.time));
            });

        // 工具栏
        egui::Area::new(Id::unique("mk-toolbar"))
            .anchor(Align2::CENTER_TOP, Vec2::new(0.0, 16.0))
            .show(&ctx, |ui| {
                toolbar::show(ui, self);
                self.toolbar_rect = ui.max_rect();
            });

        // 底部提示
        toolbar::show_hint(&ctx, screen, self.hint_text());

        // 文字编辑框
        self.show_editor(&ctx);
    }

    fn hint_text(&self) -> &'static str {
        match self.mode {
            Mode::Draw => "标记模式：拖拽绘制 · 按住 Shift 画正方形/正圆 · Esc 退出标注 · ⌘⇧P 穿透 · ⌘⇧S 选取",
            Mode::Pass => "穿透模式：鼠标事件已穿透到下层应用，可直接点击屏幕操作 · 按 ⌘⇧P 或 Esc 返回标注",
            Mode::Select => "选取模式：点击选中，拖拽移动 · 拖拽手柄可缩放 · 方向键微调（⌘/Ctrl + 方向键 一次 10 像素）· Delete 删除 · 工具栏可改选中标注的颜色与粗细",
        }
    }

    fn prune_lasers(&mut self, ctx: &Context) {
        let now = ctx.input(|i| i.time);
        self.engine
            .lasers
            .retain(|l| ((now - l.born) as f32) < LASER_LIFETIME);
    }

    // ------------------------------------------------------------ 全局快捷键

    fn handle_actions(&mut self, ctx: &Context) {
        while let Ok(action) = self.actions_rx.try_recv() {
            match action {
                Action::Toggle => self.toggle(ctx),
                Action::Pass => {
                    if self.open {
                        self.set_mode(if self.mode == Mode::Pass {
                            Mode::Draw
                        } else {
                            Mode::Pass
                        });
                    }
                }
                Action::Select => {
                    if self.open {
                        self.set_mode(Mode::Select);
                    }
                }
                Action::Draw => {
                    if self.open {
                        self.set_mode(Mode::Draw);
                    }
                }
                Action::Escape => {
                    if self.open {
                        self.close(ctx);
                    }
                }
            }
        }
    }

    // ------------------------------------------------------------ 键盘

    fn handle_keys(&mut self, ctx: &Context) {
        let esc = ctx.input(|i| i.key_pressed(Key::Escape));
        if esc {
            if self.editing.is_some() {
                self.cancel_editing();
            } else {
                self.close(ctx);
            }
            return;
        }

        if self.editing.is_some() {
            // 编辑中：Enter 提交
            if ctx.input(|i| i.key_pressed(Key::Enter)) {
                self.commit_editing();
            }
            return;
        }

        let mods = ctx.input(|i| i.modifiers);
        let big = mods.command || mods.ctrl || mods.shift;
        let step = if big { 10.0 } else { 1.0 };

        let mut dx = 0.0;
        let mut dy = 0.0;
        if ctx.input(|i| i.key_pressed(Key::ArrowLeft)) {
            dx = -step;
        }
        if ctx.input(|i| i.key_pressed(Key::ArrowRight)) {
            dx = step;
        }
        if ctx.input(|i| i.key_pressed(Key::ArrowUp)) {
            dy = -step;
        }
        if ctx.input(|i| i.key_pressed(Key::ArrowDown)) {
            dy = step;
        }
        if dx != 0.0 || dy != 0.0 {
            if let Some(id) = self.engine.selected {
                self.engine.push_undo();
                if let Some(el) = self.engine.get_mut(id) {
                    Engine::translate(el, dx, dy);
                }
            }
        }

        if ctx.input(|i| i.key_pressed(Key::Delete)) || ctx.input(|i| i.key_pressed(Key::Backspace)) {
            if let Some(id) = self.engine.selected {
                self.engine.push_undo();
                self.engine.remove(id);
            }
        }

        if (mods.command || mods.ctrl) && ctx.input(|i| i.key_pressed(Key::Z)) {
            self.engine.undo();
        }

        // ⌘Q 退出应用
        if mods.command && ctx.input(|i| i.key_pressed(Key::Q)) {
            ctx.send_viewport_cmd(egui::ViewportCommand::Close);
        }
    }

    // ------------------------------------------------------------ 指针

    fn handle_pointer(&mut self, ctx: &Context) {
        let events = ctx.input(|i| i.raw.events.clone());
        for ev in events {
            match ev {
                egui::Event::PointerButton {
                    pos,
                    button,
                    pressed,
                    modifiers,
                } => {
                    if button != egui::PointerButton::Primary {
                        continue;
                    }
                    if pressed {
                        self.on_press(ctx, pos, modifiers);
                    } else {
                        self.on_release(ctx);
                    }
                }
                egui::Event::PointerMoved(pos) => self.on_move(ctx, pos),
                _ => {}
            }
        }
    }

    fn on_press(&mut self, ctx: &Context, pos: Pos2, _mods: Modifiers) {
        if self.mode == Mode::Pass {
            return;
        }
        // 工具栏区域不参与画布交互
        if self.toolbar_rect.contains(pos) {
            return;
        }
        if self.editing.is_some() {
            self.commit_editing();
            return;
        }

        if self.mode == Mode::Select {
            // 优先命中缩放手柄
            if let Some((id, handle)) = self.engine.hit_handle(ctx, pos) {
                if let Some(el) = self.engine.get(id) {
                    let orig = Engine::snapshot(el);
                    let b = Engine::bbox(ctx, el);
                    self.engine.push_undo();
                    self.drag = Some(Drag::Resize {
                        id,
                        handle,
                        orig,
                        bbox: b,
                    });
                }
                return;
            }
            if let Some(hit) = self.engine.hit_test(ctx, pos) {
                self.engine.selected = Some(hit.id);
                self.engine.push_undo();
                let part = hit.part.unwrap_or(Part::Badge);
                let is_number = self
                    .engine
                    .get(hit.id)
                    .map(|e| e.kind == Tool::Number)
                    .unwrap_or(false);
                self.drag = Some(if is_number {
                    Drag::Part {
                        id: hit.id,
                        part,
                        last: pos,
                    }
                } else {
                    Drag::Move {
                        id: hit.id,
                        last: pos,
                    }
                });
                return;
            }
            self.engine.selected = None;
            return;
        }

        // 绘制模式
        match self.tool {
            Tool::Text => self.create_text(pos),
            Tool::Number => {
                // 点在已有序号的圆点 / 文本框上 → 拖动
                if let Some(hit) = self.engine.hit_test(ctx, pos) {
                    if let Some(part) = hit.part {
                        let is_number = self
                            .engine
                            .get(hit.id)
                            .map(|e| e.kind == Tool::Number)
                            .unwrap_or(false);
                        if is_number {
                            self.engine.selected = Some(hit.id);
                            self.engine.push_undo();
                            self.drag = Some(Drag::Part {
                                id: hit.id,
                                part,
                                last: pos,
                            });
                            return;
                        }
                    }
                }
                self.create_number(pos);
            }
            _ => {
                self.engine.push_undo();
                let el = self.engine.new_el(self.tool, pos);
                let id = el.id;
                self.engine.els.push(el);
                if self.tool == Tool::Laser {
                    self.engine.lasers.push(crate::engine::Laser {
                        pts: vec![pos],
                        born: ctx.input(|i| i.time),
                    });
                }
                self.drag = Some(Drag::Draw { id });
            }
        }
    }

    fn on_move(&mut self, ctx: &Context, pos: Pos2) {
        let Some(drag) = self.drag.clone() else { return };
        let shift = ctx.input(|i| i.modifiers.shift);
        match drag {
            Drag::Draw { id } => {
                let kind = self.engine.get(id).map(|e| e.kind);
                match kind {
                    Some(Tool::Pen) | Some(Tool::Laser) => {
                        let mut new_pts: Option<Vec<Pos2>> = None;
                        if let Some(el) = self.engine.get_mut(id) {
                            let pts = el.pts.get_or_insert_with(Vec::new);
                            let last = pts.last().copied();
                            if last.map(|l| (l - pos).length() > 1.2).unwrap_or(true) {
                                pts.push(pos);
                                new_pts = Some(pts.clone());
                            }
                        }
                        if let (Some(pts), Some(laser)) = (new_pts, self.engine.lasers.last_mut()) {
                            laser.pts = pts;
                        }
                    }
                    Some(kind) => {
                        if let Some(el) = self.engine.get_mut(id) {
                            el.x2 = pos.x;
                            el.y2 = pos.y;
                            if shift {
                                match kind {
                                    Tool::Rect => snap_square(el),
                                    Tool::Ellipse => snap_circle(el),
                                    _ => {}
                                }
                            }
                        }
                    }
                    None => {}
                }
            }
            Drag::Move { id, last } => {
                let dx = pos.x - last.x;
                let dy = pos.y - last.y;
                if let Some(el) = self.engine.get_mut(id) {
                    Engine::translate(el, dx, dy);
                }
                if let Some(Drag::Move { last, .. }) = &mut self.drag {
                    *last = pos;
                }
            }
            Drag::Part { id, part, last } => {
                let dx = pos.x - last.x;
                let dy = pos.y - last.y;
                if let Some(el) = self.engine.get_mut(id) {
                    match part {
                        Part::Badge => {
                            el.x1 += dx;
                            el.y1 += dy;
                        }
                        Part::Label => {
                            el.x2 += dx;
                            el.y2 += dy;
                        }
                    }
                }
                if let Some(Drag::Part { last, .. }) = &mut self.drag {
                    *last = pos;
                }
            }
            Drag::Resize {
                id,
                handle,
                orig,
                bbox: old,
            } => {
                let new = Engine::resized_box(old, handle, pos);
                if let Some(el) = self.engine.get_mut(id) {
                    Engine::apply_box(el, &orig, old, new, handle);
                }
            }
        }
    }

    fn on_release(&mut self, _ctx: &Context) {
        let Some(drag) = self.drag.take() else { return };
        if let Drag::Draw { id } = drag {
            if let Some(el) = self.engine.get(id) {
                let degenerate = match el.kind {
                    Tool::Pen | Tool::Laser => el.pts.as_ref().map(|p| p.len() < 2).unwrap_or(true),
                    _ => ((el.x2 - el.x1).powi(2) + (el.y2 - el.y1).powi(2)).sqrt() < 3.0,
                };
                if degenerate || el.kind == Tool::Laser {
                    self.engine.remove(id);
                }
            }
        }
    }

    // ------------------------------------------------------------ 文字编辑

    fn create_text(&mut self, pos: Pos2) {
        self.engine.push_undo();
        let mut el = self.engine.new_el(Tool::Text, pos);
        el.text = Some(String::new());
        let id = el.id;
        self.engine.els.push(el);
        self.editing = Some(Editing {
            id,
            part: Part::Badge,
            text: String::new(),
            focus_requested: false,
        });
    }

    fn create_number(&mut self, pos: Pos2) {
        self.engine.push_undo();
        self.engine.seq += 1;
        let mut el = self.engine.new_el(Tool::Number, pos);
        el.num = Some(self.engine.seq);
        el.x2 = pos.x + 140.0;
        el.y2 = pos.y - 14.0;
        let id = el.id;
        self.engine.els.push(el);
        self.editing = Some(Editing {
            id,
            part: Part::Label,
            text: String::new(),
            focus_requested: false,
        });
    }

    fn show_editor(&mut self, ctx: &Context) {
        let Some(ed) = self.editing.clone() else { return };
        let Some(el) = self.engine.get(ed.id).cloned() else {
            self.editing = None;
            return;
        };
        let (x, y) = match ed.part {
            Part::Badge => (el.x1, el.y1),
            Part::Label => (el.x2, el.y2),
        };

        let mut text = ed.text.clone();
        let mut lost_focus = false;
        let mut resp_id = None;

        egui::Area::new(Id::unique(("mk-edit", ed.id)))
            .fixed_pos(pos2(x, y))
            .show(ctx, |ui| {
                let resp = egui::TextEdit::multiline(&mut text)
                    .desired_width(el.wrap_w)
                    .font(FontSelection::FontId(FontId::proportional(el.font_size)))
                    .hint_text("输入文字…")
                    .frame(egui::Frame::NONE)
                    .show(ui);
                lost_focus = resp.response.lost_focus();
                resp_id = Some(resp.response.id);
            });

        if let Some(ed) = &mut self.editing {
            ed.text = text;
            if !ed.focus_requested {
                if let Some(id) = resp_id {
                    ctx.memory_mut(|m| m.request_focus(id));
                    ed.focus_requested = true;
                }
            }
        }

        if lost_focus {
            self.commit_editing();
        }
    }

    fn commit_editing(&mut self) {
        let Some(ed) = self.editing.take() else { return };
        let text = ed.text.trim().to_string();
        if let Some(el) = self.engine.get_mut(ed.id) {
            if text.is_empty() {
                if el.kind != Tool::Number {
                    // 文字为空则丢弃
                    let id = ed.id;
                    self.engine.remove(id);
                    return;
                }
                el.text = Some(String::new());
            } else {
                el.text = Some(text);
            }
        }
    }

    fn cancel_editing(&mut self) {
        let Some(ed) = self.editing.take() else { return };
        self.engine.remove(ed.id);
    }

}

/// Shift 吸附为正方形
fn snap_square(el: &mut MarkEl) {
    let side = (el.x2 - el.x1).abs().max((el.y2 - el.y1).abs());
    el.x2 = el.x1 + if el.x2 < el.x1 { -side } else { side };
    el.y2 = el.y1 + if el.y2 < el.y1 { -side } else { side };
}

/// Shift 吸附为正圆
fn snap_circle(el: &mut MarkEl) {
    let r = (el.x2 - el.x1).abs().max((el.y2 - el.y1).abs()) / 2.0;
    let cx = (el.x1 + el.x2) / 2.0;
    let cy = (el.y1 + el.y2) / 2.0;
    el.x1 = cx - r;
    el.y1 = cy - r;
    el.x2 = cx + r;
    el.y2 = cy + r;
}

impl eframe::App for App {
    fn logic(&mut self, ctx: &Context, frame: &mut eframe::Frame) {
        App::logic(self, ctx, frame);
    }

    fn ui(&mut self, ui: &mut egui::Ui, frame: &mut eframe::Frame) {
        App::ui(self, ui, frame);
    }
}
