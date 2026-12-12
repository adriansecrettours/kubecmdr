# kubecmdr

kubecmdr is a read-only Kubernetes explorer. Inspect workloads, events, YAML and Pod logs in a standalone Mac app, a browser on your Mac or a privately hosted browser session. No cluster connection starts until you choose one.

| Mode | Where credentials stay | Start here |
| --- | --- | --- |
| Mac app | Native app on Apple Silicon | [Build the app](#build-the-mac-app) |
| Local browser | Loopback server on your Mac | [Open a private launch link](docs/guides/local-web.md) |
| Hosted browser | Linux server with individual Google sessions for GKE | [Configure private HTTPS access](docs/guides/hosted.md) |

See the [acceptance record](docs/guides/acceptance.md) for what has been tested. Live Google and GKE verification remains blocked.

## Build the Mac app

Use macOS 13 or later with Apple Command Line Tools, stable Rust and Cargo, Node.js LTS and npm. From the repository root, install the locked JavaScript dependencies and build the bundle.

```sh
npm ci
npm run tauri build -- --bundles app
```

Open `target/release/bundle/macos/kubecmdr.app` in Finder. This is an ad hoc signed local build without notarization. The app embeds the desktop UI and runs independently of the web server, WASM, Node, kubectl and gcloud.

## Connect

Choose **Add cluster**. Pick a trusted kubeconfig or select a context from `~/.kube/config`. Use a static bearer token or a client certificate with verified HTTPS. Executable credential plugins are unsupported.

For GKE, choose a local authorized-user ADC file or import a Google Desktop OAuth client JSON file and sign in through your default browser. Follow the [Google setup guide](docs/guides/google.md). Keep credential files outside this repository. Missing Google configuration leaves kubeconfig available.

## Switch and manage clusters

Open the cluster name in the top bar to switch to a saved cluster or trusted kubeconfig context. **Save current cluster** gives this connection a display name. **Add cluster** opens the connection choices and offers to save a new entry after you connect. **Disconnect** returns to Connections.

Use **Manage clusters** to rename or remove saved entries without interrupting the current view. You can also change the saved context within the same trusted kubeconfig. Select the updated entry to switch to it. To change a GKE target or endpoint, add the new connection and remove the old entry. Removing a saved entry keeps credentials and external files intact.

The Mac app and local browser each keep a separate profile. Hosted GKE entries last only in the current tab until reload, sign-out or session expiry.

## Develop

After `npm ci`, run `npm run tauri dev`. This starts Vite on loopback port 1420 and opens the native development window. The release build runs `npm run build:desktop` automatically to produce `dist/desktop`. No browser assets or WASM tools are required for native Rust tests.

```sh
cargo test --locked -p kubecmdr-desktop
npm test -- --run src/desktop.test.ts src/Connections.test.tsx src/Explorer.test.tsx
npm run typecheck
```

## Build the browser UI

The browser runs the shared Rust resource model as WebAssembly. Both browser modes use the Rust server for authentication, cluster reads and streaming. The server embeds the web assets at build time.

With `npm ci` complete, bootstrap the web tools once from the repository root on Apple Silicon. This installs a separate stable compiler and matching WASM standard library under `target/tools`, leaving Homebrew Rust and your shell profile unchanged. Repeat after `cargo clean`.

```sh
(
  set -e
  mkdir -p target/tools
  cd target/tools
  base=https://static.rust-lang.org/rustup/dist/aarch64-apple-darwin
  curl -fsSLO "$base/rustup-init"
  curl -fsSLO "$base/rustup-init.sha256"
  shasum -a 256 -c rustup-init.sha256
  chmod +x rustup-init
  RUSTUP_HOME="$PWD/rustup" CARGO_HOME="$PWD/cargo" RUSTUP_INIT_SKIP_PATH_CHECK=yes \
    ./rustup-init -y --no-modify-path --profile minimal --default-toolchain 1.100.1 --target wasm32-unknown-unknown
)
cargo install wasm-bindgen-cli --version '=0.2.130' --locked --root target/tools --bin wasm-bindgen
```

Build and test from the root. The web build prefers those local tools and otherwise uses Cargo with the WASM target and the same CLI version on PATH. It generates bindings in `crates/wasm/pkg` before bundling `dist/web`. Run the build before the full JavaScript suite so parity tests load the current module.

```sh
cargo test --locked -p kubecmdr-model --test parity
npm run build:web
npm test -- --run
```

## Run in a local browser

After building the browser UI on your Mac, run

```sh
cargo build --locked --release -p kubecmdr-server
target/release/kubecmdr-server local
```

Open the full terminal link within 60 seconds. Keep it private because it grants access to the server's local profile. Press Enter for a fresh link for each tab or reload. Stop the server with Ctrl-C. The [local browser guide](docs/guides/local-web.md) covers trusted kubeconfig, ADC and Google Desktop client options.

## Host for a team

Build the Linux image with `docker build -t kubecmdr:test .`. The image builds its own web assets and runs `kubecmdr-server hosted --config /etc/kubecmdr/hosted.toml`. Configure a Web OAuth client, a mounted client secret, explicit allowlists and a private HTTPS proxy using the [hosted guide](docs/guides/hosted.md). Run one replica. Open the configured HTTPS origin and sign in with an allowed Google account. Hosted mode supports GKE only.

## Verify the three builds

Use the [web toolchain](#build-the-browser-ui) on Apple Silicon, Node 24.2 or newer, OpenSSL 3 or newer and a running Linux Docker engine. From the repository root run

```sh
npm ci
npm run verify
```

This runs the automated checks with synthetic data, rebuilds both frontends, the Mac app and the server, and replaces the local `kubecmdr:test` image. It exits successfully when all automated checks pass. A failure or blocked automated check returns a nonzero exit code. Record interactive checks and authorized live tests separately in the [acceptance record](docs/guides/acceptance.md). A successful automated run alone leaves `liveGke` blocked and `releaseVerified` false.
