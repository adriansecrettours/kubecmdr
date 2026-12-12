FROM node:24-bookworm-slim AS npm
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund

FROM rust:1.100.1-bookworm AS workspace
WORKDIR /app
COPY Cargo.toml Cargo.lock ./

FROM workspace AS web
RUN rustup target add wasm32-unknown-unknown && cargo install wasm-bindgen-cli --version '=0.2.130' --locked --bin wasm-bindgen
COPY --from=npm /usr/local/ /usr/local/
COPY --from=npm /app/ ./
COPY crates crates
COPY src-tauri src-tauri
COPY scripts scripts
COPY src src
COPY index.html vite.config.ts tsconfig.json LICENSE ./
RUN npm run build:web

FROM workspace AS server
COPY crates crates
COPY src-tauri src-tauri
COPY --from=web /app/dist/web dist/web
RUN cargo build --locked --release -p kubecmdr-server --bin kubecmdr-server

FROM debian:bookworm-slim
COPY --from=server /etc/ssl/certs/ca-certificates.crt /etc/ssl/certs/ca-certificates.crt
COPY --from=server /app/target/release/kubecmdr-server /kubecmdr-server
USER 65532:65532
EXPOSE 8080
ENTRYPOINT ["/kubecmdr-server", "hosted", "--config", "/etc/kubecmdr/hosted.toml"]
