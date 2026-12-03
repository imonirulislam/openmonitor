-- A private probe location may only probe its own workspace's monitors.
-- Assignments that crossed workspaces let one tenant's checker read another's
-- monitor config. Shared locations (workspace_id IS NULL) are untouched.
DELETE FROM "probe_location_monitors" plm
USING "probe_locations" pl, "monitors" m
WHERE plm."probe_location_id" = pl."id"
  AND plm."monitor_id" = m."id"
  AND pl."workspace_id" IS NOT NULL
  AND pl."workspace_id" <> m."workspace_id";
--> statement-breakpoint
DELETE FROM "monitor_region_status" mrs
USING "monitors" m
WHERE mrs."monitor_id" = m."id"
  AND NOT EXISTS (
    SELECT 1
    FROM "probe_location_monitors" plm
    JOIN "probe_locations" pl ON pl."id" = plm."probe_location_id"
    WHERE plm."monitor_id" = mrs."monitor_id"
      AND pl."region" = mrs."region"
  )
  AND EXISTS (
    SELECT 1
    FROM "probe_locations" pl
    WHERE pl."region" = mrs."region"
      AND pl."workspace_id" IS NOT NULL
      AND pl."workspace_id" <> m."workspace_id"
  );
