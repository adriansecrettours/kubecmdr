FROM node:24-trixie-slim AS npm
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund

FROM rust:1.100.1-trixie AS web
WORKDIR /app
COPY Cargo.toml Cargo.lock ./

RUN rustup target add wasm32-unknown-unknown && cargo install wasm-bindgen-cli --version '=0.2.130' --locked --bin wasm-bindgen
COPY --from=npm /usr/local/ /usr/local/
COPY --from=npm /app/ ./
COPY crates crates
COPY src-tauri src-tauri
COPY scripts scripts
COPY policy/dependencies.json policy/dependencies.json
COPY src src
COPY index.html vite.config.ts tsconfig.json LICENSE ./
RUN npm run build:web

# Build the hosted binary against musl so the runtime needs no shared C libraries.
FROM rust:1.100.1-alpine AS workspace
WORKDIR /app
COPY Cargo.toml Cargo.lock ./

FROM workspace AS server-build
RUN cargo install cargo-auditable --locked --version '=0.7.8'
COPY crates crates
COPY src-tauri src-tauri
COPY --from=web /app/dist/web dist/web
RUN rustc -vV >server-host.txt && cargo auditable build --locked --release -p kubecmdr-server --bin kubecmdr-server --message-format=json-render-diagnostics >server.jsonl

# Verify both compiler traces and the exact WASM bytes embedded in the binary.
FROM web AS server
COPY --from=server-build /app/server.jsonl /app/server-host.txt ./
COPY --from=server-build /app/target/release/kubecmdr-server target/release/kubecmdr-server
RUN node scripts/compiler.mjs server

FROM scratch AS evidence
COPY --from=server /app/target/server-evidence.json /server.json
COPY --from=server /app/target/wasm-evidence.json /wasm.json

FROM gcr.io/distroless/static-debian13:nonroot@sha256:8ce6dd87e9823c5b48dcfb2c8604714ccb351ce59607327bcc4957448da279b5 AS upstream

# Keep the six media-types files in intermediate layers only. A whiteout
# in the final image would still distribute the original package.
FROM workspace AS filtered
COPY --from=upstream / /runtime/
RUN cd /runtime && rm etc/mime.types usr/share/bug/media-types/presubj \
    usr/share/doc/media-types/changelog.gz usr/share/doc/media-types/copyright \
    var/lib/dpkg/status.d/media-types var/lib/dpkg/status.d/media-types.md5sums \
    && rmdir usr/share/bug/media-types usr/share/bug usr/share/doc/media-types

FROM scratch
COPY --from=filtered /runtime/ /
ENV SSL_CERT_FILE=/etc/ssl/certs/ca-certificates.crt
WORKDIR /home/nonroot
COPY --from=server /app/target/release/kubecmdr-server /kubecmdr-server
USER 65532:65532
EXPOSE 8080
ENTRYPOINT ["/kubecmdr-server", "hosted", "--config", "/etc/kubecmdr/hosted.toml"]
