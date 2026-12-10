use super::*;
use std::fs;
use uuid::Uuid;

fn temp_dir(label: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("rocket-sense-{label}-{}", Uuid::new_v4()));
    fs::create_dir_all(&dir).expect("create temp test dir");
    dir
}

#[test]
fn validate_relative_path_rejects_traversal_and_absolute_paths() {
    for bad in [
        "",
        "/",
        "/etc/passwd",
        "../secret.txt",
        "a/../../secret.txt",
        "./index.html",
        "a/./b.js",
        "a\\b.js",
        "a\0b.js",
    ] {
        assert!(
            validate_relative_path(bad).is_none(),
            "expected {bad:?} to be rejected"
        );
    }

    assert_eq!(
        validate_relative_path("models/ball/scene.gltf"),
        Some(PathBuf::from("models/ball/scene.gltf"))
    );
}

#[tokio::test]
async fn resolve_safe_file_rejects_symlink_escape_and_directories() {
    let root = temp_dir("static-root");
    let outside = temp_dir("static-outside");
    let inside_dir = root.join("nested");
    fs::create_dir_all(&inside_dir).unwrap();
    fs::write(inside_dir.join("ok.js"), b"console.log(1);").unwrap();
    let outside_file = outside.join("secret.txt");
    fs::write(&outside_file, b"secret").unwrap();

    #[cfg(unix)]
    std::os::unix::fs::symlink(&outside_file, root.join("escape.txt")).unwrap();

    assert!(resolve_safe_file(&root, "nested/ok.js").await.is_some());
    assert!(resolve_safe_file(&root, "nested").await.is_none());
    assert!(resolve_safe_file(&root, "../secret.txt").await.is_none());
    #[cfg(unix)]
    assert!(resolve_safe_file(&root, "escape.txt").await.is_none());

    let _ = fs::remove_dir_all(&root);
    let _ = fs::remove_dir_all(&outside);
}

#[tokio::test]
async fn conditional_read_caches_etag_and_invalidates_on_change() {
    let root = temp_dir("static-etag");
    let file_path = root.join("asset.js");
    fs::write(&file_path, b"v1").unwrap();

    let assets = StaticAssets::new(root.clone(), root.clone(), root.clone());
    let empty_headers = HeaderMap::new();

    let first = assets
        .read_subtr_actor_asset_conditional("asset.js", &empty_headers)
        .await
        .expect("asset should resolve");
    let etag1 = match first {
        ConditionalStaticAsset::Found {
            content_type,
            etag,
            bytes,
        } => {
            assert_eq!(content_type, "application/javascript; charset=utf-8");
            assert_eq!(bytes, b"v1");
            etag
        }
        ConditionalStaticAsset::NotModified { .. } => panic!("expected Found"),
    };

    let mut match_headers = HeaderMap::new();
    match_headers.insert(IF_NONE_MATCH, etag1.parse().unwrap());
    let second = assets
        .read_subtr_actor_asset_conditional("asset.js", &match_headers)
        .await
        .expect("conditional asset should resolve");
    assert!(matches!(
        second,
        ConditionalStaticAsset::NotModified { etag } if etag == etag1
    ));

    // Weak ETag and wildcard match as well.
    let mut weak_headers = HeaderMap::new();
    weak_headers.insert(IF_NONE_MATCH, format!("W/{etag1}").parse().unwrap());
    assert!(matches!(
        assets
            .read_subtr_actor_asset_conditional("asset.js", &weak_headers)
            .await,
        Some(ConditionalStaticAsset::NotModified { .. })
    ));

    // Mutate file with a different length so the cache invalidates reliably
    // regardless of filesystem timestamp granularity.
    fs::write(&file_path, b"version-2").unwrap();
    let third = assets
        .read_subtr_actor_asset_conditional("asset.js", &match_headers)
        .await
        .expect("updated asset should resolve");
    match third {
        ConditionalStaticAsset::Found { etag, bytes, .. } => {
            assert_ne!(etag, etag1);
            assert_eq!(bytes, b"version-2");
        }
        ConditionalStaticAsset::NotModified { .. } => panic!("expected refreshed Found"),
    }

    let _ = fs::remove_dir_all(&root);
}
