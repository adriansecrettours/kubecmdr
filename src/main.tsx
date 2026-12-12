import { createRoot } from "react-dom/client";
import { createHost } from "#adapter";
import { App } from "./App";
import "./app.css";

const root = createRoot(document.getElementById("root")!);
async function start() {
  try {
    root.render(<App host={await createHost()} />);
  } catch {
    root.render(
      <>
        {import.meta.env.MODE === "desktop" && <header data-tauri-drag-region="" />}
        <main role="alert">
          kubecmdr could not start. Reopen the app or use a fresh server link.
        </main>
      </>,
    );
  }
}
void start();
