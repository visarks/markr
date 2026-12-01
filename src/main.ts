import { invoke } from "@tauri-apps/api/core";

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

interface Settings {
  color: string;
  width: number;
  fill: string | null;
  fontSize: number;
  fontColor: string;
}

const $ = <T extends HTMLElement>(sel: string): T =>
  document.querySelector(sel) as T;

let settings: Settings = {
  color: "#ff3b30",
  width: 4,
  fill: null,
  fontSize: 22,
  fontColor: "#ff3b30",
};

async function save() {
  try {
    await invoke("set_settings", {
      settings: {
        color: settings.color,
        width: String(settings.width),
        fill: settings.fill ?? "",
        fontSize: String(settings.fontSize),
        fontColor: settings.fontColor,
      },
    });
  } catch {
    /* 忽略保存错误 */
  }
}

function renderSwatches() {
  const box = $("#swatches");
  box.replaceChildren();
  for (const c of PALETTE) {
    const b = document.createElement("button");
    b.className = "swatch" + (c === settings.color ? " active" : "");
    b.style.background = c;
    b.addEventListener("click", () => {
      settings.color = c;
      ($("#color") as HTMLInputElement).value = c;
      renderSwatches();
      void save();
    });
    box.appendChild(b);
  }
}

function syncForm() {
  ($("#color") as HTMLInputElement).value = settings.color;
  ($("#width") as HTMLInputElement).value = String(settings.width);
  ($("#width-val") as HTMLElement).textContent = String(settings.width);
  ($("#fill") as HTMLInputElement).value = settings.fill ?? settings.color;
  ($("#fill-toggle") as HTMLInputElement).checked = !!settings.fill;
  ($("#font-size") as HTMLInputElement).value = String(settings.fontSize);
  ($("#font-val") as HTMLElement).textContent = String(settings.fontSize);
  ($("#font-color") as HTMLInputElement).value = settings.fontColor;
  renderSwatches();
}

async function load() {
  try {
    const saved = await invoke<Record<string, string>>("get_settings");
    settings = {
      color: saved.color || settings.color,
      width: Number(saved.width || settings.width),
      fill: saved.fill ? saved.fill : null,
      fontSize: Number(saved.fontSize || settings.fontSize),
      fontColor: saved.fontColor || settings.fontColor,
    };
  } catch {
    /* 忽略读取错误 */
  }
  syncForm();
}

function bind() {
  $("#start").addEventListener("click", () => {
    void invoke("open_overlay");
  });

  $("#quit").addEventListener("click", () => {
    void invoke("quit_app");
  });

  ($("#color") as HTMLInputElement).addEventListener("input", (e) => {
    settings.color = (e.target as HTMLInputElement).value;
    renderSwatches();
    void save();
  });

  ($("#width") as HTMLInputElement).addEventListener("input", (e) => {
    settings.width = Number((e.target as HTMLInputElement).value);
    $("#width-val").textContent = String(settings.width);
    void save();
  });

  ($("#fill-toggle") as HTMLInputElement).addEventListener("change", (e) => {
    const checked = (e.target as HTMLInputElement).checked;
    settings.fill = checked ? settings.fill ?? settings.color : null;
    void save();
  });

  ($("#fill") as HTMLInputElement).addEventListener("input", (e) => {
    settings.fill = (e.target as HTMLInputElement).value;
    ($("#fill-toggle") as HTMLInputElement).checked = true;
    void save();
  });

  ($("#font-size") as HTMLInputElement).addEventListener("input", (e) => {
    settings.fontSize = Number((e.target as HTMLInputElement).value);
    $("#font-val").textContent = String(settings.fontSize);
    void save();
  });

  ($("#font-color") as HTMLInputElement).addEventListener("input", (e) => {
    settings.fontColor = (e.target as HTMLInputElement).value;
    void save();
  });
}

bind();
void load();

// 窗口加载完成后把面板叫到前台，避免被其它窗口挡住
void invoke("show_panel").catch(() => undefined);
