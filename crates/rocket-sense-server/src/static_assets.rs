use axum::http::{header::IF_NONE_MATCH, HeaderMap};
use rocket_sense_storage::sha256_hex;
use std::{
    collections::HashMap,
    path::{Component, Path, PathBuf},
    sync::{Arc, RwLock},
    time::SystemTime,
};

pub const DEFAULT_WEB_DIST_DIR: &str = "web/dist";
pub const DEFAULT_SUBTR_STATIC_DIR: &str = "crates/rocket-sense-server/static/subtr-actor";
pub const DEFAULT_PLAYER_PUBLIC_DIR: &str = "web/vendor/@rlrml/player/public";

/// Runtime filesystem directories for static web and 3D viewer assets, plus a
/// process-local ETag cache so conditional `If-None-Match` requests avoid
/// re-reading and re-hashing large `.glb` / `.hdr` / `.wasm` files.
#[derive(Clone)]
pub struct StaticAssets {
    inner: Arc<StaticAssetsInner>,
}

struct StaticAssetsInner {
    web_dist_dir: PathBuf,
    subtr_static_dir: PathBuf,
    player_public_dir: PathBuf,
    etag_cache: RwLock<HashMap<PathBuf, CachedEtag>>,
}

struct CachedEtag {
    len: u64,
    modified: Option<SystemTime>,
    etag: String,
}

pub struct StaticAssetFile {
    pub content_type: &'static str,
    pub bytes: Vec<u8>,
}

pub enum ConditionalStaticAsset {
    NotModified {
        etag: String,
    },
    Found {
        content_type: &'static str,
        etag: String,
        bytes: Vec<u8>,
    },
}

impl Default for StaticAssets {
    fn default() -> Self {
        Self::new(
            PathBuf::from(DEFAULT_WEB_DIST_DIR),
            PathBuf::from(DEFAULT_SUBTR_STATIC_DIR),
            PathBuf::from(DEFAULT_PLAYER_PUBLIC_DIR),
        )
    }
}

impl StaticAssets {
    pub fn new(
        web_dist_dir: PathBuf,
        subtr_static_dir: PathBuf,
        player_public_dir: PathBuf,
    ) -> Self {
        Self {
            inner: Arc::new(StaticAssetsInner {
                web_dist_dir,
                subtr_static_dir,
                player_public_dir,
                etag_cache: RwLock::new(HashMap::new()),
            }),
        }
    }

    pub fn web_dist_dir(&self) -> &Path {
        &self.inner.web_dist_dir
    }

    pub fn subtr_static_dir(&self) -> &Path {
        &self.inner.subtr_static_dir
    }

    pub fn player_public_dir(&self) -> &Path {
        &self.inner.player_public_dir
    }

    pub async fn read_web_asset(&self, relative_path: &str) -> Option<StaticAssetFile> {
        read_asset_from_root(&self.inner.web_dist_dir, relative_path).await
    }

    pub async fn read_web_subdir_asset(
        &self,
        subdir: &str,
        relative_path: &str,
    ) -> Option<StaticAssetFile> {
        read_asset_from_root(&self.inner.web_dist_dir.join(subdir), relative_path).await
    }

    pub async fn read_player_public_asset(&self, relative_path: &str) -> Option<StaticAssetFile> {
        read_asset_from_root(&self.inner.player_public_dir, relative_path).await
    }

    pub async fn read_subtr_actor_index(&self, relative_path: &str) -> Option<String> {
        let path = resolve_safe_file(&self.inner.subtr_static_dir, relative_path).await?;
        tokio::fs::read_to_string(&path).await.ok()
    }

    pub async fn read_subtr_actor_asset_conditional(
        &self,
        relative_path: &str,
        request_headers: &HeaderMap,
    ) -> Option<ConditionalStaticAsset> {
        self.read_conditional_from_root(
            &self.inner.subtr_static_dir,
            relative_path,
            request_headers,
        )
        .await
    }

    pub async fn read_subtr_actor_subdir_asset_conditional(
        &self,
        subdir: &str,
        relative_path: &str,
        request_headers: &HeaderMap,
    ) -> Option<ConditionalStaticAsset> {
        self.read_conditional_from_root(
            &self.inner.subtr_static_dir.join(subdir),
            relative_path,
            request_headers,
        )
        .await
    }

    async fn read_conditional_from_root(
        &self,
        root: &Path,
        relative_path: &str,
        request_headers: &HeaderMap,
    ) -> Option<ConditionalStaticAsset> {
        let path = resolve_safe_file(root, relative_path).await?;
        let metadata = tokio::fs::metadata(&path).await.ok()?;
        if !metadata.is_file() {
            return None;
        }
        let len = metadata.len();
        let modified = metadata.modified().ok();
        let content_type = content_type(&path);

        if let Some(etag) = self.cached_etag(&path, len, modified) {
            if if_none_match_matches(request_headers, &etag) {
                return Some(ConditionalStaticAsset::NotModified { etag });
            }
            let bytes = tokio::fs::read(&path).await.ok()?;
            let (bytes, etag) = if bytes.len() as u64 == len {
                (bytes, etag)
            } else {
                let (bytes, refreshed) = hash_etag(bytes).await?;
                self.store_etag(path, bytes.len() as u64, modified, refreshed.clone());
                (bytes, refreshed)
            };
            return Some(ConditionalStaticAsset::Found {
                content_type,
                etag,
                bytes,
            });
        }

        let bytes = tokio::fs::read(&path).await.ok()?;
        let (bytes, etag) = hash_etag(bytes).await?;
        self.store_etag(path, len, modified, etag.clone());

        if if_none_match_matches(request_headers, &etag) {
            return Some(ConditionalStaticAsset::NotModified { etag });
        }

        Some(ConditionalStaticAsset::Found {
            content_type,
            etag,
            bytes,
        })
    }

    fn cached_etag(&self, path: &Path, len: u64, modified: Option<SystemTime>) -> Option<String> {
        let cache = self.inner.etag_cache.read().ok()?;
        let entry = cache.get(path)?;
        (entry.len == len && entry.modified == modified).then(|| entry.etag.clone())
    }

    fn store_etag(&self, path: PathBuf, len: u64, modified: Option<SystemTime>, etag: String) {
        if let Ok(mut cache) = self.inner.etag_cache.write() {
            cache.insert(
                path,
                CachedEtag {
                    len,
                    modified,
                    etag,
                },
            );
        }
    }

    /// Logs a warning for each configured directory that is missing its entry
    /// point, since a wrong path otherwise only surfaces as per-request 404s.
    pub fn warn_on_missing_dirs(&self) {
        for (setting, expected) in [
            (
                "ROCKET_SENSE_WEB_DIST_DIR",
                self.inner.web_dist_dir.join("index.html"),
            ),
            (
                "ROCKET_SENSE_SUBTR_STATIC_DIR",
                self.inner.subtr_static_dir.join("index.html"),
            ),
        ] {
            if !expected.is_file() {
                tracing::warn!(setting, path = %expected.display(), "static asset entry point not found");
            }
        }
        if !self.inner.player_public_dir.is_dir() {
            tracing::warn!(
                setting = "ROCKET_SENSE_PLAYER_PUBLIC_DIR",
                path = %self.inner.player_public_dir.display(),
                "static asset directory not found"
            );
        }
    }

    #[cfg(test)]
    pub fn for_workspace_tests() -> Self {
        let manifest_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
        let repo_root = manifest_dir
            .parent()
            .and_then(Path::parent)
            .expect("server crate lives under <repo>/crates/rocket-sense-server");
        Self::new(
            repo_root.join("web/dist"),
            manifest_dir.join("static/subtr-actor"),
            repo_root.join("web/vendor/@rlrml/player/public"),
        )
    }
}

async fn read_asset_from_root(root: &Path, relative_path: &str) -> Option<StaticAssetFile> {
    let path = resolve_safe_file(root, relative_path).await?;
    let content_type = content_type(&path);
    let bytes = tokio::fs::read(&path).await.ok()?;
    Some(StaticAssetFile {
        content_type,
        bytes,
    })
}

/// Validates a relative URL asset path and resolves it to an existing regular
/// file strictly inside `root`.
///
/// Rejects empty paths, leading slashes, backslashes, NUL bytes, `.` / `..`
/// components, directories, and symlinks whose canonical target escapes `root`.
pub(crate) async fn resolve_safe_file(root: &Path, relative: &str) -> Option<PathBuf> {
    let clean_rel = validate_relative_path(relative)?;
    let candidate = root.join(clean_rel);
    let canonical_root = tokio::fs::canonicalize(root).await.ok()?;
    let canonical_candidate = tokio::fs::canonicalize(&candidate).await.ok()?;
    if !canonical_candidate.starts_with(&canonical_root) {
        return None;
    }
    let metadata = tokio::fs::metadata(&canonical_candidate).await.ok()?;
    if !metadata.is_file() {
        return None;
    }
    Some(canonical_candidate)
}

fn validate_relative_path(relative: &str) -> Option<PathBuf> {
    if relative.is_empty() || relative.contains('\\') || relative.contains('\0') {
        return None;
    }

    let mut clean = PathBuf::new();
    for segment in relative.split('/') {
        if segment.is_empty() || segment == "." || segment == ".." {
            return None;
        }
        clean.push(segment);
    }

    let mut has_component = false;
    for component in clean.components() {
        match component {
            Component::Normal(_) => has_component = true,
            Component::CurDir
            | Component::ParentDir
            | Component::RootDir
            | Component::Prefix(_) => return None,
        }
    }

    has_component.then_some(clean)
}

pub fn content_type(path: &Path) -> &'static str {
    match path
        .extension()
        .and_then(|value| value.to_str())
        .map(str::to_ascii_lowercase)
        .as_deref()
    {
        Some("css") => "text/css; charset=utf-8",
        Some("html") => "text/html; charset=utf-8",
        Some("ico") => "image/x-icon",
        Some("glb") => "model/gltf-binary",
        Some("gltf") => "model/gltf+json; charset=utf-8",
        Some("hdr") => "image/vnd.radiance",
        Some("js") | Some("mjs") => "application/javascript; charset=utf-8",
        Some("json") => "application/json; charset=utf-8",
        Some("png") => "image/png",
        Some("svg") => "image/svg+xml",
        Some("wasm") => "application/wasm",
        _ => "application/octet-stream",
    }
}

/// Hashes on the blocking pool: the 3D assets run to several MB each.
async fn hash_etag(bytes: Vec<u8>) -> Option<(Vec<u8>, String)> {
    tokio::task::spawn_blocking(move || {
        let etag = strong_etag(&bytes);
        (bytes, etag)
    })
    .await
    .ok()
}

pub fn strong_etag(bytes: &[u8]) -> String {
    format!("\"{}\"", sha256_hex(bytes))
}

pub fn if_none_match_matches(headers: &HeaderMap, etag: &str) -> bool {
    headers
        .get_all(IF_NONE_MATCH)
        .iter()
        .filter_map(|value| value.to_str().ok())
        .flat_map(|value| value.split(','))
        .map(str::trim)
        .any(|candidate| {
            candidate == "*" || candidate.strip_prefix("W/").unwrap_or(candidate) == etag
        })
}

#[cfg(test)]
#[path = "static_assets_tests.rs"]
mod tests;
