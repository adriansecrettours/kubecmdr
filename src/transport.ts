import type { Command, Host, Reply, ResultOf, Subscription } from "./host";

export async function request<T extends Reply["type"]>(
  host: Host,
  command: Command,
  type: T,
  ...otherTypes: T[]
) {
  const reply = await host.call(command);
  if (reply.type !== type && !otherTypes.some((other) => reply.type === other))
    throw new Error("Unexpected host response.");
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
  // Volume subscriptions carry a private handle. The engine stamps the
  // generation from the inspection that issued it.
  let generation = "handle" in request
    ? undefined
    : ("object" in request ? request.object.view : request.view).generation;
  let last = 0;
  for await (const frame of host.subscribe(request, signal)) {
    if (signal.aborted) return;
    generation ??= frame.generation;
    if (frame.generation !== generation || frame.sequence <= last) continue;
    last = frame.sequence;
    const payload = frame.payload;
    if (payload.type === "change" && payload.change.generation !== generation) continue;
    yield payload;
    if (payload.type === "end") return;
  }
}
