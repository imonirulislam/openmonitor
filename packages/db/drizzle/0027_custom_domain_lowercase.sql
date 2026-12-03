-- Hostnames are case-insensitive but the unique index is not, so "Status.Acme.com"
-- could shadow "status.acme.com". The oldest row of each such group keeps the
-- domain; lowercasing the rest would otherwise trip the unique index.
UPDATE "status_pages" sp
SET "custom_domain" = NULL
WHERE sp."custom_domain" IS NOT NULL
  AND EXISTS (
    SELECT 1
    FROM "status_pages" o
    WHERE o."id" <> sp."id"
      AND lower(o."custom_domain") = lower(sp."custom_domain")
      AND (o."created_at", o."id") < (sp."created_at", sp."id")
  );
--> statement-breakpoint
UPDATE "status_pages"
SET "custom_domain" = lower("custom_domain")
WHERE "custom_domain" <> lower("custom_domain");
