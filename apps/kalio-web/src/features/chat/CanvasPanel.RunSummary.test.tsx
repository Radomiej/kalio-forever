import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { CanvasRunSummary } from './CanvasPanel.RunSummary';

describe('CanvasRunSummary', () => {
  it('shows idle status and hides budget and agents when there is nothing to report', () => {
    render(<CanvasRunSummary phase="idle" childCounts={{ subagents: 0, cli: 0, flows: 0 }} />);
    expect(screen.getByTestId('canvas-run-status')).toHaveTextContent('Idle');
    expect(screen.queryByRole('progressbar')).not.toBeInTheDocument();
    expect(screen.queryByTestId('canvas-run-agents')).not.toBeInTheDocument();
  });

  it('shows waiting status, tool budget and agent counts for a live run', () => {
    render(
      <CanvasRunSummary
        phase="awaiting_confirmation"
        toolBudget={{ usedIterations: 18, currentLimit: 40 }}
        childCounts={{ subagents: 2, cli: 1, flows: 0 }}
      />,
    );
    expect(screen.getByTestId('canvas-run-status')).toHaveTextContent('Waiting for you');
    expect(screen.getByText('18 / 40')).toBeInTheDocument();
    expect(screen.getByRole('progressbar', { name: 'Tool budget' })).toHaveAttribute('value', '18');
    expect(screen.getByTestId('canvas-run-agents')).toHaveTextContent('2 sub-agents · 1 CLI agent');
  });

  it('shows running for active phases', () => {
    render(<CanvasRunSummary phase="running_tool" childCounts={{ subagents: 0, cli: 0, flows: 1 }} />);
    expect(screen.getByTestId('canvas-run-status')).toHaveTextContent('Running');
    expect(screen.getByTestId('canvas-run-agents')).toHaveTextContent('1 AgentFlow');
  });
});
