import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import http from "node:http";
import https from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";

const read = (path) => readFileSync(path, "utf8");
const docker = (...args) =>
  execFileSync("docker", args, { encoding: "utf8", timeout: 60000 }).trim();
const host = "kubecmdr.example.org";
const origin = "https://" + host;
const loopback = "127.0.0.1";

function certificate(dir) {
  const proxy = join(dir, "proxy");
  mkdirSync(proxy);
  execFileSync(
    "openssl",
    [
      "req",
      "-newkey",
      "rsa:2048",
      "-nodes",
      "-x509",
      "-days",
      "1",
      "-subj",
      "/CN=" + host,
      "-addext",
      "subjectAltName=DNS:" + host + ",IP:127.0.0.1",
      "-addext",
      "basicConstraints=CA:FALSE",
      "-keyout",
      "key.pem",
      "-out",
      "cert.pem",
    ],
    { cwd: proxy, stdio: "ignore" },
  );
  return proxy;
}

async function checkImage(image, stream) {
  const [info] = JSON.parse(docker("image", "inspect", image));
  assert.equal(info.Os, "linux");
  assert.equal(info.Config.User, "65532:65532");
  assert.deepEqual(info.Config.Entrypoint, [
    "/kubecmdr-server",
    "hosted",
    "--config",
    "/etc/kubecmdr/hosted.toml",
  ]);
  const dir = mkdtempSync(join(tmpdir(), "kubecmdr-"));
  const ids = [];
  function create(...args) {
    const id = docker("create", "--cap-drop=ALL", ...args);
    ids.push(id);
    return id;
  }
  try {
    const secret = join(dir, "client-secret");
    const settings = join(dir, "hosted.toml");
    writeFileSync(secret, randomUUID());
    chmodSync(secret, 0o644);
    const config = read("deploy/hosted.example.toml").replace(
      "10.0.0.10",
      loopback,
    );
    function release(extra) {
      const id = create(
        "--network=none",
        "--read-only",
        "--volume",
        "/etc/kubecmdr",
        "--volume",
        "/run/secrets/google",
        info.Id,
      );
      writeFileSync(settings, config + extra);
      chmodSync(settings, 0o644);
      docker("cp", settings, id + ":/etc/kubecmdr/hosted.toml");
      docker("cp", secret, id + ":/run/secrets/google/client-secret");
      docker("start", id);
      return id;
    }
    const invalid = release('\nissuer = "https://issuer.invalid"\n');
    assert.equal(docker("wait", invalid), "1");
    const server = release("");
    // Share only the isolated loopback network. No host mounts or published ports.
    const tester = create(
      "--network=container:" + server,
      "--workdir=/tmp",
      "node:24-trixie-slim",
      "node",
      "check-image.mjs",
      "--proxy",
    );
    const proxy = certificate(dir);
    copyFileSync(import.meta.filename, join(proxy, "check-image.mjs"));

    // The test runner may use a different UID. Only the private temp directory
    // and isolated disposable container hold this one-use certificate and key.
    for (const file of ["key.pem", "cert.pem", "check-image.mjs"])
      chmodSync(join(proxy, file), 0o644);
    docker("cp", proxy + "/.", tester + ":/tmp/");
    docker("start", tester);
    const status = docker("wait", tester);
    console.log(docker("logs", tester));
    assert.equal(status, "0");
    if (stream) await checkHostedStream(proxy);
  } finally {
    rmSync(dir, { recursive: true, force: true });
    if (ids.length) docker("rm", "-fv", ...ids.reverse());
  }
}

async function listen(server) {
  server.listen(0, loopback);
  await once(server, "listening");
  return server.address().port;
}

async function testProxy(dir, upstreamPort, streamCheck) {
  const cert = read(join(dir, "cert.pem"));
  const proxy = https.createServer(
    { key: read(join(dir, "key.pem")), cert },
    (req, res) => {
      const upstream = http.request(
        {
          hostname: loopback,
          port: upstreamPort,
          method: req.method,
          path: req.url,
          headers: { ...req.headers, "x-forwarded-proto": "https" },
        },
        (reply) => {
          res.writeHead(reply.statusCode, reply.headers);
          reply.pipe(res);
        },
      );
      upstream.on("error", () => res.writeHead(502).end());
      req.pipe(upstream);
    },
  );
  const port = await listen(proxy);
  async function request(
    path,
    status = 200,
    method = "GET",
    headers = {},
    body,
  ) {
    const req = https.request({
      hostname: loopback,
      port,
      servername: host,
      signal: AbortSignal.timeout(30000),
      ca: cert,
      path,
      method,
      headers: { host, origin, ...headers },
    });
    req.end(JSON.stringify(body));
    const [res] = await once(req, "response");
    assert.equal(res.statusCode, status, path.split("?")[0]);
    if (status !== 200) res.resume();
    return res;
  }
  async function bytes(res) {
    const chunks = [];
    for await (const chunk of res) chunks.push(chunk);
    return Buffer.concat(chunks);
  }
  try {
    if (streamCheck) return await streamCheck(request, bytes);
    const page = await request("/");
    assert.equal(page.headers["content-type"], "text/html; charset=utf-8");
    const html = String(await bytes(page));
    const script = await request(html.match(/src="(\/assets\/[^"]+\.js)"/)[1]);
    assert.equal(script.headers["content-type"], "text/javascript");
    const js = String(await bytes(script));
    const css = await request(html.match(/href="(\/assets\/[^"]+\.css)"/)[1]);
    assert.equal(css.headers["content-type"], "text/css");
    assert.ok((await bytes(css)).length);
    const wasm = await request(js.match(/\/assets\/[\w.-]+\.wasm/)[0]);
    assert.equal(wasm.headers["content-type"], "application/wasm");
    await WebAssembly.compile(await bytes(wasm));
    assert.equal(
      JSON.parse(await bytes(await request("/api/v1/mode"))),
      "hosted",
    );
    await request("/oauth/start", 403, "POST", {
      origin: "https://other.invalid",
    });
    const start = await request("/oauth/start", 200, "POST");
    assert.match(start.headers["set-cookie"][0], /^__Host-kubecmdr=/);
    const url = new URL(JSON.parse(await bytes(start)).url);
    assert.equal(url.origin, "https://accounts.google.com");
    assert.equal(
      url.searchParams.get("redirect_uri"),
      origin + "/oauth/callback",
    );
    const cookie = "__Host-kubecmdr=" + randomBytes(32).toString("hex");
    await request("/api/v1/session", 401, "POST", { cookie });
    await request("/api/v1/subscribe", 401, "POST", { cookie });
    console.log(
      "Release HTTPS assets, Google authorization start and synthetic session rejection passed.",
    );
  } finally {
    proxy.close();
    proxy.closeAllConnections();
  }
}

async function checkHostedStream(dir, workspace = false) {
  const cert = read(join(dir, "cert.pem"));
  const { changes } = JSON.parse(read("fixtures/parity.json"));
  const [snapshot, upsert, deleted] = changes;
  // Synthetic Kubernetes discovery, reads and watch. Every browser request goes to Axum.
  const cluster = https.createServer(
    { key: read(join(dir, "key.pem")), cert },
    (req, res) => {
      assert.equal(req.method, "GET");
      assert.equal(req.headers.authorization, "Bearer synthetic");
      const { pathname, searchParams } = new URL(req.url, origin);
      res.setHeader("Content-Type", "application/json");
      if (pathname === "/api/v1")
        return res.end(read("fixtures/cluster/core.json"));
      if (pathname === "/apis") return res.end('{"groups":[]}');
      if (pathname === "/api/v1/namespaces/prod/secrets/api") {
        return res.end(
          JSON.stringify({
            apiVersion: "v1",
            kind: "Secret",
            metadata: {
              namespace: "prod",
              name: "api",
              uid: "old",
              resourceVersion: "7",
            },
            data: { binary: "/w==", token: "U0VOVElORUw=" },
          }),
        );
      }
      assert.equal(pathname, "/api/v1/pods");
      if (!searchParams.has("watch")) {
        return res.end(
          JSON.stringify({
            metadata: { resourceVersion: snapshot.resourceVersion },
            items: snapshot.objects,
          }),
        );
      }
      assert.equal(
        searchParams.get("resourceVersion"),
        snapshot.resourceVersion,
      );
      res.write(
        JSON.stringify({ type: "ADDED", object: upsert.object }) + "\n",
      );
      const { name, uid, namespace, resourceVersion } = deleted;
      res.write(
        JSON.stringify({
          type: "DELETED",
          object: { metadata: { name, uid, namespace, resourceVersion } },
        }) + "\n",
      );
      // Stay open until the user signs out. A buffering proxy will time out.
    },
  );
  const clusterPort = await listen(cluster);
  const child = spawn(
    "cargo",
    [
      "test",
      "--locked",
      ...(workspace ? ["--workspace"] : ["-p", "kubecmdr-server"]),
      "--lib",
      "image::hosted_stream",
      "--",
      "--exact",
      "--ignored",
      "--nocapture",
    ],
    {
      stdio: ["pipe", "pipe", "inherit"],
      env: {
        ...process.env,
        TEST_CLUSTER_PORT: String(clusterPort),
        TEST_CLUSTER_CERT: cert,
      },
    },
  );
  const done = once(child, "close");
  try {
    let tested = false;
    for await (const line of createInterface({ input: child.stdout })) {
      const match = line.match(/HOSTED_PORT=(\d+)/);
      if (!match) continue;
      await testProxy(dir, Number(match[1]), (request, bytes) =>
        verifySubscription(request, bytes, changes),
      );
      tested = true;
      child.stdin.end();
    }
    assert.ok(tested, "Rust hosted stream test did not start");
  } finally {
    child.stdin.end();
    cluster.close();
    cluster.closeAllConnections();
    const [code] = await done;
    assert.equal(code, 0);
  }
  console.log(
    "Authenticated hosted HTTPS subscription, Secret reveal, cross-user denial, Pod changes and logout passed.",
  );
}

async function verifySubscription(request, bytes, changes) {
  const [snapshot] = changes;
  const json = async (response) => JSON.parse(await bytes(await response));
  const cookie = (res) => res.headers["set-cookie"][0].split(";")[0];
  async function login(who) {
    const start = await request("/oauth/start", 200, "POST");
    const params = new URL((await json(start)).url).searchParams;
    const query = new URLSearchParams({
      state: params.get("state"),
      code: who + "." + params.get("nonce"),
    });
    const session = cookie(
      await request("/oauth/callback?" + query, 303, "GET", {
        cookie: cookie(start),
      }),
    );
    const { tab, csrf } = await json(
      request("/api/v1/session", 200, "POST", { cookie: session }),
    );
    const headers = {
      cookie: session,
      "x-kubecmdr-tab": tab,
      "x-kubecmdr-csrf": csrf,
      "content-type": "application/json",
    };
    const call = (body) =>
      json(request("/api/v1/call", 200, "POST", headers, body));
    const { accounts } = await call({ type: "sources" });
    assert.equal(accounts[0].label, who + "@example.org");
    return { call, headers, account: accounts[0].id };
  }
  const alice = await login("alice");
  const bob = await login("bob");
  const { connection } = await alice.call({
    type: "connect",
    selection: {
      type: "google",
      account: alice.account,
      project: "allowed",
      location: "zone",
      cluster: "demo",
      endpoint: "dns",
    },
  });
  const { kinds } = await alice.call({ type: "kinds", connection });
  const reveal = {
    type: "revealSecret",
    key: "binary",
    resourceVersion: "7",
    object: {
      name: "api",
      namespace: "prod",
      uid: "old",
      view: {
        connection,
        resource: kinds.find((k) => k.kind === "Secret").id,
        namespace: "prod",
        generation: 1,
      },
    },
  };
  const denied = await request(
    "/api/v1/call",
    403,
    "POST",
    bob.headers,
    reveal,
  );
  assert.equal(denied.headers["cache-control"], "no-store");
  const reply = await request(
    "/api/v1/call",
    200,
    "POST",
    alice.headers,
    reveal,
  );
  assert.equal(reply.headers["cache-control"], "no-store");
  assert.deepEqual(await json(reply), {
    type: "secretValue",
    value: "/w==",
    encoding: "base64",
  });
  const resource = kinds.find((k) => k.kind === "Pod").id;
  const body = {
    type: "view",
    view: {
      connection,
      resource,
      namespace: null,
      generation: snapshot.generation,
    },
  };
  const subscribe = (user, status) =>
    request("/api/v1/subscribe", status, "POST", user.headers, body);
  const watch = await subscribe(alice, 200);
  assert.equal(watch.headers["content-type"], "application/x-ndjson");
  assert.equal(watch.headers["x-accel-buffering"], "no");
  const events = [];
  let expired = false;
  for await (const line of createInterface({ input: watch })) {
    const frame = JSON.parse(line);
    if (frame.expired) {
      expired = true;
      continue;
    }
    if (frame.payload.type !== "change") continue;
    events.push(frame.payload.change);
    if (events.length === 1) await subscribe(bob, 403);
    if (events.length === changes.length) await alice.call({ type: "logout" });
  }
  assert.deepEqual(events, changes);
  assert.equal(expired, true);
}
if (process.argv[2] === "--proxy") await testProxy(".", 8080);
else if (process.argv[2] === "--image-only")
  await checkImage(process.argv[3], false);
else if (process.argv[2] === "--stream-only") {
  const dir = mkdtempSync(join(tmpdir(), "kubecmdr-stream-"));
  try {
    await checkHostedStream(
      certificate(dir),
      process.argv.includes("--workspace"),
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
} else await checkImage(process.argv[2] ?? "kubecmdr:test", true);
