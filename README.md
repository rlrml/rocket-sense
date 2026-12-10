# Rocket Sense

Rocket League replay analytics backend.

`rocket-sense` will be the service home for hosting replay files, metadata,
processing state, and replay-derived stats built on top of
[`subtr-actor`](https://github.com/rlrml/subtr-actor).

## Development

```sh
direnv allow
just test
just build
```

The development environment is provided by Nix and fenix. The flake tracks
current `nixos-unstable` and fenix's latest Rust toolchain.

The React/Vite SPA in `web/` is the canonical web app. The Axum server serves
`web/dist` from disk (`ROCKET_SENSE_WEB_DIST_DIR`) for deployed and standalone use, while Vite remains useful for local
frontend iteration against the production backend:

```sh
just web-dev
```

Vite serves the SPA at `http://127.0.0.1:5173` and proxies `/api`, `/auth`,
and `/subtr-actor` to `https://rocket-sense.duckdns.org`.
Set `ROCKET_SENSE_WEB_API_TARGET=http://127.0.0.1:8080` before `just web-dev`
when you want to point the SPA at a local Axum server instead. Use
`just web-build` or `just web-typecheck` to validate the client.

For UI work, follow the design guidance in
[`docs/design-system.md`](docs/design-system.md). The reusable CSS custom
properties live in `web/src/design-tokens.css`.

## Initial architecture

This repository starts as a small Cargo workspace:

- `crates/rocket-sense-server` - Axum HTTP API server and OpenAPI generation.
- `crates/rocket-sense-db` - PostgreSQL connection and SQLx migrations.
- `crates/rocket-sense-storage` - Replay/artifact object storage abstraction.
- `migrations/` - SQLx database migrations.

The API is code-first OpenAPI via `utoipa`. The server exposes the OpenAPI
document at `/api-docs/openapi.json`.

Replay identity is intentionally split:

- `replay.id` is Rocket Sense's canonical API/database id, generated as UUIDv7.
- `file_sha256` identifies exact replay file bytes for deduplication and
  provenance.
- `external_replay_id` is nullable parser-derived replay metadata, populated
  later by `subtr-actor` when available.

Raw replay bytes and large artifacts live behind the object storage abstraction.
User uploads and derived analysis artifacts use local disk under
`ROCKET_SENSE_STORAGE_ROOT`, defaulting to `data/storage`. Uploaded raw replay
objects are content-addressed by SHA-256 under keys like
`replays/sha256/<file_sha256>.replay`.

Replays imported by a Ballchasing group mirror are storage-backed by
Ballchasing itself: Rocket Sense records a SHA-256-pinned virtual object key and
downloads the raw replay dynamically for initial processing, file downloads,
and later reprocessing. The raw replay is not copied into
`ROCKET_SENSE_STORAGE_ROOT`; derived statistics remain in Postgres and derived
analysis artifacts remain in Rocket Sense object storage. Dynamic access needs
`BALLCHASING_API_KEY`, and fails safely if Ballchasing returns bytes whose hash
does not match the imported replay.

Set `DATABASE_URL` to connect to Postgres. In development, migrations run on
server startup by default; set `ROCKET_SENSE_RUN_MIGRATIONS=false` to disable
that behavior.

## Auth direction

Rocket Sense treats authentication and Rocket League platform identity as
separate concepts. The deployed app uses OAuth login providers. The API
validates Rocket Sense bearer/session JWTs issued after provider verification
and maps provider identity to internal `users` rows.

Verified login identities are stored in `auth_identities` and can be queried
for the current user through `/api/v1/me/linked-identities`. OAuth providers
with a verified email can converge on the same Rocket Sense user through that
email. Platform-only identities such as Epic Games, Xbox, and Steam are only
reported after Rocket Sense has verified that specific provider login or an
existing database link already associates the identity with the user; the app
does not enumerate private third-party account connections from Epic.

The initial implementation has explicit development auth only:

```sh
ROCKET_SENSE_AUTH_MODE=dev
just dev
```

Open `/` in the browser for the SPA. In `ROCKET_SENSE_AUTH_MODE=oauth` or the
legacy-compatible `ROCKET_SENSE_AUTH_MODE=google`, the SPA login modal shows
configured OAuth provider buttons. In development mode, the modal offers a token
form for local API upload testing.

You can request a non-expiring development token from the API:

```sh
TOKEN=$(
  curl -s http://127.0.0.1:8080/api/v1/auth/dev-token \
    -H 'content-type: application/json' \
    -d '{"email":"ivan@example.com"}' |
    jq -r .access_token
)

curl -X POST http://127.0.0.1:8080/api/v1/replays \
  -H "Authorization: Bearer $TOKEN" \
  -F "file=@/path/to/replay.replay"
```

To avoid uploading bytes that Rocket Sense already has, compute the replay
SHA-256 locally and check it first:

```sh
SHA256=$(sha256sum /path/to/replay.replay | awk '{print $1}')

curl -s http://127.0.0.1:8080/api/v1/replays/by-sha256/$SHA256 \
  -H "Authorization: Bearer $TOKEN"
```

If the digest exists, the lookup returns the replay metadata. Duplicate `POST
/api/v1/replays` requests also return the existing replay with HTTP 200 and
`"deduplicated": true`; new uploads return HTTP 201 and `"created": true`.

Set `ROCKET_SENSE_APP_JWT_SECRET` to change the app token signing secret. OAuth
login requires `ROCKET_SENSE_PUBLIC_BASE_URL` plus at least one configured
provider:

```sh
ROCKET_SENSE_AUTH_MODE=oauth
ROCKET_SENSE_PUBLIC_BASE_URL=https://rocket-sense.duckdns.org
GOOGLE_OAUTH_CLIENT_ID=...
GOOGLE_OAUTH_CLIENT_SECRET=...
GITHUB_OAUTH_CLIENT_ID=...
GITHUB_OAUTH_CLIENT_SECRET=...
DISCORD_OAUTH_CLIENT_ID=...
DISCORD_OAUTH_CLIENT_SECRET=...
EPIC_OAUTH_CLIENT_ID=...
EPIC_OAUTH_CLIENT_SECRET=...
EPIC_OAUTH_DEPLOYMENT_ID=...
XBOX_OAUTH_CLIENT_ID=...
XBOX_OAUTH_CLIENT_SECRET=...
STEAM_WEB_API_KEY=...
```

Google, GitHub, Discord, Epic Games, and Xbox only appear when both their client
id and client secret are set. Steam appears when `STEAM_WEB_API_KEY` is set.
Provider redirect URIs are:

- Google: `https://rocket-sense.duckdns.org/auth/google/callback`
- GitHub: `https://rocket-sense.duckdns.org/auth/github/callback`
- Discord: `https://rocket-sense.duckdns.org/auth/discord/callback`
- Epic Games: `https://rocket-sense.duckdns.org/auth/epic/callback`
- Xbox: `https://rocket-sense.duckdns.org/auth/xbox/callback`
- Steam: `https://rocket-sense.duckdns.org/auth/steam/callback`

Xbox login uses the Microsoft identity platform plus Xbox Live token exchange.
Register it as a Microsoft Entra app:

1. Sign in to the Microsoft Entra admin center with an account that can create
   app registrations.
2. Create a new app registration named `Rocket Sense`.
3. For supported account types, choose personal Microsoft accounts only.
4. Add the web redirect URI
   `https://rocket-sense.duckdns.org/auth/xbox/callback`.
5. Copy the application client ID into `XBOX_OAUTH_CLIENT_ID`.
6. Create a client secret under Certificates & secrets and copy the secret
   value into `XBOX_OAUTH_CLIENT_SECRET`.

The server requests the `xboxlive.signin` scope, exchanges the Microsoft access
token for an Xbox user token, then exchanges that for an XSTS token and uses the
returned XUID as the stable Rocket Sense provider subject.

Steam login uses Steam OpenID 2.0. Create a Steam Web API key at
`https://steamcommunity.com/dev/apikey`, set it as `STEAM_WEB_API_KEY`, and make
sure `ROCKET_SENSE_PUBLIC_BASE_URL` matches the public origin users log in
through. Steam returns the user's 64-bit SteamID; Rocket Sense verifies the
OpenID response with Steam before issuing its own session cookie.
