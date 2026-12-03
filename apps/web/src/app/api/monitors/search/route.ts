import { and, asc, db, eq, ilike, schema, sql } from "@openmonitor/db";
import { escapeLike, pagination, searchQuery, uuid } from "@openmonitor/validators";
import { type NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getCurrentWorkspaceOrNull } from "~/lib/workspace";

const statusPriority = sql`CASE ${schema.monitors.currentStatus}
  WHEN 'down' THEN 0
  WHEN 'degraded' THEN 1
  WHEN 'unknown' THEN 2
  ELSE 3
END`;

const querySchema = z.object({
  q: searchQuery,
  statusPageId: z.preprocess((v) => v || undefined, uuid.optional()),
  ...pagination,
});

export async function GET(req: NextRequest) {
  const ws = await getCurrentWorkspaceOrNull();
  if (!ws) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const { workspaceId } = ws;

  const params = new URL(req.url).searchParams;
  const parsed = querySchema.safeParse({
    q: params.get("q"),
    statusPageId: params.get("statusPageId"),
    offset: params.get("offset"),
    limit: params.get("limit"),
  });
  if (!parsed.success) return NextResponse.json({ error: "invalid query" }, { status: 400 });
  const { q, statusPageId, offset, limit } = parsed.data;

  const conn = db();
  const conditions = [eq(schema.monitors.workspaceId, workspaceId)];
  if (q) conditions.push(ilike(schema.monitors.name, `%${escapeLike(q)}%`));

  const select = {
    id: schema.monitors.id,
    name: schema.monitors.name,
    status: schema.monitors.currentStatus,
  };

  const rows = statusPageId
    ? await conn
        .select(select)
        .from(schema.monitors)
        .innerJoin(schema.pageComponents, eq(schema.pageComponents.monitorId, schema.monitors.id))
        .where(
          and(
            ...conditions,
            eq(schema.pageComponents.statusPageId, statusPageId),
            eq(schema.pageComponents.workspaceId, workspaceId),
          ),
        )
        .orderBy(statusPriority, asc(schema.monitors.name))
        .limit(limit + 1)
        .offset(offset)
    : await conn
        .select(select)
        .from(schema.monitors)
        .where(and(...conditions))
        .orderBy(statusPriority, asc(schema.monitors.name))
        .limit(limit + 1)
        .offset(offset);

  const hasMore = rows.length > limit;
  const monitors = hasMore ? rows.slice(0, limit) : rows;
  return NextResponse.json({ monitors, hasMore });
}
