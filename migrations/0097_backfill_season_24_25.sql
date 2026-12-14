-- Reclassify replays recorded on or after the Season 24 / Season 25 go-live
-- instants that were tagged as `f23` before subtr-actor included those season
-- boundaries (2026-09-23 16:00 UTC for S24, 2026-12-14 17:00 UTC for S25).
UPDATE replays
SET season = CASE
    WHEN replay_date >= TIMESTAMPTZ '2026-12-14 17:00:00+00' THEN 'f25'
    WHEN replay_date >= TIMESTAMPTZ '2026-09-23 16:00:00+00' THEN 'f24'
    ELSE season
END
WHERE replay_date >= TIMESTAMPTZ '2026-09-23 16:00:00+00'
  AND (
    (
      replay_date >= TIMESTAMPTZ '2026-12-14 17:00:00+00'
      AND season IS DISTINCT FROM 'f25'
    )
    OR (
      replay_date >= TIMESTAMPTZ '2026-09-23 16:00:00+00'
      AND replay_date < TIMESTAMPTZ '2026-12-14 17:00:00+00'
      AND season IS DISTINCT FROM 'f24'
    )
  );
