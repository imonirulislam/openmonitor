import { db, schema } from "@openmonitor/db";
import { LIMITS } from "@openmonitor/validators";

export type AuditTarget =
  | "monitor"
  | "incident"
  | "maintenance"
  | "channel"
  | "user"
  | "probe_location";

/** A `CurrentWorkspace` satisfies this, so callers can pass `actor: ws`. */
export type AuditActor = {
  userId?: string | null;
  id?: string | null;
  email?: string | null;
};

const ACTION_MAX = 100;
const LABEL_MAX = 200;

/**
 * logAudit — write a row to audit_logs from a server action.
 *
 * The workspace and actor come from the caller, never from the session: the
 * JWT carries the workspace the user signed in to, which is not the one they
 * are acting in after a switch. With no workspace the row is skipped.
 *
 * Best-effort: a failed write is logged and swallowed so the primary action
 * still succeeds.
 */
export async function logAudit(args: {
  workspaceId: string;
  actor: AuditActor | null;
  action: string;
  targetType: AuditTarget;
  targetId?: string | null;
  targetLabel?: string | null;
  metadata?: Record<string, unknown>;
}): Promise<void> {
  try {
    if (!args.workspaceId) {
      console.error(`audit log skipped, no workspace: ${args.action}`);
      return;
    }
    await db()
      .insert(schema.auditLogs)
      .values({
        workspaceId: args.workspaceId,
        actorId: args.actor?.userId ?? args.actor?.id ?? null,
        actorEmail: args.actor?.email?.slice(0, LIMITS.email) ?? null,
        action: args.action.slice(0, ACTION_MAX),
        targetType: args.targetType,
        targetId: args.targetId ?? null,
        targetLabel: args.targetLabel?.slice(0, LABEL_MAX) ?? null,
        metadata: args.metadata ?? null,
      });
  } catch (err) {
    console.error("audit log failed:", err);
  }
}
