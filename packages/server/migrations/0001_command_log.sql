-- Every command the exchange has ever processed, in processing order. All other
-- state is rebuilt from this table.
CREATE TABLE command_log (
  sequence       bigint   PRIMARY KEY CHECK (sequence > 0),
  -- Format of the payload.
  version        smallint NOT NULL CHECK (version > 0),
  recorded_at_ms bigint   NOT NULL CHECK (recorded_at_ms >= 0),
  payload        jsonb    NOT NULL
);

CREATE FUNCTION reject_command_log_change() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'command_log is append-only';
END;
$$;

CREATE TRIGGER command_log_append_only
BEFORE UPDATE OR DELETE OR TRUNCATE ON command_log
FOR EACH STATEMENT EXECUTE FUNCTION reject_command_log_change();
