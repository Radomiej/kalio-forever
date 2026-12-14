import { useEffect, useRef, type Dispatch, type SetStateAction } from 'react';
import { useSessionStore } from '../../../store/sessionStore';

const DISCARD_NOTICE = /^\d+ queued actions? from the previous chat (?:was|were) not sent\./;

export function discardedUserActionsNotice(count: number): string {
  return count === 1
    ? '1 queued action from the previous chat was not sent. Repeat it there if still needed.'
    : `${count} queued actions from the previous chat were not sent. Repeat them there if still needed.`;
}

/**
 * T-23: a chat switch discards queued RA-App actions (sessionStore.setActiveSession). Shows that once in the
 * chat now open, then consumes the count. Call it after useQueuedUserActionFlush so this notice wins the commit.
 */
export function useDiscardedUserActionNotice(setRecoveryNotice: Dispatch<SetStateAction<string | null>>): void {
  const discarded = useSessionStore((state) => state.discardedUserActionCount);
  const activeSessionId = useSessionStore((state) => state.activeSessionId);
  const previousActiveRef = useRef(activeSessionId);

  useEffect(() => {
    const switched = previousActiveRef.current !== activeSessionId;
    previousActiveRef.current = activeSessionId;
    if (discarded > 0) {
      setRecoveryNotice(discardedUserActionsNotice(discarded));
      useSessionStore.setState((state) => ({ discardedUserActionCount: Math.max(0, state.discardedUserActionCount - discarded) }));
      return;
    }
    // "previous chat" is no longer true after a later switch: drop only this hook's own notice.
    if (switched) setRecoveryNotice((current) => (current !== null && DISCARD_NOTICE.test(current) ? null : current));
  }, [activeSessionId, discarded, setRecoveryNotice]);
}
