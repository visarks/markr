import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

const el = document.getElementById("toast");
const msg = document.getElementById("toast-msg");

/** 提示显示多久（毫秒） */
const DURATION = 2600;

let timer = 0;

/** 显示一条提示，并开始倒计时 */
function show(text: string) {
  if (msg) msg.textContent = text;
  window.clearTimeout(timer);
  el?.classList.add("show");
  timer = window.setTimeout(() => {
    el?.classList.remove("show");
    window.setTimeout(() => {
      void invoke("close_toast").catch(() => window.close());
    }, 220);
  }, DURATION);
}

void invoke<string | null>("get_toast_msg")
  .then((text) => {
    show(text ?? "");
  })
  .catch(() => window.close());

// 窗口已存在时再次提示：重新取内容并重置倒计时
void listen("toast:show", () => {
  void invoke<string | null>("get_toast_msg")
    .then((text) => show(text ?? ""))
    .catch(() => undefined);
});
