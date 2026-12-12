import { Channel, invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import type { Frame, Host, Subscription } from "./host";

type Packet = { frame: Frame } | { error: unknown } | null;

// Ask for one frame at a time so a slow render cannot grow the IPC queue.
async function* subscribe(subscription: Subscription, signal: AbortSignal) {
  if (signal.aborted) return;
  const channel = new Channel<Packet>();
  const id = await invoke<string>("subscribe", { subscription, channel });
  let receive: (packet: Packet) => void = () => {};
  const stop = () => receive(null);
  signal.addEventListener("abort", stop);
  try {
    while (!signal.aborted) {
      const pending = new Promise<Packet>((resolve) => {
        receive = resolve;
        channel.onmessage = resolve;
      });
      await invoke("advance", { id });
      const packet = await pending;
      if (!packet || signal.aborted) return;
      if ("error" in packet) throw packet.error;
      yield packet.frame;
    }
  } finally {
    signal.removeEventListener("abort", stop);
    await invoke("cancel", { id });
  }
}
export function desktopHost(): Host {
  return {
    call: (command) => invoke("call", { command }),
    evaluate: (input) => invoke("evaluate", { input }),
    openSignIn: ({ id }) => invoke("open_sign_in", { attempt: id }),
    oauthStatus: () => invoke("oauth_status"),
    resetOAuthClient: () => invoke("reset_oauth_client"),
    pickFile: (file) => invoke("pick_file", { file }),
    subscribe,
    async onCloseRequest(prevent) {
      const current = getCurrentWindow();
      if (current.label !== "main") return () => {};
      return current.onCloseRequested((event) => {
        if (prevent()) event.preventDefault();
      });
    },
    async closeWindow() {
      const current = getCurrentWindow();
      if (current.label === "main") await current.destroy();
    },
  };
}
export { desktopHost as createHost };
