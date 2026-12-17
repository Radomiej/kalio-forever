import { ExternalLink, X } from 'lucide-react';
import type { StoryVisit } from './executionGraphStory.types';
import { formatStoryScore } from './storyVerdict';
import { formatStoryDuration } from './ExecutionGraphStoryCard';

export interface ExecutionGraphStoryPanelProps {
  visit: StoryVisit;
  laneLabel: string;
  sessionId?: string;
  onClose: () => void;
  onOpenSession?: (sessionId: string) => void;
}

/** Pinned side panel for the selected card: the full fix list and everything the fixed card truncates. */
export function ExecutionGraphStoryPanel({ visit, laneLabel, sessionId, onClose, onOpenSession }: ExecutionGraphStoryPanelProps) {
  const verdict = visit.verdict;
  return (
    <aside className="flex w-full shrink-0 flex-col gap-3 overflow-y-auto border-l border-base-300 bg-base-100 p-3 text-xs xl:w-96" data-testid="story-panel">
      <div className="flex items-center gap-2">
        <h3 className="flex-1 truncate text-sm font-semibold">{laneLabel} · round {visit.round}{visit.placeholder ? '' : ` · visit ${visit.ordinal}`}</h3>
        <button type="button" className="btn btn-ghost btn-xs" aria-label="Close details" onClick={onClose}><X size={14} /></button>
      </div>
      <p className="text-base-content/60">
        {visit.state}
        {formatStoryDuration(visit.durationMs) ? ` · ${formatStoryDuration(visit.durationMs)}` : ''}
        {visit.placeholder ? '' : ` · events ${visit.startSequence}–${visit.endSequence ?? visit.lastSequence}`}
      </p>
      {sessionId && onOpenSession && (
        <button type="button" className="btn btn-outline btn-xs gap-1 self-start" onClick={() => onOpenSession(sessionId)}>
          <ExternalLink size={12} /> Open session
        </button>
      )}
      {visit.failureMessage && <p className="whitespace-pre-wrap text-rose-200">{visit.failureMessage}</p>}
      {verdict && (
        <section className="space-y-1.5">
          <h4 className="font-semibold">Verdict: {verdict.state === 'not_parsed' ? 'verdict not parsed' : verdict.state === 'accepted' ? 'accepted' : 'sent back'}</h4>
          {verdict.summary && <p>{verdict.summary}</p>}
          {verdict.decision && <p className="text-base-content/60">Decision: {verdict.decision}</p>}
          {verdict.scores.length > 0 && (
            <ul className="flex flex-wrap gap-1">
              {verdict.scores.map((score) => <li key={score.label} className="badge badge-sm badge-ghost">{score.label} {formatStoryScore(score)}</li>)}
            </ul>
          )}
          {verdict.fixes.length > 0 && (
            <ol className="list-decimal space-y-1.5 pl-4" data-testid="story-panel-fixes">
              {verdict.fixes.map((fix, index) => (
                <li key={`${index}:${fix.text}`}>
                  <span className={fix.severity === 'blocking' ? 'text-rose-300' : 'text-base-content/60'}>{fix.severity ?? 'fix'}</span>
                  {fix.part ? <span className="font-medium"> · {fix.part}</span> : null}
                  {fix.view ? <span className="text-base-content/50"> ({fix.view})</span> : null}
                  {fix.observed && <p className="text-base-content/60">Observed: {fix.observed}</p>}
                  {fix.expected && <p className="text-base-content/60">Expected: {fix.expected}</p>}
                  <p>Change: {fix.text}</p>
                </li>
              ))}
            </ol>
          )}
        </section>
      )}
      {visit.carryOver && (
        <section className="space-y-1">
          <h4 className="font-semibold">Addressing {visit.carryOver.fixes.length} fixes from {visit.carryOver.fromLabel} r{visit.carryOver.fromRound}</h4>
          <ul className="list-disc space-y-1 pl-4">
            {visit.carryOver.fixes.map((fix, index) => <li key={`${index}:${fix.text}`}>{fix.part ? `${fix.part}: ` : ''}{fix.text}</li>)}
          </ul>
        </section>
      )}
      {visit.tools.length > 0 && (
        <section>
          <h4 className="font-semibold">Tools</h4>
          <ul className="space-y-0.5">
            {visit.tools.map((tool) => (
              <li key={tool.name}>{tool.name} ×{tool.count}{tool.failed > 0 ? `, ${tool.failed} failed` : ''}{tool.running > 0 ? `, ${tool.running} running` : ''}</li>
            ))}
          </ul>
        </section>
      )}
      {visit.turnIds.length > 0 && <p className="text-base-content/50">Turns: {visit.turnIds.join(', ')}</p>}
      {visit.renderName && <p>Render: {visit.renderName}</p>}
      {(visit.finalArtifact ?? visit.outputText) && (
        <section>
          <h4 className="font-semibold">{visit.finalArtifact ? 'Final artifact' : 'Hand-over'}</h4>
          <p className="whitespace-pre-wrap text-base-content/80">{visit.finalArtifact ?? visit.outputText}</p>
        </section>
      )}
    </aside>
  );
}
