use super::*;

#[test]
fn rejects_absolute_and_parent_keys() {
    let storage = LocalStorage::new("/tmp/rocket-sense-test");

    assert!(storage.resolve_key("/absolute").is_err());
    assert!(storage.resolve_key("../escape").is_err());
    assert!(storage.resolve_key("nested/../escape").is_err());
}

#[test]
fn raw_replay_key_is_content_addressed() {
    let sha256 = "0123456789abcdef";

    assert_eq!(
        raw_replay_key(sha256),
        "replays/sha256/0123456789abcdef.replay"
    );
}

#[test]
fn parses_storage_encoding_aliases() {
    assert_eq!(
        "identity".parse::<StorageEncoding>().unwrap(),
        StorageEncoding::Identity
    );
    assert_eq!(
        "raw".parse::<StorageEncoding>().unwrap(),
        StorageEncoding::Identity
    );
    assert_eq!(
        "gz".parse::<StorageEncoding>().unwrap(),
        StorageEncoding::Gzip
    );
    assert_eq!(
        "zst".parse::<StorageEncoding>().unwrap(),
        StorageEncoding::Zstd
    );
    assert!("br".parse::<StorageEncoding>().is_err());
}

#[tokio::test]
async fn local_storage_compresses_and_decodes_zstd_objects() {
    let root = std::env::temp_dir().join(format!("rocket-sense-storage-{}", uuid::Uuid::now_v7()));
    let storage = LocalStorage::new(&root);
    let bytes = Bytes::from(vec![b'a'; 64 * 1024]);

    let stored = storage
        .put("objects/sample.bin", bytes.clone(), None)
        .await
        .expect("object should store");

    assert_eq!(stored.key, "objects/sample.bin.zst");
    assert_eq!(stored.storage_encoding, StorageEncoding::Zstd);
    assert_eq!(stored.byte_size, bytes.len() as u64);
    assert!(stored.storage_byte_size < stored.byte_size);
    assert_eq!(storage.get(&stored.key).await.unwrap(), bytes);

    tokio::fs::remove_dir_all(root).await.unwrap();
}

#[tokio::test]
async fn local_storage_delete_removes_objects_and_is_idempotent() {
    let root = std::env::temp_dir().join(format!("rocket-sense-storage-{}", uuid::Uuid::now_v7()));
    let storage = LocalStorage::new(&root);
    let bytes = Bytes::from_static(b"doomed object");

    let stored = storage
        .put("objects/doomed.bin", bytes, None)
        .await
        .expect("object should store");

    storage
        .delete(&stored.key)
        .await
        .expect("delete should succeed");
    assert!(storage.get(&stored.key).await.is_err());

    storage
        .delete(&stored.key)
        .await
        .expect("deleting a missing object should not error");
    assert!(storage.delete("/absolute").await.is_err());

    tokio::fs::remove_dir_all(root).await.unwrap();
}

#[tokio::test]
async fn local_storage_can_store_identity_objects() {
    let root = std::env::temp_dir().join(format!("rocket-sense-storage-{}", uuid::Uuid::now_v7()));
    let storage = LocalStorage::new(&root);
    let bytes = Bytes::from_static(b"raw object");

    let stored = storage
        .put_with_encoding(
            "objects/sample.bin",
            bytes.clone(),
            None,
            StorageEncoding::Identity,
        )
        .await
        .expect("object should store");

    assert_eq!(stored.key, "objects/sample.bin");
    assert_eq!(stored.storage_encoding, StorageEncoding::Identity);
    assert_eq!(stored.storage_byte_size, stored.byte_size);
    assert_eq!(stored.sha256, sha256_hex(&bytes));
    assert_eq!(stored.storage_sha256, stored.sha256);
    assert_eq!(storage.get(&stored.key).await.unwrap(), bytes);

    tokio::fs::remove_dir_all(root).await.unwrap();
}

#[tokio::test]
async fn local_storage_writes_atomically_and_leaves_no_temp_files() {
    let root = std::env::temp_dir().join(format!("rocket-sense-storage-{}", uuid::Uuid::now_v7()));
    let storage = LocalStorage::new(&root);
    let first = Bytes::from(vec![b'x'; 16 * 1024]);
    let second = Bytes::from(vec![b'y'; 32 * 1024]);

    let stored_first = storage
        .put_with_encoding("objects/atomic.bin", first, None, StorageEncoding::Gzip)
        .await
        .expect("first write should succeed");
    assert_eq!(stored_first.key, "objects/atomic.bin.gz");

    let stored_second = storage
        .put_with_encoding(
            "objects/atomic.bin",
            second.clone(),
            None,
            StorageEncoding::Gzip,
        )
        .await
        .expect("overwrite should succeed");
    assert_eq!(stored_second.key, "objects/atomic.bin.gz");
    assert_eq!(stored_second.sha256, sha256_hex(&second));
    assert_ne!(stored_second.storage_sha256, stored_second.sha256);
    assert_eq!(storage.get(&stored_second.key).await.unwrap(), second);

    let mut entries = tokio::fs::read_dir(root.join("objects")).await.unwrap();
    let mut names = Vec::new();
    while let Some(entry) = entries.next_entry().await.unwrap() {
        names.push(entry.file_name().to_string_lossy().into_owned());
    }
    assert_eq!(names, vec!["atomic.bin.gz".to_owned()]);

    tokio::fs::remove_dir_all(root).await.unwrap();
}

#[tokio::test]
async fn local_storage_cleans_up_temp_file_when_rename_fails() {
    let root = std::env::temp_dir().join(format!("rocket-sense-storage-{}", uuid::Uuid::now_v7()));
    let storage = LocalStorage::new(&root);
    // Create a directory at the target file path so `fs::rename` fails.
    let conflicting_dir = root.join("objects/conflict.bin.zst");
    tokio::fs::create_dir_all(&conflicting_dir).await.unwrap();

    let err = storage
        .put("objects/conflict.bin", Bytes::from_static(b"payload"), None)
        .await
        .expect_err("rename over directory should fail");
    assert!(matches!(err, StorageError::Write { .. }));

    let mut entries = tokio::fs::read_dir(root.join("objects")).await.unwrap();
    let mut names = Vec::new();
    while let Some(entry) = entries.next_entry().await.unwrap() {
        names.push(entry.file_name().to_string_lossy().into_owned());
    }
    assert_eq!(names, vec!["conflict.bin.zst".to_owned()]);

    tokio::fs::remove_dir_all(root).await.unwrap();
}

#[tokio::test]
async fn local_storage_handles_concurrent_writes_to_same_key() {
    let root = std::env::temp_dir().join(format!("rocket-sense-storage-{}", uuid::Uuid::now_v7()));
    let storage = std::sync::Arc::new(LocalStorage::new(&root));
    let payloads: Vec<Bytes> = (0u8..8)
        .map(|byte| Bytes::from(vec![byte; 32 * 1024]))
        .collect();

    let mut handles = Vec::new();
    for payload in payloads.clone() {
        let storage = std::sync::Arc::clone(&storage);
        handles.push(tokio::spawn(async move {
            storage.put("objects/shared.bin", payload, None).await
        }));
    }

    let mut stored_key = None;
    for handle in handles {
        let stored = handle
            .await
            .unwrap()
            .expect("concurrent put should succeed");
        stored_key = Some(stored.key);
    }

    let final_bytes = storage.get(stored_key.as_deref().unwrap()).await.unwrap();
    assert!(
        payloads.contains(&final_bytes),
        "final object should match one complete writer payload"
    );

    let mut entries = tokio::fs::read_dir(root.join("objects")).await.unwrap();
    let mut names = Vec::new();
    while let Some(entry) = entries.next_entry().await.unwrap() {
        names.push(entry.file_name().to_string_lossy().into_owned());
    }
    assert_eq!(names, vec!["shared.bin.zst".to_owned()]);

    tokio::fs::remove_dir_all(root).await.unwrap();
}
