import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

/** 可用更新的信息 */
interface UpdateInfo {
  version: string;
  current_version: string;
  body: string | null;
}

const title = document.getElementById("upd-title") as HTMLElement;
const version = document.getElementById("upd-version") as HTMLElement;
const notes = document.getElementById("upd-notes") as HTMLElement;
const progress = document.getElementById("upd-progress") as HTMLElement;
const barFill = document.getElementById("upd-bar-fill") as HTMLElement;
const progressText = document.getElementById("upd-progress-text") as HTMLElement;
const secondaryBtn = document.getElementById("upd-secondary") as HTMLButtonElement;
const downloadBtn = document.getElementById("upd-download") as HTMLButtonElement;
const installBtn = document.getElementById("upd-install") as HTMLButtonElement;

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

/** 展示新版本信息，进入「等待下载」状态 */
const showAvailable = (data: UpdateInfo) => {
  info = data;
  version.textContent = `当前版本 ${data.current_version} → ${data.version}`;
  const body = (data.body ?? "").trim();
  notes.textContent = body || "（该版本没有更新说明）";
  notes.hidden = false;
  barFill.style.width = "0%";
  progressText.textContent = "准备下载…";
  setStage("available");
};

secondaryBtn.addEventListener("click", () => window.close());

// 下载更新包（不安装）
downloadBtn.addEventListener("click", () => {
  setStage("downloading");
  progressText.textContent = "正在下载…";
  void invoke("download_update")
    .then(() => {
      barFill.style.width = "100%";
      progressText.textContent = "下载完成，点击「安装并重启」完成更新";
      setStage("ready");
    })
    .catch((err) => {
      console.error(err);
      progressText.textContent = "下载失败，请重试";
      setStage("available");
    });
});

// 安装已下载的更新包，随后应用会自动重启
installBtn.addEventListener("click", () => {
  setStage("installing");
  progressText.textContent = "正在安装…";
  void invoke("install_update").catch((err) => {
    console.error(err);
    progressText.textContent = "安装失败，请重试";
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
    barFill.style.width = total
      ? `${Math.min(100, Math.round((done / total) * 100))}%`
      : "100%";
    progressText.textContent = total
      ? `正在下载 ${Math.round((done / total) * 100)}%（${(done / 1048576).toFixed(1)} / ${(total / 1048576).toFixed(1)} MB）`
      : `正在下载 ${(done / 1048576).toFixed(1)} MB`;
  },
);

// 窗口加载完成后取回要展示的版本信息
void invoke<UpdateInfo | null>("get_update_info")
  .then((data) => {
    if (data) showAvailable(data);
  })
  .catch((err) => console.error(err));
