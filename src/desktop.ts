import { Channel, invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { displayInfo } from "./volumeInfo";
import type {
  Cleanup,
  Frame,
  Host,
  Subscription,
  VolumeInfo,
  VolumeLauncher,
} from "./host";

type Packet = { frame: Frame } | { error: unknown } | null;

// Ask for one frame at a time so a slow render cannot grow the IPC queue.
async function* subscribe(
  subscription: Subscription,
  signal: AbortSignal,
  prefix = "",
) {
  if (signal.aborted) return;
  const channel = new Channel<Packet>();
  const id = await invoke<string>(prefix + "subscribe", {
    subscription,
    channel,
  });
  let receive: (packet: Packet) => void = () => {};
  const stop = () => receive(null);
  signal.addEventListener("abort", stop);
  try {
    while (!signal.aborted) {
      const pending = new Promise<Packet>((resolve) => {
        receive = resolve;
        channel.onmessage = resolve;
      });
      await invoke(prefix + "advance", { id });
      const packet = await pending;
      if (!packet || signal.aborted) return;
      if ("error" in packet) throw packet.error;
      yield packet.frame;
    }
  } finally {
    signal.removeEventListener("abort", stop);
    await invoke(prefix + "cancel", { id });
  }
}
export function desktopHost(): Host {
  return {
    call: (command) => invoke("call", { command }),
    openVolumeWindow,
    evaluate: (input) => invoke("evaluate", { input }),
    openForward: (connection, { id }) => invoke("open_forward", { connection, id }),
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

async function openVolumeWindow(): Promise<VolumeLauncher> {
  const life = new AbortController();
  const closed = life.signal;
  let finish!: (value?: Cleanup) => void;
  const cleanup = new Promise<Cleanup | undefined>((resolve) => {
    finish = resolve;
  });
  const parent = new Channel<
    { type: "closed" } | { type: "finished"; cleanup: Cleanup | null }
  >();
  parent.onmessage = (event) => {
    if (event.type === "closed") life.abort();
    else finish(event.cleanup ?? undefined);
  };
  const label = await invoke<string>("open_volume", { parent });
  if (closed.aborted) throw new Error("Volume window closed.");
  let sent = false;
  function control(action: string) {
    void invoke("control_volume", { label, action }).catch(() => life.abort());
  }
  return {
    closed,
    cleanup,
    async deliver(ticket, info) {
      if (closed.aborted || sent) throw new Error("Volume window unavailable.");
      sent = true;
      await invoke("deliver_volume", {
        label,
        ticket,
        info: displayInfo(info) ?? null,
      });
    },
    close() {
      life.abort();
      control("close");
    },
    focus() {
      control("focus");
    },
  };
}

export async function receiveVolume(): Promise<{ host: Host; ticket: string }> {
  const { ticket, info } = await invoke<{
    ticket: string;
    info: VolumeInfo | null;
  }>("receive_volume");
  return {
    ticket,
    host: {
      volumeInfo: info ?? undefined,
      async evaluate() {
        throw new Error("Volume access only.");
      },
      call: (command) => invoke("volume_call", { command }),
      subscribe: (request, signal) => subscribe(request, signal, "volume_"),
    },
  };
}
