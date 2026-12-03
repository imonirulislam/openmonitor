-- Sessions signed in before this instant are refused. NULL = never revoked.
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "sessions_valid_after" timestamp with time zone;
