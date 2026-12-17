use std::{env, fs, path::PathBuf};
fn main() {
    println!("cargo:rerun-if-changed=../../dist/web");
    let root = fs::canonicalize("../../dist/web").expect("run npm run build:web first");
    let mut files = vec![root.join("index.html")];
    files.extend(
        fs::read_dir(root.join("assets"))
            .unwrap()
            .map(|e| e.unwrap().path()),
    );
    files.sort();
    let mut out = String::from("&[\n");
    let mut wasm = false;
    for file in files {
        let mime = match file.extension().and_then(|v| v.to_str()) {
            Some("html") if file == root.join("index.html") => "text/html; charset=utf-8",
            Some("js") => "text/javascript",
            Some("svg") => "image/svg+xml",
            Some("css") => "text/css",
            Some("wasm") => {
                wasm = true;
                "application/wasm"
            }
            _ => continue,
        };
        assert!(
            file.is_file() && !file.is_symlink() && file.canonicalize().unwrap().starts_with(&root)
        );
        let path = format!(
            "/{}",
            file.strip_prefix(&root)
                .unwrap()
                .iter()
                .map(|name| name.to_str().expect("UTF-8 web asset"))
                .collect::<Vec<_>>()
                .join("/")
        );
        out.push_str(&format!("({path:?},{mime:?},include_bytes!({file:?})),\n"));
    }
    assert!(wasm, "run npm run build:web first");
    out.push(']');
    fs::write(
        PathBuf::from(env::var_os("OUT_DIR").unwrap()).join("assets.rs"),
        out,
    )
    .unwrap();
}
