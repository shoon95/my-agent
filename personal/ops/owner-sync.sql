-- Separate from the application schema. One pending, Mac-encrypted password
-- per owner. A change and its delivery record must commit together.
BEGIN;
CREATE SCHEMA IF NOT EXISTS personal_owner;
REVOKE ALL ON SCHEMA personal_owner FROM PUBLIC;
CREATE TABLE IF NOT EXISTS personal_owner.delivery (
  owner_id text PRIMARY KEY REFERENCES public."user"(id) ON DELETE CASCADE,
  version uuid NOT NULL UNIQUE,
  sealed text NOT NULL
);
REVOKE ALL ON personal_owner.delivery FROM PUBLIC;
GRANT USAGE ON SCHEMA personal_owner TO rakazo_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON personal_owner.delivery TO rakazo_app;
COMMIT;
