import ELK, { type ElkNode } from "elkjs/lib/elk.bundled.js";

const elk = new ELK();
self.onmessage = async ({ data }: MessageEvent<ElkNode>) => {
  try {
    self.postMessage(await elk.layout(data));
  } catch {
    self.postMessage(null);
  }
};
