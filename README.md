# kubecmdr

kubecmdr is a read-only Kubernetes explorer for Apple Silicon Macs. You can inspect workloads, events, YAML and Pod logs. No cluster connection starts until you choose one.

## Build the Mac app

Use macOS 13 or later with Apple Command Line Tools, stable Rust and Cargo, Node.js LTS and npm. From the repository root, install the locked JavaScript dependencies and build the bundle.

```sh
npm ci
npm run tauri build -- --bundles app
```

Open `target/release/bundle/macos/kubecmdr.app` in Finder. This is an ad hoc signed local build without notarization. The app embeds the desktop UI and runs independently of the web server, WASM, Node, kubectl and gcloud.

## Connect

Choose **Add cluster**. Pick a trusted kubeconfig or select a context from `~/.kube/config`. Use a static bearer token or a client certificate with verified HTTPS. Executable credential plugins are unsupported.

For GKE, choose a local authorized-user ADC file or import a Google Desktop OAuth client JSON file and sign in through your default browser. Keep credential files outside this repository. Missing Google configuration leaves kubeconfig available.

## Develop

After `npm ci`, run `npm run tauri dev`. This starts Vite on loopback port 1420 and opens the native development window. The release build runs `npm run build:desktop` automatically to produce `dist/desktop`. No browser assets or WASM tools are required for native Rust tests.

```sh
cargo test --locked -p kubecmdr-desktop
npm test -- --run src/desktop.test.ts src/Connections.test.tsx src/Explorer.test.tsx
npm run typecheck
```

## Build the browser UI

The browser uses the same Rust resource model as the Mac app. The standalone web build opens an offline connection screen until served with a web host.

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
