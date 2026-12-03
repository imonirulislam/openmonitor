-- Pre-deploy check for the batch 1 input caps. Read-only: every statement is a
-- SELECT, and the transaction is READ ONLY so a typo cannot write.
--
-- Lists rows stored before the caps existed that are now over them. Such rows
-- still read fine, but the next save of that row is rejected until it is
-- brought under the cap, so fix or contact the owners before deploying.
--
--   psql "$DATABASE_URL" -X -f deploy/precheck-caps.sql
--
-- Each query returns: rule name, workspace, row id, a label, the offending size.
-- Zero rows everywhere means nothing is over. Caps mirror LIMITS in
-- packages/validators/src/index.ts; update both together.

BEGIN TRANSACTION READ ONLY;

-- 1. Monitors: more than 20 request headers.
SELECT 'monitor.headers.count' AS rule, workspace_id, id, slug AS label,
       jsonb_array_length(headers) AS size, 20 AS cap
FROM monitors
WHERE jsonb_typeof(headers) = 'array' AND jsonb_array_length(headers) > 20
ORDER BY size DESC;

-- 2. Monitors: a header name over 128 or value over 8192 characters.
SELECT 'monitor.headers.entry' AS rule, m.workspace_id, m.id, m.slug AS label,
       greatest(length(h->>'key'), length(h->>'value')) AS size,
       CASE WHEN length(h->>'key') > 128 THEN 128 ELSE 8192 END AS cap
FROM monitors m
CROSS JOIN LATERAL jsonb_array_elements(
  CASE WHEN jsonb_typeof(m.headers) = 'array' THEN m.headers ELSE '[]'::jsonb END
) AS h
WHERE length(h->>'key') > 128 OR length(h->>'value') > 8192
ORDER BY size DESC;

-- 3. Monitors: more than 20 assertions.
SELECT 'monitor.assertions.count' AS rule, workspace_id, id, slug AS label,
       jsonb_array_length(assertions) AS size, 20 AS cap
FROM monitors
WHERE jsonb_typeof(assertions) = 'array' AND jsonb_array_length(assertions) > 20
ORDER BY size DESC;

-- 4. Monitors: an assertion key over 128, path over 256 or target over 1024.
--    Status assertions hold a numeric target, which has no length cap.
SELECT 'monitor.assertions.entry' AS rule, m.workspace_id, m.id, m.slug AS label,
       greatest(
         length(a->>'key'),
         length(a->>'path'),
         CASE WHEN jsonb_typeof(a->'target') = 'string' THEN length(a->>'target') END
       ) AS size,
       NULL::int AS cap
FROM monitors m
CROSS JOIN LATERAL jsonb_array_elements(
  CASE WHEN jsonb_typeof(m.assertions) = 'array' THEN m.assertions ELSE '[]'::jsonb END
) AS a
WHERE length(a->>'key') > 128
   OR length(a->>'path') > 256
   OR (jsonb_typeof(a->'target') = 'string' AND length(a->>'target') > 1024)
ORDER BY size DESC;

-- 5. Monitors: request body over 64 KB. Both measures are listed because the
--    cap is applied to the string; bytes show what the checker actually sends.
SELECT 'monitor.body' AS rule, workspace_id, id, slug AS label,
       length(body) AS size, 65536 AS cap, octet_length(body) AS bytes
FROM monitors
WHERE length(body) > 65536 OR octet_length(body) > 65536
ORDER BY bytes DESC;

-- 6. Monitors: URL over 2048 or description over 2000.
SELECT 'monitor.url' AS rule, workspace_id, id, slug AS label, length(url) AS size, 2048 AS cap
FROM monitors WHERE length(url) > 2048
UNION ALL
SELECT 'monitor.description', workspace_id, id, slug, length(description), 2000
FROM monitors WHERE length(description) > 2000
ORDER BY size DESC;

-- 7. Status pages: more than 50 groups.
SELECT 'page.groups.count' AS rule, p.workspace_id, p.id, p.slug AS label,
       count(*) AS size, 50 AS cap
FROM page_component_groups g
JOIN status_pages p ON p.id = g.status_page_id
GROUP BY p.workspace_id, p.id, p.slug
HAVING count(*) > 50
ORDER BY size DESC;

-- 8. Status pages: more than 200 components in one list. A list is one group,
--    or the ungrouped components at the top (group_id IS NULL).
SELECT 'page.list.count' AS rule, p.workspace_id, p.id,
       p.slug || ' / ' || coalesce(g.name, '(ungrouped)') AS label,
       count(*) AS size, 200 AS cap
FROM page_components c
JOIN status_pages p ON p.id = c.status_page_id
LEFT JOIN page_component_groups g ON g.id = c.group_id
GROUP BY p.workspace_id, p.id, p.slug, c.group_id, g.name
HAVING count(*) > 200
ORDER BY size DESC;

-- 9. Status pages: more than 300 components in total.
SELECT 'page.components.count' AS rule, p.workspace_id, p.id, p.slug AS label,
       count(*) AS size, 300 AS cap
FROM page_components c
JOIN status_pages p ON p.id = c.status_page_id
GROUP BY p.workspace_id, p.id, p.slug
HAVING count(*) > 300
ORDER BY size DESC;

-- 10. Status pages: text fields over their caps.
SELECT * FROM (
  SELECT 'page.description' AS rule, workspace_id, id, slug AS label, length(description) AS size, 2000 AS cap
  FROM status_pages WHERE length(description) > 2000
  UNION ALL
  SELECT 'page.custom_css', workspace_id, id, slug, length(custom_css), 20000
  FROM status_pages WHERE length(custom_css) > 20000
  UNION ALL
  SELECT 'page.custom_domain', workspace_id, id, slug, length(custom_domain), 253
  FROM status_pages WHERE length(custom_domain) > 253
  UNION ALL
  SELECT 'page.logo_url', workspace_id, id, slug, length(logo_url), 2048
  FROM status_pages WHERE length(logo_url) > 2048
  UNION ALL
  SELECT 'page.icon_url', workspace_id, id, slug, length(icon_url), 2048
  FROM status_pages WHERE length(icon_url) > 2048
  UNION ALL
  SELECT 'page.homepage_url', workspace_id, id, slug, length(homepage_url), 2048
  FROM status_pages WHERE length(homepage_url) > 2048
  UNION ALL
  SELECT 'page.contact_url', workspace_id, id, slug, length(contact_url), 2048
  FROM status_pages WHERE length(contact_url) > 2048
) AS t
ORDER BY rule, size DESC;

-- 11. Page components: description over 2000.
SELECT 'component.description' AS rule, workspace_id, id, name AS label,
       length(description) AS size, 2000 AS cap
FROM page_components
WHERE length(description) > 2000
ORDER BY size DESC;

-- 12. Incidents, templates, maintenances, heartbeats: long text over its cap.
SELECT * FROM (
  SELECT 'incident_update.message' AS rule, i.workspace_id, u.id, i.title::text AS label, length(u.message) AS size, 5000 AS cap
  FROM incident_updates u JOIN incidents i ON i.id = u.incident_id
  WHERE length(u.message) > 5000
  UNION ALL
  SELECT 'incident_template.message', workspace_id, id, name::text, length(message_template), 5000
  FROM incident_templates WHERE length(message_template) > 5000
  UNION ALL
  SELECT 'maintenance.description', workspace_id, id, title::text, length(description), 2000
  FROM maintenances WHERE length(description) > 2000
  UNION ALL
  SELECT 'maintenance.recurrence_rule', workspace_id, id, title::text, length(recurrence_rule), 200
  FROM maintenances WHERE length(recurrence_rule) > 200
  UNION ALL
  SELECT 'heartbeat.description', workspace_id, id, slug::text, length(description), 2000
  FROM heartbeat_monitors WHERE length(description) > 2000
) AS t
ORDER BY rule, size DESC;

-- 13. Incidents with more than 200 updates.
SELECT 'incident.updates.count' AS rule, i.workspace_id, i.id, i.title AS label,
       count(*) AS size, 200 AS cap
FROM incident_updates u
JOIN incidents i ON i.id = u.incident_id
GROUP BY i.workspace_id, i.id, i.title
HAVING count(*) > 200
ORDER BY size DESC;

-- 14. Notification channels: Slack webhook URL over 512. The URL is a secret,
--     so only its length is shown.
SELECT 'channel.webhook_url' AS rule, workspace_id, id, name AS label,
       length(config->>'webhookUrl') AS size, 512 AS cap
FROM notification_channels
WHERE length(config->>'webhookUrl') > 512
ORDER BY size DESC;

-- 15. Slugs that fail the stored-slug rule (^[a-z0-9-]+$, 1 to 80). These stop
--     resolving on every public lookup, so they matter most.
SELECT * FROM (
  SELECT 'slug.legacy.workspace' AS rule, id AS workspace_id, id, slug AS label, length(slug) AS size
  FROM workspaces WHERE slug !~ '^[a-z0-9-]{1,80}$'
  UNION ALL
  SELECT 'slug.legacy.page', workspace_id, id, slug, length(slug)
  FROM status_pages WHERE slug !~ '^[a-z0-9-]{1,80}$'
  UNION ALL
  SELECT 'slug.legacy.monitor', workspace_id, id, slug, length(slug)
  FROM monitors WHERE slug !~ '^[a-z0-9-]{1,80}$'
  UNION ALL
  SELECT 'slug.legacy.heartbeat', workspace_id, id, slug, length(slug)
  FROM heartbeat_monitors WHERE slug !~ '^[a-z0-9-]{1,80}$'
) AS t
ORDER BY rule, label;

-- 16. Workspace and page slugs that pass the stored rule but fail the rule for
--     new or changed slugs: a DNS label (1 to 63, no dash at either end), not
--     reserved, not starting with "openmonitor". They keep working; the owner
--     just cannot re-save the slug unchanged. The reserved list mirrors
--     packages/db/src/reserved-slugs.ts. The seeded workspace and page are both
--     named "default", which is not reserved.
WITH reserved(slug) AS (
  VALUES ('admin'), ('api'), ('app'), ('assets'), ('auth'), ('cdn'), ('clickhouse'),
         ('dashboard'), ('email'), ('ftp'), ('imap'), ('internal'), ('localhost'),
         ('mail'), ('mx'), ('ns'), ('ns1'), ('ns2'), ('postmaster'), ('root'), ('smtp'),
         ('ssl'), ('static'), ('system'), ('vpn'), ('webmaster'), ('www'), ('abuse'),
         ('account'), ('accounts'), ('billing'), ('blog'), ('checkout'), ('docs'),
         ('help'), ('login'), ('logout'), ('openmonitor'), ('pricing'), ('security'),
         ('signin'), ('signup'), ('status'), ('support'), ('events'), ('monitors'),
         ('unlock'), ('demo'), ('dev'), ('preview'), ('prod'), ('production'),
         ('sandbox'), ('staging'), ('test')
),
slugs AS (
  SELECT 'slug.new.workspace' AS rule, id AS workspace_id, id, slug FROM workspaces
  UNION ALL
  SELECT 'slug.new.page', workspace_id, id, slug FROM status_pages
)
SELECT s.rule, s.workspace_id, s.id, s.slug AS label,
       CASE
         WHEN s.slug !~ '^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$' THEN 'not a DNS label'
         WHEN r.slug IS NOT NULL THEN 'reserved'
         ELSE 'starts with openmonitor'
       END AS reason
FROM slugs s
LEFT JOIN reserved r ON r.slug = s.slug
WHERE s.slug ~ '^[a-z0-9-]{1,80}$'
  AND (
    s.slug !~ '^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$'
    OR r.slug IS NOT NULL
    OR s.slug LIKE 'openmonitor%'
  )
ORDER BY s.rule, s.slug;

ROLLBACK;
