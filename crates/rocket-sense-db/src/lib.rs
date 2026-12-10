use sqlx::{postgres::PgPoolOptions, PgPool};
use std::time::Duration;

#[cfg(test)]
#[path = "lib_tests.rs"]
mod tests;

pub const DB_MAX_CONNECTIONS_ENV: &str = "ROCKET_SENSE_DB_MAX_CONNECTIONS";
pub const DEFAULT_MAX_CONNECTIONS: u32 = 30;
pub const MIN_MAX_CONNECTIONS: u32 = 1;
pub const MAX_MAX_CONNECTIONS: u32 = 200;

#[derive(Debug, thiserror::Error)]
pub enum DbError {
    #[error("failed to connect to postgres")]
    Connect(#[source] sqlx::Error),
    #[error("failed to run database migrations")]
    Migrate(#[source] sqlx::migrate::MigrateError),
}

pub fn configured_max_connections() -> u32 {
    parse_max_connections(std::env::var(DB_MAX_CONNECTIONS_ENV).ok().as_deref())
}

fn parse_max_connections(raw: Option<&str>) -> u32 {
    raw.map(str::trim)
        .filter(|value| !value.is_empty())
        .and_then(|value| value.parse::<u32>().ok())
        .map(|value| value.clamp(MIN_MAX_CONNECTIONS, MAX_MAX_CONNECTIONS))
        .unwrap_or(DEFAULT_MAX_CONNECTIONS)
}

pub async fn connect(database_url: &str) -> Result<PgPool, DbError> {
    connect_with_max_connections(database_url, configured_max_connections()).await
}

pub async fn connect_with_max_connections(
    database_url: &str,
    max_connections: u32,
) -> Result<PgPool, DbError> {
    PgPoolOptions::new()
        .max_connections(max_connections.clamp(MIN_MAX_CONNECTIONS, MAX_MAX_CONNECTIONS))
        .acquire_timeout(Duration::from_secs(10))
        .connect(database_url)
        .await
        .map_err(DbError::Connect)
}

pub async fn run_migrations(pool: &PgPool) -> Result<(), DbError> {
    sqlx::migrate!("../../migrations")
        .run(pool)
        .await
        .map_err(DbError::Migrate)
}
