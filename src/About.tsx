import xtermLicense from "@xterm/xterm/LICENSE?raw";
import fitLicense from "@xterm/addon-fit/LICENSE?raw";
import { X } from "lucide-react";
import license from "../LICENSE?raw";
import { version } from "../package.json";

export function Logo() {
  return (
    <svg viewBox="0 0 32 34" aria-hidden="true">
      <path fill="#568bff" d="M16 1 30 9 16 17 2 9Z" />
      <path fill="#285de5" d="M2 11 15 18.5V33L2 25.5Z" />
      <path fill="#1038ac" d="M30 11 17 18.5V33L30 25.5Z" />
      <path fill="white" d="m16 6 5 3-5 3-5-3Z" />
    </svg>
  );
}

export function About({ close }: { close?: () => void }) {
  return (
    <div className="about">
      <div className="about-heading">
        <Logo />
        <div>
          <h1 id="about-title">{close ? "About kubecmdr" : "kubecmdr"}</h1>
          <p>Version {version}</p>
          <p>© 2026 Dadasco sp. z o.o.</p>
        </div>
        {close && (
          <button className="plain" aria-label="Close" onClick={close}>
            <X />
          </button>
        )}
      </div>
      <pre tabIndex={0}>
        {license}
        <span>{"\n\n@xterm/xterm 6.0.0\n"}{xtermLicense}</span>
        <span>{"\n@xterm/addon-fit 0.11.0\n"}{fitLicense}</span>
      </pre>
    </div>
  );
}
