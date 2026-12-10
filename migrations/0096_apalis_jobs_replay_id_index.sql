-- Immutable extractor for the `replay_id` field stored in UTF-8 JSON payloads
-- on `apalis.jobs`. Postgres marks `convert_from(bytea, name)` STABLE, so it
-- cannot appear directly in an index expression; setting `search_path` also
-- prevents SQL function inlining so the planner matches the expression index.
CREATE OR REPLACE FUNCTION apalis.replay_job_replay_id(job_bytes bytea)
RETURNS text
LANGUAGE sql
IMMUTABLE
STRICT
PARALLEL SAFE
SET search_path = pg_catalog
AS $$
    SELECT convert_from(job_bytes, 'UTF8')::jsonb ->> 'replay_id'
$$;

-- Partial expression index covering active replay-processing jobs only.
-- Scoping to `job_type = 'rocket-sense:replay-processing'` keeps the index
-- small and guarantees non-JSON payloads from any other job types are never
-- passed to `apalis.replay_job_replay_id`.
CREATE INDEX IF NOT EXISTS apalis_jobs_active_replay_id_idx
    ON apalis.jobs ((apalis.replay_job_replay_id(job)))
    WHERE job_type = 'rocket-sense:replay-processing'
      AND status IN ('Pending', 'Queued', 'Running');
