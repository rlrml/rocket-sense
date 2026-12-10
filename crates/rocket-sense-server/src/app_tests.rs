use super::*;
use axum::{
    body::{to_bytes, Body},
    http::{
        header::{ACCEPT_ENCODING, CONTENT_ENCODING, CONTENT_TYPE},
        Request, StatusCode,
    },
    routing::get,
};
use flate2::read::GzDecoder;
use std::io::Read;
use tower::ServiceExt;

fn test_router() -> Router {
    let payload = "rocket-sense-compressible-payload-".repeat(16);
    let json_payload = format!(r#"{{"data":"{payload}"}}"#);
    let binary_payload = vec![0x42u8; 1024];
    let wasm_payload = vec![0x00u8; 1024];

    let json_body = json_payload.clone();
    let replay_body = binary_payload.clone();
    let gzip_body = binary_payload.clone();
    let zstd_body = binary_payload.clone();
    let octet_body = binary_payload;

    apply_compression_layer(
        Router::new()
            .route(
                "/json",
                get(move || {
                    let body = json_body.clone();
                    async move { ([(CONTENT_TYPE, "application/json")], body) }
                }),
            )
            .route(
                "/wasm",
                get(move || {
                    let body = wasm_payload.clone();
                    async move { ([(CONTENT_TYPE, "application/wasm")], body) }
                }),
            )
            .route(
                "/replay",
                get(move || {
                    let body = replay_body.clone();
                    async move {
                        (
                            [(CONTENT_TYPE, "application/vnd.rocketleague.replay")],
                            body,
                        )
                    }
                }),
            )
            .route(
                "/gzip",
                get(move || {
                    let body = gzip_body.clone();
                    async move { ([(CONTENT_TYPE, "application/gzip")], body) }
                }),
            )
            .route(
                "/zstd",
                get(move || {
                    let body = zstd_body.clone();
                    async move { ([(CONTENT_TYPE, "application/zstd")], body) }
                }),
            )
            .route(
                "/octet",
                get(move || {
                    let body = octet_body.clone();
                    async move { ([(CONTENT_TYPE, "application/octet-stream")], body) }
                }),
            ),
    )
}

#[tokio::test]
async fn compression_layer_compresses_json_with_gzip_and_brotli() {
    let app = test_router();

    let gzip_response = app
        .clone()
        .oneshot(
            Request::builder()
                .uri("/json")
                .header(ACCEPT_ENCODING, "gzip")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(gzip_response.status(), StatusCode::OK);
    assert_eq!(gzip_response.headers()[CONTENT_ENCODING], "gzip");

    let compressed_bytes = to_bytes(gzip_response.into_body(), usize::MAX)
        .await
        .unwrap();
    let mut decoder = GzDecoder::new(&compressed_bytes[..]);
    let mut decompressed = String::new();
    decoder.read_to_string(&mut decompressed).unwrap();
    assert!(decompressed.contains("rocket-sense-compressible-payload-"));

    let br_response = app
        .oneshot(
            Request::builder()
                .uri("/json")
                .header(ACCEPT_ENCODING, "br")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(br_response.status(), StatusCode::OK);
    assert_eq!(br_response.headers()[CONTENT_ENCODING], "br");
}

#[tokio::test]
async fn compression_layer_compresses_wasm_and_skips_binary_replay_types() {
    let app = test_router();

    let wasm_response = app
        .clone()
        .oneshot(
            Request::builder()
                .uri("/wasm")
                .header(ACCEPT_ENCODING, "gzip")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(wasm_response.status(), StatusCode::OK);
    assert_eq!(wasm_response.headers()[CONTENT_ENCODING], "gzip");

    for path in ["/replay", "/gzip", "/zstd", "/octet"] {
        let response = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri(path)
                    .header(ACCEPT_ENCODING, "gzip, br")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK, "path {path}");
        assert!(
            !response.headers().contains_key(CONTENT_ENCODING),
            "expected {path} not to be compressed"
        );
    }
}
