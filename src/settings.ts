import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { openUrl } from "@tauri-apps/plugin-opener";
import { open } from "@tauri-apps/plugin-dialog";

const PALETTE = [
  "#ff3b30",
  "#ff9500",
  "#ffcc00",
  "#34c759",
  "#0a84ff",
  "#5e5ce6",
  "#ffffff",
  "#111111",
];

const IS_MAC = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);

const $ = <T extends HTMLElement>(sel: string): T =>
  document.querySelector(sel) as T;
const $$ = <T extends HTMLElement>(sel: string): T[] =>
  Array.from(document.querySelectorAll(sel)) as T[];

let settings: Record<string, string> = {};

/* ------------------------------------------------------------ 导航 */

function showView(view: string) {
  $$(".nav-item").forEach((b) =>
    b.classList.toggle("is-active", b.dataset.view === view),
  );
  $$(".panel").forEach((p) =>
    p.classList.toggle("is-active", p.dataset.view === view),
  );
  if (location.hash.replace("#", "") !== view) {
    history.replaceState(null, "", `#${view}`);
  }
}

/** 轻提示 */
function toast(msg: string) {
  let el = document.querySelector<HTMLElement>(".toast");
  if (!el) {
    el = document.createElement("div");
    el.className = "toast";
    document.body.appendChild(el);
  }
  el.textContent = msg;
  el.classList.add("show");
  window.clearTimeout(Number(el.dataset.timer || 0));
  el.dataset.timer = String(
    window.setTimeout(() => el?.classList.remove("show"), 1800),
  );
}

function initNav() {
  $$(".nav-item").forEach((btn) => {
    btn.addEventListener("click", () => showView(btn.dataset.view ?? "general"));
  });
}

/* ------------------------------------------------------------ 主题 */

function applyTheme(theme: string) {
  const root = document.documentElement;
  if (theme === "dark" || theme === "light") {
    root.dataset.theme = theme;
  } else {
    delete root.dataset.theme;
  }
}

function markSegmented(group: HTMLElement, value: string) {
  group.querySelectorAll("button").forEach((b) => {
    b.classList.toggle("is-active", (b as HTMLElement).dataset.value === value);
  });
}

function initTheme() {
  const group = $("#theme-group");
  group.querySelectorAll("button").forEach((btn) => {
    btn.addEventListener("click", () => {
      const value = (btn as HTMLElement).dataset.value ?? "system";
      markSegmented(group, value);
      applyTheme(value);
      void save({ theme: value });
    });
  });
}

/* ------------------------------------------------------------ 样式 */

function renderSwatches() {
  const box = $("#swatches");
  box.replaceChildren();
  for (const c of PALETTE) {
    const b = document.createElement("button");
    b.className = "swatch" + (c === settings.color ? " is-active" : "");
    b.style.background = c;
    b.title = c;
    b.addEventListener("click", () => {
      settings.color = c;
      $<HTMLInputElement>("#color").value = c;
      renderSwatches();
      void save({ color: c });
    });
    box.appendChild(b);
  }
}

function syncStyleForm() {
  $<HTMLInputElement>("#color").value = settings.color ?? "#ff3b30";
  $<HTMLInputElement>("#width").value = settings.width ?? "4";
  $("#width-val").textContent = settings.width ?? "4";
  $<HTMLInputElement>("#fill").value = settings.fill || settings.color || "#ff3b30";
  $<HTMLInputElement>("#fill-toggle").checked = !!settings.fill;
  $<HTMLInputElement>("#font-size").value = settings.fontSize ?? "22";
  $("#font-val").textContent = settings.fontSize ?? "22";
  $<HTMLInputElement>("#font-color").value = settings.fontColor ?? "#ff3b30";
  renderSwatches();
}

function initBoardColor() {
  const input = $<HTMLInputElement>("#board-color");
  input.addEventListener("input", () => {
    settings.boardColor = input.value;
    void save({ boardColor: input.value });
  });
}

function initSaveDir() {
  const input = $<HTMLInputElement>("#save-dir");
  input.addEventListener("change", () => {
    void save({ saveDir: input.value.trim() });
  });
  $("#pick-save-dir").addEventListener("click", async () => {
    try {
      const picked = await open({
        directory: true,
        multiple: false,
        title: "选择保存目录",
        defaultPath: input.value.trim() || undefined,
      });
      const dir = Array.isArray(picked) ? picked[0] : picked;
      if (!dir) return;
      input.value = dir;
      void save({ saveDir: dir });
    } catch {
      toast("无法打开目录选择器");
    }
  });
}

function initStyleForm() {
  const color = $<HTMLInputElement>("#color");
  color.addEventListener("input", () => {
    settings.color = color.value;
    renderSwatches();
    void save({ color: color.value });
  });

  const width = $<HTMLInputElement>("#width");
  width.addEventListener("input", () => {
    $("#width-val").textContent = width.value;
    settings.width = width.value;
    void save({ width: width.value });
  });

  const fillToggle = $<HTMLInputElement>("#fill-toggle");
  fillToggle.addEventListener("change", () => {
    const fill = fillToggle.checked
      ? $<HTMLInputElement>("#fill").value || settings.color
      : "";
    settings.fill = fill;
    void save({ fill });
  });

  const fill = $<HTMLInputElement>("#fill");
  fill.addEventListener("input", () => {
    if (fillToggle.checked) {
      settings.fill = fill.value;
      void save({ fill: fill.value });
    }
  });

  const fontSize = $<HTMLInputElement>("#font-size");
  fontSize.addEventListener("input", () => {
    $("#font-val").textContent = fontSize.value;
    settings.fontSize = fontSize.value;
    void save({ fontSize: fontSize.value });
  });

  const fontColor = $<HTMLInputElement>("#font-color");
  fontColor.addEventListener("input", () => {
    settings.fontColor = fontColor.value;
    void save({ fontColor: fontColor.value });
  });
}

/* ------------------------------------------------------------ 快捷键 */

/** "CmdOrCtrl+Shift+M" -> "⌘⇧M"（macOS）或 "Ctrl+Shift+M" */
function formatAccelerator(acc: string): string {
  if (!acc) return "未设置";
  const parts = acc.split("+");
  if (IS_MAC) {
    const sym: Record<string, string> = {
      CmdOrCtrl: "⌘",
      Cmd: "⌘",
      Ctrl: "⌃",
      Alt: "⌥",
      Option: "⌥",
      Shift: "⇧",
    };
    return parts.map((p) => sym[p] ?? p.toUpperCase()).join("");
  }
  return parts
    .map((p) =>
      p === "CmdOrCtrl"
        ? "Ctrl"
        : p === "Cmd"
          ? "Win"
          : p === "Option"
            ? "Alt"
            : p.length === 1
              ? p.toUpperCase()
              : p,
    )
    .join("+");
}

/** 键盘事件 -> Tauri 快捷键字符串 */
function toAccelerator(e: KeyboardEvent): string | null {
  const parts: string[] = [];
  const meta = IS_MAC ? e.metaKey : e.ctrlKey;
  if (meta) parts.push("CmdOrCtrl");
  if (e.altKey) parts.push("Alt");
  if (e.shiftKey) parts.push("Shift");

  let key = e.key;
  if (key === " ") key = "Space";
  else if (key === "Escape") return null;
  else if (key.length === 1) key = key.toUpperCase();
  else if (!/^(F\d{1,2}|Arrow(Up|Down|Left|Right)|Home|End|PageUp|PageDown|Tab|Backspace|Delete|Insert)$/.test(key))
    return null;

  if (parts.length === 0) return null; // 至少要有一个修饰键
  parts.push(key);
  return parts.join("+");
}

function renderShortcuts() {
  $$<HTMLButtonElement>(".hotkey").forEach((btn) => {
    const name = btn.dataset.name ?? "";
    btn.textContent = formatAccelerator(settings[`hotkey.${name}`] ?? "");
    btn.classList.remove("is-recording");
  });
}

function initShortcuts() {
  $$<HTMLButtonElement>(".hotkey").forEach((btn) => {
    btn.addEventListener("click", () => {
      if (btn.classList.contains("is-recording")) return;
      const name = btn.dataset.name ?? "";
      btn.classList.add("is-recording");
      btn.textContent = "按下组合键…";

      const onKeyDown = (e: KeyboardEvent) => {
        e.preventDefault();
        e.stopPropagation();
        const acc = toAccelerator(e);
        if (!acc) return;
        cleanup();
        void invoke("set_hotkey", { name, shortcut: acc })
          .then(() => {
            settings[`hotkey.${name}`] = acc;
            renderShortcuts();
          })
          .catch((err) => {
            cleanup();
            btn.textContent = "录制失败";
            window.setTimeout(renderShortcuts, 1200);
            console.error(err);
          });
      };

      const onKeyUp = (e: KeyboardEvent) => {
        // 单独按 Esc 取消录制
        if (e.key === "Escape") {
          cleanup();
          renderShortcuts();
        }
      };

      const cleanup = () => {
        window.removeEventListener("keydown", onKeyDown, true);
        window.removeEventListener("keyup", onKeyUp, true);
      };

      window.addEventListener("keydown", onKeyDown, true);
      window.addEventListener("keyup", onKeyUp, true);
    });
  });
}

/* ------------------------------------------------------------ 其它 */

function initActions() {
  // 退出入口在托盘右键菜单里，设置窗口不再提供退出按钮
}

const LINKS: Record<string, string> = {
  "link-github": "https://github.com/visarks/markr",
  "link-issues": "https://github.com/visarks/markr/issues",
};

function initLinks() {
  for (const [id, url] of Object.entries(LINKS)) {
    const el = document.getElementById(id);
    if (!el) continue;
    const open = (e: Event) => {
      e.preventDefault();
      void openUrl(url).catch(() => {
        window.open(url, "_blank");
      });
    };
    el.addEventListener("click", open);
  }

  // 赞赏开发：弹出赞赏码
  const modal = document.getElementById("sponsor-modal");
  const sponsor = document.getElementById("link-sponsor");
  const closeModal = () => {
    if (modal) modal.hidden = true;
  };
  const openSponsor = () => {
    if (modal) modal.hidden = false;
  };
  sponsor?.addEventListener("click", openSponsor);
  if (location.hash.replace("#", "") === "sponsor") openSponsor();
  modal?.querySelectorAll("[data-close]").forEach((el) => {
    el.addEventListener("click", closeModal);
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && modal && !modal.hidden) closeModal();
  });

  initUpdate();
}

/* ------------------------------------------------------------ 自动更新 */

const RELEASES_URL = "https://github.com/visarks/markr/releases";

/** 当前版本号（从应用信息里读取） */
let currentVersion = "";

interface UpdateInfo {
  version: string;
  current_version: string;
  body: string | null;
}

/** 更新弹窗 */
function initUpdate() {
  const modal = document.getElementById("update-modal");
  const title = document.getElementById("update-title");
  const version = document.getElementById("update-version");
  const notes = document.getElementById("update-notes");
  const progress = document.getElementById("update-progress");
  const barFill = document.getElementById("update-bar-fill");
  const progressText = document.getElementById("update-progress-text");
  const closeBtn = document.getElementById("update-close");
  const secondaryBtn = document.getElementById("update-secondary") as
    | HTMLButtonElement
    | null;
  const downloadBtn = document.getElementById("update-download") as
    | HTMLButtonElement
    | null;
  const installBtn = document.getElementById("update-install") as
    | HTMLButtonElement
    | null;
  const checkBtn = document.getElementById("check-update") as
    | HTMLButtonElement
    | null;

  if (
    !modal ||
    !title ||
    !version ||
    !notes ||
    !progress ||
    !barFill ||
    !progressText ||
    !secondaryBtn ||
    !downloadBtn ||
    !installBtn ||
    !checkBtn
  ) {
    return;
  }

  const checkText = checkBtn.textContent ?? "检查更新";

  /** 弹窗状态：发现新版本 → 下载中 → 下载完成 → 安装中 */
  type Stage = "available" | "downloading" | "ready" | "installing";

  /** 当前展示中的新版本信息 */
  let info: UpdateInfo | null = null;

  const setStage = (stage: Stage) => {
    const busy = stage === "downloading" || stage === "installing";
    progress.hidden =
      stage !== "downloading" && stage !== "ready" && stage !== "installing";
    secondaryBtn.hidden = stage !== "available" && stage !== "ready";
    downloadBtn.hidden = stage !== "available";
    installBtn.hidden = stage !== "ready";
    if (closeBtn) closeBtn.hidden = busy;
    secondaryBtn.textContent = stage === "ready" ? "取消" : "稍后";
    downloadBtn.disabled = busy;
    installBtn.disabled = busy;

    if (stage === "downloading") {
      title.textContent = `正在下载 ${info?.version ?? ""}`;
    } else if (stage === "installing") {
      title.textContent = "正在安装…";
    } else if (stage === "ready") {
      title.textContent = "下载完成";
    } else {
      title.textContent = `发现新版本 ${info?.version ?? ""}`;
    }
  };

  const close = () => {
    modal.hidden = true;
  };

  /** 展示新版本信息，进入「等待下载」状态 */
  const showAvailable = (data: UpdateInfo) => {
    info = data;
    version.textContent = `当前版本 ${data.current_version} → ${data.version}`;
    const body = (data.body ?? "").trim();
    notes.textContent = body || "（该版本没有更新说明）";
    notes.hidden = false;
    if (barFill) barFill.style.width = "0%";
    progressText.textContent = "准备下载…";
    setStage("available");
    modal.hidden = false;
  };

  secondaryBtn.addEventListener("click", close);
  closeBtn?.addEventListener("click", close);

  // 下载更新包（不安装）
  downloadBtn.addEventListener("click", () => {
    setStage("downloading");
    progressText.textContent = "正在下载…";
    void invoke("download_update")
      .then(() => {
        if (barFill) barFill.style.width = "100%";
        progressText.textContent = "下载完成，点击「安装并重启」完成更新";
        setStage("ready");
      })
      .catch((err) => {
        console.error(err);
        toast("下载失败，请重试");
        setStage("available");
      });
  });

  // 安装已下载的更新包，随后应用会自动重启
  installBtn.addEventListener("click", () => {
    setStage("installing");
    progressText.textContent = "正在安装…";
    void invoke("install_update").catch((err) => {
      console.error(err);
      toast("安装失败，请重试");
      setStage("ready");
    });
  });

  // 下载进度
  void listen<{ chunk_length: number; content_length: number | null }>(
    "update:progress",
    (e) => {
      const payload = e.payload;
      const total = payload?.content_length ?? 0;
      const done = payload?.chunk_length ?? 0;
      if (barFill) {
        barFill.style.width = total
          ? `${Math.min(100, Math.round((done / total) * 100))}%`
          : "100%";
      }
      progressText.textContent = total
        ? `正在下载 ${Math.round((done / total) * 100)}%（${(done / 1048576).toFixed(1)} / ${(total / 1048576).toFixed(1)} MB）`
        : `正在下载 ${(done / 1048576).toFixed(1)} MB`;
    },
  );

  // 托盘菜单「检查更新」的结果
  void listen<UpdateInfo>("update:available", (e) => showAvailable(e.payload));
  void listen("update:none", () => {
    toast(currentVersion ? `已是最新版本（${currentVersion}）` : "已是最新版本");
  });
  void listen<string>("update:error", (e) => {
    toast(`检查更新失败：${e.payload}`);
    // 网络不通之类的问题，直接把发布页打开，用户可以手动下载
    void openUrl(RELEASES_URL).catch(() => {
      window.open(RELEASES_URL, "_blank");
    });
  });

  // 托盘菜单「关于」：跳到设置里的关于页
  void listen<string>("settings:navigate", (e) => {
    showView(e.payload || "about");
  });

  // 设置页里的「检查更新」按钮
  checkBtn.addEventListener("click", () => {
    checkBtn.disabled = true;
    checkBtn.textContent = "检查中…";
    void invoke<UpdateInfo | null>("check_update")
      .then((info) => {
        if (!info) {
          toast(
            currentVersion
              ? `已是最新版本（${currentVersion}）`
              : "已是最新版本",
          );
          return;
        }
        showAvailable(info);
      })
      .catch((err) => {
        console.error(err);
        toast("检查更新失败，请稍后再试");
      })
      .finally(() => {
        checkBtn.disabled = false;
        checkBtn.textContent = checkText;
      });
  });
}

async function loadAppInfo() {
  try {
    const info = await invoke<Record<string, string>>("get_app_info");
    const version = info.version ?? "—";
    currentVersion = version;
    const side = document.getElementById("version-side");
    if (side) side.textContent = version;
    document.title = "设置";
  } catch {
    /* 忽略读取错误 */
  }
}

/* ------------------------------------------------------------ 保存 */

async function save(patch: Record<string, string>) {
  try {
    await invoke("set_settings", { settings: patch });
    Object.assign(settings, patch);
  } catch {
    /* 忽略保存错误 */
  }
}

async function load() {
  try {
    settings = await invoke<Record<string, string>>("get_settings");
  } catch {
    settings = {};
  }

  applyTheme(settings.theme ?? "system");
  markSegmented($("#theme-group"), settings.theme ?? "system");
  $<HTMLInputElement>("#board-color").value = settings.boardColor || "#ffffff";
  $<HTMLInputElement>("#save-dir").value = settings.saveDir || "";

  syncStyleForm();
  renderShortcuts();
}

initNav();
// 支持 #general / #shortcuts / #styles / #about 直接定位到某个设置页
const initialView = location.hash.replace("#", "");
if (initialView) showView(initialView);
initTheme();
initStyleForm();
initBoardColor();
initSaveDir();
initShortcuts();
initActions();
initLinks();
void load();
void loadAppInfo();

// 主题变化（例如从别处切换）时同步界面
void listen<string>("theme:changed", (e) => {
  const theme = e.payload || "system";
  applyTheme(theme);
  markSegmented($("#theme-group"), theme);
});
