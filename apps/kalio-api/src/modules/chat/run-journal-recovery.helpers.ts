import { and, eq, inArray, sql } from 'drizzle-orm';
import type { ChatRunPhase, ChatRunStatus } from '@kalio/types';
import { chatRuns } from '../../database/schema';
import type { KalioDrizzleDatabase } from '../../database/sqlite-runtime';

/** Moved to the database layer so the HITL staleness rule shares the same admission order (T-27). */
export { hasNoNewerAdmittedTurn } from '../../database/chat-run-admission.sql';

const ACTIVE_STATUSES: ChatRunStatus[] = ['active'];
const SAFE_LLM_PHASES = new Set<ChatRunPhase>(['queued', 'started', 'llm_streaming']);

/** Restart recovery: only `active` runs become `interrupted_needs_retry`. Returns the recovered count. */
export async function recoverStaleActiveRunRows(db: KalioDrizzleDatabase): Promise<number> {
  const activeRows = await db.select().from(chatRuns).where(inArray(chatRuns.status, ACTIVE_STATUSES));
  if (activeRows.length === 0) return 0;
  const now = new Date();
  const updated = await Promise.all(activeRows.map(async (row) => {
    const safeResume = SAFE_LLM_PHASES.has(row.phase);
    return db
      .update(chatRuns)
      .set({
        status: 'interrupted_needs_retry',
        revision: sql`${chatRuns.revision} + 1`,
        safeResume,
        errorCode: 'BACKEND_RESTART',
        errorMessage: safeResume
          ? 'Backend restarted during LLM streaming. Resume is safe because no tool was running.'
          : 'Backend restarted while a tool was running. Retry manually to avoid duplicate tool execution.',
        updatedAt: now,
        lastHeartbeatAt: now,
      })
      .where(and(eq(chatRuns.id, row.id), eq(chatRuns.status, row.status), eq(chatRuns.revision, row.revision)))
      .returning({ id: chatRuns.id });
  }));
  return updated.reduce((sum, rows) => sum + rows.length, 0);
}
