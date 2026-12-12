import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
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

function checkImage(image) {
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
      "node:24-bookworm-slim",
      "node",
      "check-image.mjs",
      "--proxy",
    );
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
        "subjectAltName=DNS:" + host,
        "-keyout",
        "key.pem",
        "-out",
        "cert.pem",
      ],
      { cwd: proxy, stdio: "ignore" },
    );
    copyFileSync(import.meta.filename, join(proxy, "check-image.mjs"));
    copyFileSync("fixtures/parity.json", join(proxy, "parity.json"));
    // The test runner may use a different UID. Only the private temp directory
    // and isolated disposable container hold this one-use certificate and key.
    for (const file of [
      "key.pem",
      "cert.pem",
      "check-image.mjs",
      "parity.json",
    ])
      chmodSync(join(proxy, file), 0o644);
    docker("cp", proxy + "/.", tester + ":/tmp/");
    docker("start", tester);
    const status = docker("wait", tester);
    console.log(docker("logs", tester));
    assert.equal(status, "0");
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

async function testProxy() {
  const cert = read("cert.pem");
  const { changes } = JSON.parse(read("parity.json"));
  // Separate synthetic upstream. The production binary only speaks to Google.
  const ticket = "__Host-kubecmdr=" + randomBytes(32).toString("hex");
  let finish;
  const fixture = http.createServer((req, res) => {
    if (req.url === "/fixture/login") {
      res.setHeader("Set-Cookie", ticket + "; Secure; HttpOnly; Path=/");
      return res.end();
    }
    if (req.url !== "/fixture/watch" || req.headers.cookie !== ticket)
      return res.writeHead(401).end();
    res.writeHead(200, { "content-type": "application/x-ndjson" });
    const line = (change) => JSON.stringify(change) + "\n";
    res.write(line(changes[0]));
    // Hold the rest until the downstream reader actually sees the first event.
    finish = () => res.end(changes.slice(1).map(line).join(""));
  });
  const fixtures = await listen(fixture);
  const proxy = https.createServer(
    { key: read("key.pem"), cert },
    (req, res) => {
      const upstream = http.request(
        {
          hostname: loopback,
          port: req.url.startsWith("/fixture/") ? fixtures : 8080,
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
  async function request(path, status = 200, method = "GET", headers = {}) {
    const req = https.request({
      hostname: loopback,
      port,
      servername: host,
      ca: cert,
      path,
      method,
      headers: { host, origin, ...headers },
    });
    req.end();
    const [res] = await once(req, "response");
    assert.equal(res.statusCode, status, path);
    return res;
  }
  async function bytes(res) {
    const chunks = [];
    for await (const chunk of res) chunks.push(chunk);
    return Buffer.concat(chunks);
  }
  try {
    const html = String(await bytes(await request("/")));
    const js = String(
      await bytes(await request(html.match(/src="(\/assets\/[^"]+\.js)"/)[1])),
    );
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
    const login = await request("/fixture/login");
    const cookie = login.headers["set-cookie"][0].split(";")[0];
    await request("/api/v1/session", 401, "POST", { cookie });
    await request("/api/v1/subscribe", 401, "POST", { cookie });
    await request("/fixture/watch", 401);
    const watch = await request("/fixture/watch", 200, "GET", { cookie });
    const events = [];
    for await (const line of createInterface({ input: watch })) {
      events.push(JSON.parse(line));
      if (events.length === 1) finish();
    }
    assert.deepEqual(events, changes);
    console.log(
      "Hosted HTTPS assets, Google authorization start, synthetic session rejection and streamed proxy fixtures passed.",
    );
  } finally {
    for (const server of [proxy, fixture]) {
      server.close();
      server.closeAllConnections();
    }
  }
}

if (process.argv[2] === "--proxy") await testProxy();
else checkImage(process.argv[2] ?? "kubecmdr:test");
