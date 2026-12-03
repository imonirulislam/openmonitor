# apps/status-page — Public status page (Next.js 15)

Public, read-only. Calls `apps/api` for data; never touches the database directly.

## Why it's separate from `apps/web`

Different blast radius and traffic profile:
- This page must stay up *during* incidents — it's where customers go to find out what's wrong.
- It's cacheable and high-throughput; admin is private and low-throughput.
- Deploying the admin app should never put the public page at risk.

## Data flow

- All reads go through `@openmonitor/api-client` against `API_URL` (server-side).
- The browser talks to this origin only (`connect-src 'self'`). Its one fetch, the history
  refetch in the visitor's timezone, goes to `/api/history`, which proxies to the API.
- `/api/history` is not a general proxy: fixed upstream and path, the host is the request's
  own, and `lib/history-query.ts` validates the rest. Keep it that way.
- The unlock token lives in an httpOnly cookie and is sent to the API as a bearer header.
  Never pass it to a client component or put it in a URL.
- The image is built without env. Read `API_URL` / `NEXT_PUBLIC_API_URL` through
  `lib/runtime-env.ts`; a literal `process.env.NEXT_PUBLIC_X` is frozen at build time.
  `NEXT_PUBLIC_API_URL` is only the public origin for the footer's RSS link.
- `revalidate = 30` on the home page — at most one DB hit every 30s per node.
- No mutations. The one server action is the password unlock form, which sets a cookie.

## Conventions

- Don't import from `@openmonitor/db` here. The boundary is the API. If you need a new shape,
  add it to `apps/api/src/routes/status.ts` and `@openmonitor/api-client`.
- Don't add auth beyond the page password. Tenant CSS is re-checked with `isSafeCss` at the
  `<style>` sink and dropped whole when it fails.
- Don't fetch from the client unless absolutely necessary — server components are cheaper and
  cache better. If you need live updates, use server-sent events from the API or a polling
  client component, but consider whether 30s revalidate is good enough first.

## Theming

Customize `NEXT_PUBLIC_STATUS_TITLE` and `NEXT_PUBLIC_STATUS_DESCRIPTION`. For a real custom
theme, edit `globals.css` and the Tailwind classes — there's no theming system yet, on
purpose. Add one when there's a second brand to support.
