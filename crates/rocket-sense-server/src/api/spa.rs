use crate::static_assets::{StaticAssetFile, StaticAssets};
use axum::{
    extract::{Path, State},
    http::{
        header::{ACCEPT, CACHE_CONTROL, CONTENT_TYPE},
        HeaderMap, Method, StatusCode, Uri,
    },
    response::{IntoResponse, Response},
    routing::get,
    Router,
};

pub fn router(static_assets: StaticAssets) -> Router {
    Router::new()
        .route("/", get(spa_index))
        .route("/login", get(spa_index))
        .route("/profile", get(spa_index))
        .route("/replays", get(spa_index))
        .route("/replays/{*path}", get(spa_index))
        .route("/leaderboards", get(spa_index))
        .route(
            "/players/{platform}/id/{platform_player_id}",
            get(spa_index),
        )
        .route("/players/{platform}/{platform_player_id}", get(spa_index))
        .route("/campaigns", get(spa_index))
        .route("/events/review", get(spa_index))
        .route("/mechanics/review", get(spa_index))
        .route("/admin/processing", get(spa_index))
        .route("/assets/{*asset_path}", get(spa_asset))
        .route("/brand/{*brand_path}", get(brand_asset))
        .route("/vendor/{*asset_path}", get(vendor_asset))
        .route("/favicon.ico", get(favicon))
        .fallback(spa_fallback)
        .with_state(static_assets)
}

async fn spa_index(State(static_assets): State<StaticAssets>) -> Result<Response, StatusCode> {
    serve_spa_index(&static_assets).await
}

async fn serve_spa_index(static_assets: &StaticAssets) -> Result<Response, StatusCode> {
    let asset = static_assets
        .read_web_asset("index.html")
        .await
        .ok_or(StatusCode::NOT_FOUND)?;
    Ok((
        [
            (CONTENT_TYPE, asset.content_type),
            (CACHE_CONTROL, "no-cache"),
        ],
        asset.bytes,
    )
        .into_response())
}

async fn spa_fallback(
    State(static_assets): State<StaticAssets>,
    method: Method,
    uri: Uri,
    headers: HeaderMap,
) -> Result<Response, StatusCode> {
    if should_serve_spa_fallback(&method, uri.path(), &headers) {
        serve_spa_index(&static_assets).await
    } else {
        Err(StatusCode::NOT_FOUND)
    }
}

fn should_serve_spa_fallback(method: &Method, path: &str, headers: &HeaderMap) -> bool {
    (method == Method::GET || method == Method::HEAD)
        && accepts_html(headers)
        && !is_reserved_non_spa_path(path)
}

fn accepts_html(headers: &HeaderMap) -> bool {
    headers
        .get(ACCEPT)
        .and_then(|value| value.to_str().ok())
        .is_some_and(|accept| {
            accept
                .split(',')
                .any(|part| part.trim().starts_with("text/html"))
        })
}

fn is_reserved_non_spa_path(path: &str) -> bool {
    let first_segment = path
        .trim_start_matches('/')
        .split('/')
        .next()
        .unwrap_or_default();

    matches!(
        first_segment,
        "api" | "api-docs" | "assets" | "auth" | "brand" | "favicon.ico" | "subtr-actor" | "vendor"
    )
}

async fn spa_asset(
    State(static_assets): State<StaticAssets>,
    Path(asset_path): Path<String>,
) -> Result<Response, StatusCode> {
    let asset = static_assets
        .read_web_subdir_asset("assets", &asset_path)
        .await
        .ok_or(StatusCode::NOT_FOUND)?;
    Ok((
        [
            (CONTENT_TYPE, asset.content_type),
            (CACHE_CONTROL, "public, max-age=31536000, immutable"),
        ],
        asset.bytes,
    )
        .into_response())
}

/// Serve the brand assets vite copies from `web/public/brand` to the dist root
/// (logo SVG + rasterized favicons referenced by `<link>`s in index.html).
/// Unlike `/assets/*`, these filenames are unhashed, so they get a short cache
/// rather than the immutable one-year policy.
async fn brand_asset(
    State(static_assets): State<StaticAssets>,
    Path(brand_path): Path<String>,
) -> Result<Response, StatusCode> {
    let asset = static_assets
        .read_web_subdir_asset("brand", &brand_path)
        .await
        .ok_or(StatusCode::NOT_FOUND)?;
    Ok((
        [
            (CONTENT_TYPE, asset.content_type),
            (CACHE_CONTROL, "public, max-age=86400"),
        ],
        asset.bytes,
    )
        .into_response())
}

async fn vendor_asset(
    State(static_assets): State<StaticAssets>,
    Path(asset_path): Path<String>,
) -> Result<Response, StatusCode> {
    let asset = player_vendor_static_asset(&static_assets, &asset_path)
        .await
        .ok_or(StatusCode::NOT_FOUND)?;
    Ok((
        [
            (CONTENT_TYPE, asset.content_type),
            (CACHE_CONTROL, "public, max-age=31536000, immutable"),
        ],
        asset.bytes,
    )
        .into_response())
}

async fn player_vendor_static_asset(
    static_assets: &StaticAssets,
    asset_path: &str,
) -> Option<StaticAssetFile> {
    let player_asset_path = asset_path.strip_prefix("@rlrml/player/")?;
    let public_asset_path = player_asset_path
        .strip_prefix("public/")
        .or_else(|| player_asset_path.strip_prefix("dist/"))?;

    static_assets
        .read_player_public_asset(public_asset_path)
        .await
}

async fn favicon(State(static_assets): State<StaticAssets>) -> Result<Response, StatusCode> {
    let asset = match static_assets.read_web_asset("favicon.ico").await {
        Some(asset) => asset,
        None => static_assets
            .read_web_asset("index.html")
            .await
            .ok_or(StatusCode::NOT_FOUND)?,
    };
    Ok(([(CONTENT_TYPE, asset.content_type)], asset.bytes).into_response())
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::{
        body::{to_bytes, Body},
        http::Request,
    };
    use std::fs;
    use tower::ServiceExt;
    use uuid::Uuid;

    fn html_headers() -> HeaderMap {
        let mut headers = HeaderMap::new();
        headers.insert(ACCEPT, "text/html,application/xhtml+xml".parse().unwrap());
        headers
    }

    fn json_headers() -> HeaderMap {
        let mut headers = HeaderMap::new();
        headers.insert(ACCEPT, "application/json".parse().unwrap());
        headers
    }

    #[test]
    fn fallback_serves_deep_spa_routes() {
        let headers = html_headers();

        assert!(should_serve_spa_fallback(
            &Method::GET,
            "/players/epic/CaleMaCar/stats/mechanics",
            &headers
        ));
        assert!(should_serve_spa_fallback(
            &Method::GET,
            "/players/steam/id/76561198856200686/stats/mechanics",
            &headers
        ));
        assert!(should_serve_spa_fallback(
            &Method::GET,
            "/replay-groups/8c14be67-80b9-40e0-99f6-1bdcd8766a7d/stats/goals",
            &headers
        ));
        assert!(should_serve_spa_fallback(
            &Method::GET,
            "/leaderboards",
            &headers
        ));
    }

    #[test]
    fn fallback_does_not_shadow_api_or_static_paths() {
        let headers = html_headers();

        for path in [
            "/api/v1/health",
            "/api-docs/openapi.json",
            "/assets/missing.js",
            "/auth/google/start",
            "/brand/logo.svg",
            "/favicon.ico",
            "/subtr-actor/review/missing",
            "/vendor/@rlrml/player/dist/models/ball/scene.gltf",
        ] {
            assert!(!should_serve_spa_fallback(&Method::GET, path, &headers));
        }
    }

    #[test]
    fn fallback_only_handles_html_gets_and_heads() {
        let headers = html_headers();
        let json_headers = json_headers();

        assert!(should_serve_spa_fallback(
            &Method::HEAD,
            "/players/steam/1/stats/mechanics",
            &headers
        ));
        assert!(!should_serve_spa_fallback(
            &Method::POST,
            "/players/steam/1/stats/mechanics",
            &headers
        ));
        assert!(!should_serve_spa_fallback(
            &Method::GET,
            "/players/steam/1/stats/mechanics",
            &json_headers
        ));
    }

    #[tokio::test]
    async fn player_vendor_assets_are_embedded_for_public_and_dist_urls() {
        let static_assets = StaticAssets::for_workspace_tests();
        for path in [
            "@rlrml/player/public/models/ball/scene.gltf",
            "@rlrml/player/dist/models/ball/scene.gltf",
        ] {
            let asset = player_vendor_static_asset(&static_assets, path)
                .await
                .unwrap_or_else(|| panic!("missing player vendor asset {path}"));
            assert_eq!(asset.content_type, "model/gltf+json; charset=utf-8");
            assert!(!asset.bytes.is_empty());
        }

        for path in [
            "@rlrml/player/public/models/cars/fennec/fennec.glb",
            "@rlrml/player/dist/models/cars/fennec/fennec.glb",
            "@rlrml/player/public/models/wheels/Wheel_Boog.glb",
            "@rlrml/player/dist/models/wheels/Wheel_Boog.glb",
            "@rlrml/player/public/models/stadium/stadium.glb",
            "@rlrml/player/dist/models/stadium/stadium.glb",
        ] {
            let asset = player_vendor_static_asset(&static_assets, path)
                .await
                .unwrap_or_else(|| panic!("missing player vendor asset {path}"));
            assert_eq!(asset.content_type, "model/gltf-binary");
            assert!(!asset.bytes.is_empty());
        }
    }

    #[tokio::test]
    async fn player_vendor_asset_route_stays_under_player_runtime_assets() {
        let static_assets = StaticAssets::for_workspace_tests();
        assert!(
            player_vendor_static_asset(&static_assets, "@rlrml/player/package.json")
                .await
                .is_none()
        );
        assert!(
            player_vendor_static_asset(&static_assets, "@rlrml/subtr-actor/package.json")
                .await
                .is_none()
        );
        assert!(
            player_vendor_static_asset(&static_assets, "@rlrml/player/dist/missing.glb")
                .await
                .is_none()
        );
        assert!(
            player_vendor_static_asset(&static_assets, "@rlrml/player/dist/../package.json")
                .await
                .is_none()
        );
        assert!(
            player_vendor_static_asset(&static_assets, "@rlrml/player/public//etc/passwd")
                .await
                .is_none()
        );
    }

    #[tokio::test]
    async fn spa_router_serves_runtime_files_with_headers_and_rejects_traversal() {
        let root = std::env::temp_dir().join(format!("rocket-sense-spa-{}", Uuid::new_v4()));
        fs::create_dir_all(root.join("assets")).unwrap();
        fs::create_dir_all(root.join("brand")).unwrap();
        fs::write(root.join("index.html"), b"<!doctype html><title>RS</title>").unwrap();
        fs::write(root.join("assets/app-abc123.js"), b"export const ok = 1;").unwrap();
        fs::write(root.join("brand/logo.svg"), b"<svg/>").unwrap();

        let app = router(StaticAssets::new(
            root.clone(),
            root.clone(),
            StaticAssets::for_workspace_tests()
                .player_public_dir()
                .to_path_buf(),
        ));

        let index = app
            .clone()
            .oneshot(Request::get("/").body(Body::empty()).unwrap())
            .await
            .unwrap();
        assert_eq!(index.status(), StatusCode::OK);
        assert_eq!(index.headers()[CONTENT_TYPE], "text/html; charset=utf-8");
        assert_eq!(index.headers()[CACHE_CONTROL], "no-cache");

        let asset = app
            .clone()
            .oneshot(
                Request::get("/assets/app-abc123.js")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(asset.status(), StatusCode::OK);
        assert_eq!(
            asset.headers()[CONTENT_TYPE],
            "application/javascript; charset=utf-8"
        );
        assert_eq!(
            asset.headers()[CACHE_CONTROL],
            "public, max-age=31536000, immutable"
        );

        let brand = app
            .clone()
            .oneshot(Request::get("/brand/logo.svg").body(Body::empty()).unwrap())
            .await
            .unwrap();
        assert_eq!(brand.status(), StatusCode::OK);
        assert_eq!(brand.headers()[CONTENT_TYPE], "image/svg+xml");
        assert_eq!(brand.headers()[CACHE_CONTROL], "public, max-age=86400");

        let vendor = app
            .clone()
            .oneshot(
                Request::get("/vendor/@rlrml/player/dist/models/ball/scene.gltf")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(vendor.status(), StatusCode::OK);
        assert_eq!(
            vendor.headers()[CONTENT_TYPE],
            "model/gltf+json; charset=utf-8"
        );
        assert_eq!(
            vendor.headers()[CACHE_CONTROL],
            "public, max-age=31536000, immutable"
        );
        assert!(!to_bytes(vendor.into_body(), usize::MAX)
            .await
            .unwrap()
            .is_empty());

        for bad_path in [
            "/assets/../index.html",
            "/brand/../index.html",
            "/vendor/@rlrml/player/dist/../package.json",
            "/assets//etc/passwd",
        ] {
            let response = app
                .clone()
                .oneshot(Request::get(bad_path).body(Body::empty()).unwrap())
                .await
                .unwrap();
            assert_eq!(response.status(), StatusCode::NOT_FOUND, "{bad_path}");
        }

        let _ = fs::remove_dir_all(&root);
    }
}
