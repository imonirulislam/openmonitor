-- Fixed-window attempt counters for login, signup, invite acceptance and
-- status-page unlock. One row per (bucket, window); old windows are swept.
CREATE TABLE IF NOT EXISTS "rate_limit_attempts" (
  "key" text NOT NULL,
  "window_start" timestamp with time zone NOT NULL,
  "count" integer DEFAULT 1 NOT NULL,
  CONSTRAINT "rate_limit_attempts_key_window_start_pk" PRIMARY KEY ("key", "window_start")
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "rate_limit_attempts_window_idx" ON "rate_limit_attempts" ("window_start");
