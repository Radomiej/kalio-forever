import { render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MarkdownViewer } from './MarkdownViewer';

const mermaidMock = vi.hoisted(() => ({
  initialize: vi.fn(),
  render: vi.fn(),
}));

vi.mock('mermaid', () => ({ default: mermaidMock }));

describe('MermaidDiagram via MarkdownViewer', () => {
  beforeEach(() => {
    mermaidMock.initialize.mockClear();
    mermaidMock.render.mockReset();
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  });

  it('renders the mermaid svg for a valid diagram', async () => {
    mermaidMock.render.mockResolvedValue({ svg: '<svg data-x="ok"></svg>' });
    render(<MarkdownViewer content={'```mermaid\ngraph TD; A-->B;\n```'} />);

    const container = await screen.findByTestId('mermaid-diagram');
    expect(container.querySelector('svg[data-x="ok"]')).not.toBeNull();
    expect(mermaidMock.render).toHaveBeenCalledWith(expect.stringMatching(/^mermaid-/), 'graph TD; A-->B;');
    expect(mermaidMock.initialize).toHaveBeenCalledWith(expect.objectContaining({ securityLevel: 'strict', startOnLoad: false }));
    expect(screen.queryByTestId('mermaid-error')).toBeNull();
  });

  it('shows the raw code and an error note when rendering fails', async () => {
    mermaidMock.render.mockRejectedValue(new Error('Parse error'));
    render(<MarkdownViewer content={'```mermaid\ngraph TD; A--\n```'} />);

    expect(await screen.findByTestId('mermaid-error')).toBeInTheDocument();
    expect(document.body.textContent).toContain('graph TD; A--');
    expect(screen.queryByTestId('mermaid-diagram')).toBeNull();
    await waitFor(() => expect(console.warn).toHaveBeenCalled());
  });

  it('leaves non-mermaid code blocks unaffected', async () => {
    render(<MarkdownViewer content={'```ts\nconst a = 1;\n```'} />);

    await waitFor(() => expect(document.body.textContent).toContain('const a = 1;'));
    expect(screen.queryByTestId('mermaid-diagram')).toBeNull();
    expect(screen.queryByTestId('mermaid-error')).toBeNull();
    expect(mermaidMock.render).not.toHaveBeenCalled();
  });
});
