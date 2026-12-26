import { isValidElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { Approval, SessionSnapshot } from '../protocol';
import { ApprovalCard, GraphPanel } from './RunDetails';
import { SessionPanel } from './SessionPanel';

type ButtonProps = { onClick?: () => void; children?: ReactNode };
function buttons(node: ReactNode): ButtonProps[] {
  if (Array.isArray(node)) return node.flatMap(buttons);
  if (!isValidElement<ButtonProps>(node)) return [];
  return [...(node.type === 'button' ? [node.props] : []), ...buttons(node.props.children)];
}

describe('Remote run details', () => {
  it.each(['Kalio could not load this chat.', 'Kalio is offline.'])(
    'preserves the current session error in conversation and graph details: %s', error => {
      const sessionHtml = renderToStaticMarkup(<SessionPanel session={null} error={error} onGraph={vi.fn()} onBack={vi.fn()}/>);
      const graphHtml = renderToStaticMarkup(<GraphPanel session={null} error={error}/>);
      expect(sessionHtml).toContain('Chat unavailable');
      expect(sessionHtml).toContain(error);
      expect(sessionHtml).not.toContain('Loading chat');
      expect(graphHtml).toContain(error);
      expect(graphHtml).not.toContain('Loading graph');
    },
  );

  it('keeps a sent approval pending until the host acknowledges its outcome', () => {
    const approval: Approval = {
      id: 'approval', sessionId: 'session', toolName: 'fs_write', args: {},
      revision: '1', argsSha256: 'digest',
    };
    const html = renderToStaticMarkup(<ApprovalCard approval={approval} disabled pending="request" onDecide={vi.fn()}/>);
    expect(html).toContain('Sending…');
    expect(html.match(/disabled=""/g)).toHaveLength(2);
    expect(html).not.toContain('Settled');
    const settled = renderToStaticMarkup(<ApprovalCard approval={approval} disabled result="Settled" onDecide={vi.fn()}/>);
    expect(settled).toContain('Settled');
    expect(settled).not.toContain('Sending…');
  });

  it('renders approval arguments as fields and keeps technical identifiers in details', () => {
    const approval: Approval = {
      id: 'approval', sessionId: 'session', toolName: 'terminal_spawn',
      args: { command: 'npm.cmd', args: ['run', 'test'], reason: 'Local verification' },
      revision: '1', argsSha256: 'digest',
    };
    const html = renderToStaticMarkup(<ApprovalCard approval={approval} disabled onDecide={vi.fn()}/>);
    expect(html).toContain('Run a command');
    expect(html).toContain('<dt>Command</dt><dd>npm.cmd</dd>');
    expect(html).toContain('<ol><li>run</li><li>test</li></ol>');
    expect(html).toContain('Technical details</summary>');
    expect(html).not.toContain('<pre>');
  });

  it('sends oversized or desktop-only approvals to the computer instead of blaming the connection', () => {
    const approval: Approval = { id: 'a', sessionId: 's', toolName: 'fs_write', args: {}, revision: '1', argsSha256: 'd',
      decisionAvailable: false, availabilityReason: 'desktop_only' };
    const html = renderToStaticMarkup(<ApprovalCard approval={approval} disabled sessionTitle="Release notes" onDecide={vi.fn()}/>);
    expect(html).toContain('Decide this one in Kalio on your computer.');
    expect(html).not.toContain('live connection');
    expect(html).toContain('Release notes');
  });

  it('keeps complete step names, localizes statuses and identifies outgoing transitions', () => {
    const graph: SessionSnapshot['graph'] = {
      available: true,
      nodes: [
        { id: 'qa', label: 'Independent visual quality assurance', type: 'role', status: 'running' },
        { id: 'build', label: 'Verify demo build', type: 'role', status: 'pending' },
      ],
      edges: [{ id: 'e1', source: 'qa', target: 'build', type: 'success' }],
    };
    const html = renderToStaticMarkup(<GraphPanel session={{
      sessionId: 'session', title: 'Imperium', active: true, messages: [], graph,
    }}/>);
    expect(html).toContain('Independent visual quality assurance');
    expect(html).toContain('<span class="chip chip-info">Running</span>');
    expect(html).toMatch(/<\/svg>Verify demo build<small> · success/);
  });

  it('formats JSON tool results and preserves ordinary user messages', () => {
    const html = renderToStaticMarkup(<SessionPanel onGraph={vi.fn()} onBack={vi.fn()} session={{
      sessionId: 'session', title: 'Imperium', active: true,
      graph: { available: false, nodes: [], edges: [] },
      messages: [
        { id: 'user', role: 'user', content: 'Run the tests' },
        { id: 'result', role: 'tool_result', content: '{"exitCode":0,"output":"127 passed"}' },
      ],
    }}/>);
    expect(html).toContain('Run the tests');
    expect(html).toContain('<dt>exitCode</dt><dd>0</dd>');
    expect(html).toContain('<dt>output</dt><dd>127 passed</dd>');
  });

  it('renders replies as Markdown without raw HTML or remote pictures, and says when history is cut', () => {
    const html = renderToStaticMarkup(<SessionPanel onGraph={vi.fn()} onBack={vi.fn()} session={{
      sessionId: 'session', title: 'Docs', active: true, omittedMessages: 12,
      graph: { available: false, reason: 'no_architecture_run', nodes: [], edges: [] },
      messages: [
        { id: 'empty', role: 'assistant', content: ' ' },
        { id: 'reply', role: 'assistant', content: '**Done** <script>x</script>\n\n![plan](https://tracker.example/p.png)\n\n[site](javascript:alert(1))' },
      ],
    }}/>);
    expect(html).toContain('<strong>Done</strong>');
    expect(html).toContain('[Image: plan]');
    expect(html).not.toMatch(/<script|<img|tracker\.example|javascript:/);
    expect(html).toContain('12 earlier messages are available in Kalio.');
    expect(html).toContain('Kalio is working…');
    expect(html.match(/from-kalio/g)).toHaveLength(1);
    expect(html).not.toContain('Graph</button>');
  });

  it('distinguishes tool calls from replies and preserves multiline text results', () => {
    const html = renderToStaticMarkup(<SessionPanel onGraph={vi.fn()} onBack={vi.fn()} session={{
      sessionId: 'session', title: 'Imperium', active: true,
      graph: { available: false, nodes: [], edges: [] },
      messages: [
        { id: 'call', role: 'tool_call', content: '{"path":"src/qa.ts"}' },
        { id: 'result', role: 'tool_result', content: 'first line\n<script>second line</script>' },
      ],
    }}/>);
    expect(html.match(/class="message tool-message"/g)).toHaveLength(2);
    expect(html).toContain('Tool call');
    expect(html).toContain('<dt>Path</dt><dd>src/qa.ts</dd>');
    expect(html).toContain('first line\n&lt;script&gt;second line&lt;/script&gt;');
  });

  it('renders a route decision as the question plus one approve button per option', () => {
    const approval: Approval = {
      id: 'approval', sessionId: 'session', toolName: 'route_decision', args: {}, revision: '1', argsSha256: 'digest',
      kind: 'route_decision', question: 'Which branch next?', options: [{ id: 'build', label: 'Build' }, { id: '__finalize', label: 'Finish' }],
    };
    const onDecide = vi.fn();
    const html = renderToStaticMarkup(<ApprovalCard approval={approval} disabled={false} onDecide={onDecide}/>);
    expect(html).toContain('Choose the next step');
    expect(html).toContain('Which branch next?');
    expect(html).not.toContain('Approve');
    expect(html).not.toContain('Reject');
    const actions = buttons(ApprovalCard({ approval, disabled: false, onDecide }));
    expect(actions.map(button => button.children)).toEqual(['Build', 'Finish']);
    actions[1]!.onClick?.();
    expect(onDecide).toHaveBeenCalledWith('approve', '__finalize');
  });
});
