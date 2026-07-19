import { normalizeOptionalString } from "openclaw/plugin-sdk/string-coerce-runtime";

/**
 * Pick the target OpenClaw should report after a browser operation.
 *
 * Identity contract:
 * - The backend (Playwright page CDP session, extension relay, or Chrome MCP)
 *   owns the operation outcome. Route code never infers identity from tab
 *   lists, URL cardinality, sole remaining tabs, or newly appeared targets.
 * - When the backend reports an operation-owned target id, that is returned.
 * - When the backend reports nothing (page closed or detached), the acted-on
 *   identity is returned so callers require a fresh selection.
 *
 * Extension-relay stable tab identity vs volatile attachment identity, and
 * Chrome MCP existing-session operation outcomes, are deferred to their backend
 * owners; those paths currently keep the acted-on id until wired.
 */
export function resolveOperationTargetOutcome(opts: {
  actedOnTargetId: string;
  operationTargetId?: string | null;
}): string {
  const owned = normalizeOptionalString(opts.operationTargetId) ?? "";
  return owned || opts.actedOnTargetId;
}
