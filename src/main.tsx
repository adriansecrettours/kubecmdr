import { createRoot } from "react-dom/client";
import { isTauri } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { VolumeWindow } from "./VolumeWindow";
import { createHost, receiveVolume } from "#adapter";
import { App } from "./App";
import { About } from "./About";
import "./app.css";

const root = createRoot(document.getElementById("root")!);
async function start() {
  try {
    if (
      import.meta.env.MODE === "desktop" &&
      isTauri() &&
      getCurrentWindow().label === "about"
    ) {
      root.render(<About />);
      return;
    }
    if (
      import.meta.env.MODE === "desktop"
        ? isTauri() && getCurrentWindow().label.startsWith("volume-")
        : location.search === "?volume"
    ) {
      root.render(<VolumeWindow {...await receiveVolume()} />);
      return;
    }
    root.render(<App host={await createHost()} />);
  } catch {
    root.render(
      <>
        {import.meta.env.MODE === "desktop" && (
          <header data-tauri-drag-region="" />
        )}
        <main role="alert">
          kubecmdr could not start. Reopen the app or use a fresh server link.
        </main>
      </>,
    );
  }
}
void start();
