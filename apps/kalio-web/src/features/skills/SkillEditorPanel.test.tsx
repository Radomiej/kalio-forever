import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Skill } from '@kalio/types';
import { SkillEditorPanel } from './SkillEditorPanel';

const skill: Skill = {
  id: 'skill-a',
  name: 'Manual QA',
  description: 'Check UI behavior',
  prompt: 'Verify the rendered UI.',
  source: 'user',
  createdAt: new Date('2026-05-31T10:00:00Z').getTime(),
  updatedAt: new Date('2026-05-31T10:00:00Z').getTime(),
};

describe('SkillEditorPanel', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('shows an empty selection state without fetching', () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    render(<SkillEditorPanel skillId={null} />);

    expect(screen.getByText('Select a skill to edit')).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('loads a skill and saves edited fields', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === '/api/skills/skill-a' && !init?.method) return response(skill);
      if (url === '/api/skills/skill-a' && init?.method === 'PUT') return response({});
      throw new Error(`Unexpected fetch: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<SkillEditorPanel skillId="skill-a" />);

    const nameInput = await screen.findByTestId('skill-name-input');
    expect(nameInput).toHaveValue('Manual QA');

    fireEvent.change(nameInput, { target: { value: 'Manual QA Pro' } });
    fireEvent.change(screen.getByDisplayValue('Check UI behavior'), { target: { value: 'Check the full user flow' } });
    fireEvent.change(screen.getByDisplayValue('Verify the rendered UI.'), { target: { value: 'Verify FE and BE evidence.' } });
    fireEvent.click(screen.getByTestId('skill-save-btn'));

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith('/api/skills/skill-a', expect.objectContaining({
        method: 'PUT',
        body: JSON.stringify({
          name: 'Manual QA Pro',
          description: 'Check the full user flow',
          prompt: 'Verify FE and BE evidence.',
        }),
      }));
    });
    expect(await screen.findByText('✓ Saved')).toBeInTheDocument();
  });

  it.each([['a server error', async () => new Response('{}', { status: 500 })], ['no connection', async () => { throw new Error('offline'); }]])(
    'keeps the text and says it is not saved after %s', async (_name, save) => {
      vi.spyOn(console, 'error').mockImplementation(() => undefined);
      vi.stubGlobal('fetch', vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => init?.method === 'PUT' ? save() : response(skill)));
      render(<SkillEditorPanel skillId="skill-a" />);
      fireEvent.change(await screen.findByTestId('skill-name-input'), { target: { value: 'My text' } });
      fireEvent.click(screen.getByTestId('skill-save-btn'));
      expect(await screen.findByRole('alert')).toHaveTextContent('Not saved');
      expect(screen.queryByText('✓ Saved')).not.toBeInTheDocument();
      expect(screen.getByTestId('skill-name-input')).toHaveValue('My text');
      expect(screen.getByTestId('skill-save-btn')).toBeEnabled();
    });

  it('says when a skill cannot be opened instead of loading forever', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 500 })));
    render(<SkillEditorPanel skillId="skill-a" />);
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not open this skill');
    expect(screen.queryByText('Loading…')).not.toBeInTheDocument();
  });

  it('offers a way back to the list on small screens', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => response(skill)));
    const onBack = vi.fn();
    render(<SkillEditorPanel skillId="skill-a" onBack={onBack} />);
    await screen.findByTestId('skill-editor');
    fireEvent.click(screen.getByRole('button', { name: 'Back to skills' }));
    expect(onBack).toHaveBeenCalledOnce();
  });
});

function response(data: unknown): Response {
  return {
    ok: true,
    json: async () => data,
  } as Response;
}
