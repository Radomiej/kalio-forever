import type { ChatMessage } from '@kalio/types';
import { ResponseModelBadge } from '../../components/ResponseModelBadge';

/** Branch transcript preview shown inside an architecture run step; assistant lines carry the recorded model. */
export function BranchTranscriptPreview({ sessionId, messages }: { sessionId: string; messages: ChatMessage[] }) {
  return (
    <div className="space-y-1" data-testid={`architecture-run-branch-transcript-${sessionId}`}>
      {messages.length > 0 ? (
        messages.map((message) => (
          <div key={message.id} className="rounded bg-base-200/65 px-2 py-1">
            <span className="text-base-content/35 mr-1">{message.role === 'user' ? 'User:' : 'Agent:'}</span>
            {message.role === 'assistant' && <span className="mr-1 inline-flex align-middle"><ResponseModelBadge attribution={message.attribution} /></span>}
            <span className="text-base-content/70 whitespace-pre-wrap break-words">{message.content}</span>
          </div>
        ))
      ) : (
        <p className="rounded bg-base-200/65 px-2 py-1 text-base-content/45">
          Branch transcript is loading.
        </p>
      )}
    </div>
  );
}
