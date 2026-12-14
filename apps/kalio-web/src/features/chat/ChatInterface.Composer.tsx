import type { ComponentProps } from 'react';
import type { ChatSession } from '@kalio/types';
import { ChatInput } from './ChatInput';
import { WorkflowChildComposerNotice } from './WorkflowChildComposerNotice';
import { isWorkflowChildRuntimeContext } from '../sessions/architectureSessionContext';

type ChatComposerSlotProps = ComponentProps<typeof ChatInput> & { activeSession: ChatSession | null | undefined };

/** T-17: a workflow child session is read-only, so it gets the notice (with Stop) instead of a composer. */
export function ChatComposerSlot({ activeSession, ...inputProps }: ChatComposerSlotProps) {
  if (activeSession && isWorkflowChildRuntimeContext(activeSession.runtimeContext)) {
    return (
      <WorkflowChildComposerNotice
        session={activeSession}
        isStreaming={inputProps.isStreaming ?? false}
        queuedDepth={inputProps.queuedDepth ?? 0}
        onStop={inputProps.onStop ?? (() => undefined)}
      />
    );
  }
  return <ChatInput {...inputProps} />;
}
