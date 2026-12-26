import { test, expect } from '@playwright/test';
import type { ChatSession, Persona } from '@kalio/types';
import { API_BASE } from './helpers/test-config';
import { installMockLaunchProfile, selectMockLaunchProfile } from './helpers/mock-launch-profile';

// Regressions: new chats always used the hardcoded persona 'default'; deleting a persona deleted its chats.
test('a chat keeps the persona chosen in the draft and survives when that persona is deleted', async ({ page, request }) => {
  const name = `E2E persona ${Date.now()}`;
  const createdPersona = await request.post(`${API_BASE}/personas`, { data: { name, model: '', systemPrompt: 'Answer briefly.', allowedTools: ['vfs_read'] } });
  expect(createdPersona.ok(), await createdPersona.text()).toBe(true);
  const persona = await createdPersona.json() as Persona;
  await installMockLaunchProfile(page, request);

  await page.goto('/');
  await page.getByTestId('nav-talk').click();
  await page.getByTestId('new-session-btn').click();
  await page.getByRole('combobox', { name: 'Persona' }).click();
  await page.getByRole('option', { name }).click();
  await selectMockLaunchProfile(page);
  await page.getByTestId('welcome-prompt-input').fill('Keep this message.');
  const created = page.waitForResponse((r) => r.request().method() === 'POST' && new URL(r.url()).pathname === '/api/sessions');
  await page.getByTestId('welcome-run-prompt').click();
  const session = await (await created).json() as ChatSession;
  expect(session.personaId).toBe(persona.id);
  const row = page.getByTestId('session-item').filter({ hasText: name });
  await expect(row).toBeVisible();
  await expect(page.getByRole('button', { name: 'Stop agent', exact: true })).toHaveCount(0);

  let question = '';
  page.on('dialog', (dialog) => { question = dialog.message(); void dialog.accept(); });
  await page.getByTestId('nav-mind').click();
  await page.getByRole('button', { name: 'Personas' }).click();
  await page.getByTestId('persona-panel').getByText(name, { exact: true }).first().click();
  await page.getByTestId('persona-delete-btn').click();
  await expect(page.getByTestId('persona-panel').getByText(name)).toHaveCount(0);
  expect(question).toContain('Its chats are kept');

  await page.getByTestId('nav-talk').click();
  await expect(row).toHaveCount(0);
  await page.reload();
  await expect(page.getByTestId('message-list')).toContainText('Keep this message.');
  const saved = await (await request.get(`${API_BASE}/sessions/${session.id}`)).json() as ChatSession;
  expect(saved.personaId).toBe('default');
});
