import { once } from "node:events";
function check(ok) {
  if (!ok) throw Error("Relay unavailable");
}
export async function identity(env, role, lab, live = false) {
  const url = new URL(env.ACTIONS_ID_TOKEN_REQUEST_URL);
  check(
    url.protocol === "https:" &&
      url.hostname.endsWith(".actions.githubusercontent.com") &&
      !url.port &&
      !url.username &&
      !url.password &&
      env.ACTIONS_ID_TOKEN_REQUEST_TOKEN,
  );
  url.searchParams.set(
    "audience",
    (live && lab
      ? "urn:kubecmdr:cla:trio-lab:v1:"
      : live
        ? "urn:kubecmdr:cla:coordinate:v1:"
        : lab
          ? "urn:kubecmdr:cla:relay-lab:v1:"
          : "urn:kubecmdr:cla:private-link:v1:") +
      env.GITHUB_RUN_ID +
      ":" +
      role,
  );
  const result = await fetch(url, {
    headers: { Authorization: "Bearer " + env.ACTIONS_ID_TOKEN_REQUEST_TOKEN },
    redirect: "error",
    signal: AbortSignal.timeout(6000),
  });
  check(result.ok);
  const { value } = await result.json();
  check(typeof value === "string" && value.length <= 16384 && value.length > 0);
  return value;
}
export async function connect(role, jwt, lab, live = false) {
  const ws = new WebSocket(
    (lab
      ? "wss://kubecmdr-cla-relay-lab.dadasco.workers.dev/"
      : "wss://kubecmdr-cla-relay.dadasco.workers.dev/") + role,
  );
  const timer = setTimeout(() => ws.close(), 65000);
  const queue = [];
  let waiting,
    ended = false;
  function finish() {
    clearTimeout(timer);
    ended = true;
    waiting?.reject(Error("Closed"));
    waiting = null;
  }
  ws.addEventListener("close", finish);
  ws.addEventListener("error", finish);
  ws.addEventListener("message", ({ data }) => {
    if (
      typeof data !== "string" ||
      data.length > (live && role === "merge" ? 1024 : 151) ||
      queue.length
    ) {
      finish();
      ws.close();
      return;
    }
    if (waiting) {
      waiting.resolve(data);
      waiting = null;
    } else queue.push(data);
  });
  const close = () => {
    finish();
    ws.close();
  };
  function send(text) {
    check(!ended && ws.readyState === 1);
    ws.send(text);
  }
  try {
    await once(ws, "open", { signal: AbortSignal.timeout(6000) });
    send(jwt);
    return {
      send,
      close,
      async read() {
        if (queue.length) return queue.shift();
        check(!ended && !waiting);
        return new Promise((resolve, reject) => {
          waiting = { resolve, reject };
        });
      },
    };
  } catch {
    close();
    throw Error("Unavailable");
  }
}
