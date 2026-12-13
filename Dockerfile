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

FROM workspace AS server
RUN cargo install cargo-auditable --locked --version '=0.7.8'
COPY crates crates
COPY src-tauri src-tauri
COPY --from=web /app/dist/web dist/web
RUN cargo auditable build --locked --release -p kubecmdr-server --bin kubecmdr-server

# Includes CA roots and timezone data. Pin the multi-platform manifest.
FROM gcr.io/distroless/static-debian13:nonroot@sha256:8ce6dd87e9823c5b48dcfb2c8604714ccb351ce59607327bcc4957448da279b5
COPY --from=server /app/target/release/kubecmdr-server /kubecmdr-server
USER 65532:65532
EXPOSE 8080
ENTRYPOINT ["/kubecmdr-server", "hosted", "--config", "/etc/kubecmdr/hosted.toml"]
