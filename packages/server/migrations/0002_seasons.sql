-- Seasons that have ended, with their final leaderboard. The rows of command_log
-- after the newest last_sequence are the current season. All rows up to it have no
-- meaning any more and are waiting to be deleted.
CREATE TABLE finished_seasons (
  number        integer PRIMARY KEY CHECK (number > 0),
  started_at_ms bigint  NOT NULL CHECK (started_at_ms >= 0),
  ended_at_ms   bigint  NOT NULL CHECK (ended_at_ms >= started_at_ms),
  last_sequence bigint  NOT NULL CHECK (last_sequence >= 0),
  last_trade_id bigint  NOT NULL CHECK (last_trade_id >= 0),
  leaderboard   jsonb   NOT NULL
);

CREATE FUNCTION reject_finished_season_change() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'finished_seasons is append-only';
END;
$$;

CREATE TRIGGER finished_seasons_append_only
BEFORE UPDATE OR DELETE OR TRUNCATE ON finished_seasons
FOR EACH STATEMENT EXECUTE FUNCTION reject_finished_season_change();

-- The log of the current season stays append-only. Only rows of a season whose
-- end is on record can be deleted.
DROP TRIGGER command_log_append_only ON command_log;

CREATE TRIGGER command_log_append_only
BEFORE UPDATE OR TRUNCATE ON command_log
FOR EACH STATEMENT EXECUTE FUNCTION reject_command_log_change();

CREATE FUNCTION protect_current_season() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (
    SELECT FROM deleted
    WHERE sequence > (SELECT coalesce(max(last_sequence), 0) FROM finished_seasons)
  ) THEN
    RAISE EXCEPTION 'command_log is append-only';
  END IF;
  RETURN NULL;
END;
$$;

CREATE TRIGGER command_log_keep_current_season
AFTER DELETE ON command_log
REFERENCING OLD TABLE AS deleted
FOR EACH STATEMENT EXECUTE FUNCTION protect_current_season();
