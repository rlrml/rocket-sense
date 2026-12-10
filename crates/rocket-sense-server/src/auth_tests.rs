use super::*;

#[test]
fn dev_token_round_trips_to_normalized_user() {
    let token = issue_dev_token("Smoke@Test.Example".to_owned(), "test-secret")
        .expect("dev token should be issued");
    let user = AuthUser::from_access_token(&token.access_token, "test-secret")
        .expect("dev token should validate");

    assert_eq!(user.email.as_deref(), Some("smoke@test.example"));
    assert_eq!(user.display_name, "smoke@test.example");
    assert_eq!(user.provider_name, "dev");
    assert_eq!(user.provider_subject, "smoke@test.example");
    assert_eq!(user.id, stable_user_id("dev", "smoke@test.example"));
    assert_eq!(token.expires_in_seconds, None);
}

#[test]
fn issued_tokens_do_not_include_expiration() {
    let token = issue_dev_token("smoke@test.example".to_owned(), "test-secret")
        .expect("dev token should be issued");
    let mut validation = Validation::new(Algorithm::HS256);
    validation.set_required_spec_claims(&["iss"]);
    validation.set_issuer(&[TOKEN_ISSUER]);

    let decoded = decode::<AccessTokenClaims>(
        &token.access_token,
        &DecodingKey::from_secret("test-secret".as_bytes()),
        &validation,
    )
    .expect("token should decode");

    assert_eq!(decoded.claims.exp, None);
}

#[test]
fn expired_legacy_tokens_are_rejected() {
    let user = AuthUser::from_dev_email("smoke@test.example".to_owned())
        .expect("dev user should be valid");
    let issued_at = Utc::now() - chrono::Duration::hours(2);
    let claims = AccessTokenClaims {
        iss: TOKEN_ISSUER.to_owned(),
        sub: user.id.to_string(),
        email: user.email,
        display_name: Some(user.display_name),
        provider_name: Some(user.provider_name),
        provider_subject: Some(user.provider_subject),
        iat: issued_at.timestamp() as usize,
        exp: Some((issued_at + chrono::Duration::hours(1)).timestamp() as usize),
    };
    let token = encode(
        &Header::new(Algorithm::HS256),
        &claims,
        &EncodingKey::from_secret("test-secret".as_bytes()),
    )
    .expect("legacy token should encode");

    assert!(AuthUser::from_access_token(&token, "test-secret").is_err());
}

#[test]
fn seed_admin_match_is_case_insensitive_and_handles_missing_email() {
    let user_with_email = AuthUser::from_provider_identity(
        "google",
        "sub-1",
        Some("Admin@Example.com".to_owned()),
        None,
    )
    .expect("provider user should be valid");
    let user_without_email =
        AuthUser::from_provider_identity("steam", "76561198000000001", None, Some("Player".into()))
            .expect("provider user without email should be valid");

    let admin_emails = vec!["admin@example.com".to_owned()];

    assert!(is_seed_admin(&user_with_email, &admin_emails));
    assert!(!is_seed_admin(&user_with_email, &[]));
    assert!(!is_seed_admin(&user_without_email, &admin_emails));
}

#[test]
fn needs_admin_upsert_only_when_missing_or_promoting_non_admin() {
    // Missing row always needs provisioning.
    assert!(needs_admin_upsert(None, false));
    assert!(needs_admin_upsert(None, true));

    // Existing non-admin without seed promotion takes read-only fast path.
    assert!(!needs_admin_upsert(Some(false), false));
    // Existing non-admin with seed promotion must upsert to persist promotion.
    assert!(needs_admin_upsert(Some(false), true));

    // Existing admin always takes read-only fast path regardless of allowlist.
    assert!(!needs_admin_upsert(Some(true), false));
    assert!(!needs_admin_upsert(Some(true), true));
}

#[tokio::test]
#[ignore = "requires RS_REPROCESS_TEST_DATABASE_URL"]
async fn resolve_is_admin_uses_read_only_fast_path_and_promotes_bootstrap_admins() {
    let database_url = std::env::var("RS_REPROCESS_TEST_DATABASE_URL").expect("test database URL");
    let pool = sqlx::postgres::PgPoolOptions::new()
        .max_connections(1)
        .connect(&database_url)
        .await
        .expect("connect to test database");

    // Temp tables shadow public.users / public.auth_identities on this session.
    sqlx::raw_sql(
        r#"
        CREATE TEMP TABLE users (
            id uuid PRIMARY KEY,
            primary_email text,
            display_name text,
            is_admin boolean NOT NULL DEFAULT false,
            created_at timestamptz NOT NULL DEFAULT now(),
            updated_at timestamptz NOT NULL DEFAULT now()
        );
        CREATE TEMP TABLE auth_identities (
            id uuid PRIMARY KEY,
            user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            issuer text NOT NULL,
            subject text NOT NULL,
            provider_name text NOT NULL,
            email text,
            created_at timestamptz NOT NULL DEFAULT now(),
            UNIQUE (issuer, subject)
        );
        "#,
    )
    .execute(&pool)
    .await
    .expect("create auth test tables");

    let user = AuthUser::from_dev_email("player@example.com".to_owned())
        .expect("dev user should be valid");

    // 1. Missing row: provisions user and auth identity as non-admin.
    assert!(!resolve_is_admin(&pool, &user, &[]).await.unwrap());
    let (xmin_initial, updated_initial): (String, chrono::DateTime<Utc>) =
        sqlx::query_as("SELECT xmin::text, updated_at FROM users WHERE id = $1")
            .bind(user.id)
            .fetch_one(&pool)
            .await
            .unwrap();
    let identity_count: i64 =
        sqlx::query_scalar("SELECT count(*) FROM auth_identities WHERE user_id = $1")
            .bind(user.id)
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(identity_count, 1);

    // 2. Existing non-admin, not in admin_emails: read-only fast path (zero writes).
    assert!(!resolve_is_admin(&pool, &user, &[]).await.unwrap());
    let (xmin_after_read, updated_after_read): (String, chrono::DateTime<Utc>) =
        sqlx::query_as("SELECT xmin::text, updated_at FROM users WHERE id = $1")
            .bind(user.id)
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(xmin_after_read, xmin_initial);
    assert_eq!(updated_after_read, updated_initial);

    // 3. Existing non-admin newly added to admin_emails: upserts to promote.
    let admin_emails = vec!["PLAYER@example.com".to_owned()];
    assert!(resolve_is_admin(&pool, &user, &admin_emails).await.unwrap());
    let (xmin_after_promote, is_admin_db): (String, bool) =
        sqlx::query_as("SELECT xmin::text, is_admin FROM users WHERE id = $1")
            .bind(user.id)
            .fetch_one(&pool)
            .await
            .unwrap();
    assert!(is_admin_db);
    assert_ne!(xmin_after_promote, xmin_initial);

    // 4. Existing admin (with or without admin_emails): read-only fast path (zero writes).
    assert!(resolve_is_admin(&pool, &user, &admin_emails).await.unwrap());
    assert!(resolve_is_admin(&pool, &user, &[]).await.unwrap());
    let xmin_after_admin_reads: String =
        sqlx::query_scalar("SELECT xmin::text FROM users WHERE id = $1")
            .bind(user.id)
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(xmin_after_admin_reads, xmin_after_promote);

    // 5. persist_provider_login always upserts auth_identities even when the
    //    email matches an existing user row (linking a second provider).
    let second_provider = AuthUser::from_provider_identity(
        "discord",
        "discord-999",
        Some("player@example.com".to_owned()),
        Some("Discord Player".to_owned()),
    )
    .expect("provider user should be valid");
    let resolved = persist_provider_login(&pool, second_provider, &[])
        .await
        .unwrap();
    assert_eq!(resolved.id, user.id);
    let linked_count: i64 =
        sqlx::query_scalar("SELECT count(*) FROM auth_identities WHERE user_id = $1")
            .bind(user.id)
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(linked_count, 2);
}
