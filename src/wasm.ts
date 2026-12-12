import type { Host } from "./host";
// @ts-ignore Bindings and declarations are generated only for web builds.
import init, { evaluate } from "../crates/wasm/pkg/kubecmdr_wasm.js";

export async function loadModel(
  bytes?: Uint8Array<ArrayBuffer>,
): Promise<Host["evaluate"]> {
  await init(bytes ? { module_or_path: bytes } : undefined);
  return async (input) => evaluate(input);
}
