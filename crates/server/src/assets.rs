use axum::{
    http::{StatusCode, Uri},
    response::{IntoResponse, Response},
};
const FILES: &[(&str, &str, &[u8])] = include!(concat!(env!("OUT_DIR"), "/assets.rs"));
pub async fn asset(uri: Uri) -> Response {
    let path = if uri.path() == "/" {
        "/index.html"
    } else {
        uri.path()
    };
    match FILES.iter().find(|f| f.0 == path) {
        Some((_, mime, data)) => ([("content-type", *mime)], *data).into_response(),
        None => StatusCode::NOT_FOUND.into_response(),
    }
}
