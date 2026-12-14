import xtermLicense from "@xterm/xterm/LICENSE?raw";
import fitLicense from "@xterm/addon-fit/LICENSE?raw";
import mark from "./port-side.svg";
import { X } from "lucide-react";
import license from "../LICENSE?raw";
import { version } from "../package.json";

export function Logo() {
  return <img src={mark} alt="" draggable={false} />;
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
