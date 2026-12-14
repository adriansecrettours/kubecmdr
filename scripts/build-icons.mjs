import { execFileSync } from "node:child_process";
import {
  copyFileSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

// Keep the bare web mark and the inset desktop tile on the same artwork.
const root = fileURLToPath(new URL("../", import.meta.url));
const mark = readFileSync(join(root, "src/port-side.svg"), "utf8");
const artwork = mark.slice(mark.indexOf(">") + 1, mark.lastIndexOf("</svg>"));
const dir = mkdtempSync(join(tmpdir(), "kubecmdr-icons-"));
try {
  const tile = join(dir, "tile.svg");
  writeFileSync(
    tile,
    `<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 120 120">
    <linearGradient id="tile" x1="0.22" y1="0" x2="0.78" y2="1">
      <stop stop-color="#fff6df"/><stop offset="1" stop-color="#ffbd97"/>
    </linearGradient>
    <rect x="10" y="10" width="100" height="100" rx="24" fill="url(#tile)"/>
    <g transform="translate(21.5 21.5) scale(.77)">${artwork}</g>
  </svg>`,
  );
  execFileSync(join(root, "node_modules/.bin/tauri"), [
    "icon",
    tile,
    "-o",
    dir,
  ]);
  for (const name of ["icon.png", "icon.icns", "icon.ico"]) {
    copyFileSync(join(dir, name), join(root, "src-tauri/icons", name));
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}
