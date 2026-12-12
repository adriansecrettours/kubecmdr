import type { Command, Host, Reply, ResultOf, Subscription } from "./host";

export async function request<T extends Reply["type"]>(host: Host, command: Command, type: T) {
  const reply = await host.call(command);
  if (reply.type !== type) throw new Error("Unexpected host response.");
  return reply as ResultOf<T>;
}

export function message(error: unknown) {
  if (error && typeof error === "object" && "message" in error && typeof error.message === "string") {
    const operation =
      "operation" in error && typeof error.operation === "string" ? error.operation + " · " : "";
    return operation + error.message;
  }
  return "Request failed. Check your connection and try again.";
}

export async function* payloads(host: Host, request: Subscription, signal: AbortSignal) {
  const view = request.type !== "podLogs" ? request.view : request.object.view;
  let last = 0;
  for await (const frame of host.subscribe(request, signal)) {
    if (signal.aborted) return;
    if (frame.generation !== view.generation || frame.sequence <= last) continue;
    last = frame.sequence;
    const payload = frame.payload;
    if (payload.type === "change" && payload.change.generation !== view.generation) continue;
    yield payload;
    if (payload.type === "end") return;
  }
}
