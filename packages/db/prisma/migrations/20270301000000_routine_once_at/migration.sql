-- Additive: the previous release never reads or writes this column.
ALTER TABLE "routines" ADD COLUMN "onceAt" TIMESTAMP(3);

-- Whatever code turns a one-time routine off or runs it, the time it was set for stays known.
CREATE OR REPLACE FUNCTION keep_routine_once_at() RETURNS trigger
LANGUAGE plpgsql AS $keep$
BEGIN
  NEW."onceAt" := OLD."nextRunAt";
  RETURN NEW;
END;
$keep$;
DROP TRIGGER IF EXISTS routines_keep_once_at ON routines;
CREATE TRIGGER routines_keep_once_at BEFORE UPDATE OF "nextRunAt" ON routines
FOR EACH ROW WHEN (
  OLD.crons = ARRAY['@once'] AND NEW.crons = ARRAY['@once']
  AND OLD."nextRunAt" IS NOT NULL AND NEW."nextRunAt" IS NULL
)
EXECUTE FUNCTION keep_routine_once_at();
