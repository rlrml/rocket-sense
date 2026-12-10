use std::{
    env, fs, io,
    path::{Path, PathBuf},
    process::Command,
};

fn main() -> io::Result<()> {
    let manifest_dir = PathBuf::from(env::var("CARGO_MANIFEST_DIR").expect("CARGO_MANIFEST_DIR"));
    let repo_root = manifest_dir
        .parent()
        .and_then(Path::parent)
        .expect("server crate lives under <repo>/crates/rocket-sense-server");
    emit_build_metadata(repo_root)
}

fn emit_build_metadata(repo_root: &Path) -> io::Result<()> {
    println!("cargo:rerun-if-env-changed=ROCKET_SENSE_GIT_SHA");
    println!("cargo:rerun-if-env-changed=ROCKET_SENSE_GIT_COMMIT_TIMESTAMP");
    println!("cargo:rerun-if-env-changed=SUBTR_ACTOR_GIT_SHA");
    println!("cargo:rerun-if-env-changed=SUBTR_ACTOR_GIT_COMMIT_TIMESTAMP");
    println!("cargo:rerun-if-env-changed=SUBTR_ACTOR_VERSION");
    println!(
        "cargo:rerun-if-changed={}",
        repo_root.join(".git/HEAD").display()
    );
    println!(
        "cargo:rerun-if-changed={}",
        repo_root.join("vendor/subtr-actor/.git/HEAD").display()
    );
    println!(
        "cargo:rerun-if-changed={}",
        repo_root.join("vendor/subtr-actor/Cargo.toml").display()
    );

    if let Some(value) = env::var("ROCKET_SENSE_GIT_SHA")
        .ok()
        .and_then(meaningful_sha)
        .or_else(|| git_rev_parse(repo_root))
    {
        println!("cargo:rustc-env=GIT_SHA={value}");
    }
    if let Some(value) = env::var("ROCKET_SENSE_GIT_COMMIT_TIMESTAMP")
        .ok()
        .and_then(meaningful_timestamp)
        .or_else(|| git_commit_timestamp(repo_root))
    {
        println!("cargo:rustc-env=GIT_COMMIT_TIMESTAMP={value}");
    }

    let subtr_actor_root = repo_root.join("vendor/subtr-actor");
    if let Some(value) = env::var("SUBTR_ACTOR_GIT_SHA")
        .ok()
        .and_then(meaningful_sha)
        .or_else(|| git_rev_parse(&subtr_actor_root))
    {
        println!("cargo:rustc-env=SUBTR_ACTOR_GIT_SHA={value}");
    }
    if let Some(value) = env::var("SUBTR_ACTOR_GIT_COMMIT_TIMESTAMP")
        .ok()
        .and_then(meaningful_timestamp)
        .or_else(|| git_commit_timestamp(&subtr_actor_root))
    {
        println!("cargo:rustc-env=SUBTR_ACTOR_GIT_COMMIT_TIMESTAMP={value}");
    }

    let subtr_actor_version = match env::var("SUBTR_ACTOR_VERSION")
        .ok()
        .filter(|value| !value.trim().is_empty())
    {
        Some(value) => Some(value),
        None => workspace_package_version(&subtr_actor_root.join("Cargo.toml"))?,
    };
    if let Some(value) = subtr_actor_version {
        println!("cargo:rustc-env=SUBTR_ACTOR_VERSION={value}");
    }

    Ok(())
}

/// A build-provided sha is meaningful only when it is non-empty and not the
/// `"unknown"` sentinel `flake.nix` falls back to for non-git builds. Baking the
/// sentinel as `GIT_SHA`/`SUBTR_ACTOR_GIT_SHA` would defeat the
/// `option_env!(...) -> Option<&str>` semantics downstream: the API would report
/// `"unknown"` instead of `null`, and the web UI would render it as a real sha —
/// a broken GitHub commit link (`/commit/unknown`). Treat it as "not recorded"
/// so we fall back to `git rev-parse` or emit nothing at all.
fn meaningful_sha(value: String) -> Option<String> {
    let trimmed = value.trim();
    if trimmed.is_empty() || trimmed.eq_ignore_ascii_case("unknown") {
        None
    } else {
        Some(trimmed.to_owned())
    }
}

fn meaningful_timestamp(value: String) -> Option<String> {
    let trimmed = value.trim();
    if trimmed.is_empty() || trimmed.eq_ignore_ascii_case("unknown") {
        None
    } else {
        Some(trimmed.to_owned())
    }
}

fn git_rev_parse(repo_root: &Path) -> Option<String> {
    let output = Command::new("git")
        .arg("-C")
        .arg(repo_root)
        .arg("rev-parse")
        .arg("HEAD")
        .output()
        .ok()?;
    if !output.status.success() {
        return None;
    }
    let value = String::from_utf8(output.stdout).ok()?;
    let value = value.trim();
    (!value.is_empty()).then(|| value.to_owned())
}

fn git_commit_timestamp(repo_root: &Path) -> Option<String> {
    let output = Command::new("git")
        .arg("-C")
        .arg(repo_root)
        .arg("show")
        .arg("-s")
        .arg("--format=%cI")
        .arg("HEAD")
        .output()
        .ok()?;
    if !output.status.success() {
        return None;
    }
    let value = String::from_utf8(output.stdout).ok()?;
    let value = value.trim();
    (!value.is_empty()).then(|| value.to_owned())
}

fn workspace_package_version(path: &Path) -> io::Result<Option<String>> {
    let contents = fs::read_to_string(path)?;
    let mut in_workspace_package = false;
    for line in contents.lines() {
        let trimmed = line.trim();
        if trimmed.starts_with('[') && trimmed.ends_with(']') {
            in_workspace_package = trimmed == "[workspace.package]";
            continue;
        }
        if in_workspace_package && trimmed.starts_with("version") {
            let Some((_, value)) = trimmed.split_once('=') else {
                continue;
            };
            let value = value.trim().trim_matches('"');
            if !value.is_empty() {
                return Ok(Some(value.to_owned()));
            }
        }
    }
    Ok(None)
}
