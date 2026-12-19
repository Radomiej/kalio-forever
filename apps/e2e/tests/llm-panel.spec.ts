import { test, expect, type Page } from '@playwright/test';
import { API_BASE, getActiveCredentialId, restoreActiveCredential } from './helpers/test-config';

// ── Helper: open Settings → LLM Providers tab ─────────────────────────────────
async function openLLMPanel(page: Page) {
  await page.goto('/');
  await page.getByTestId('nav-settings').click();
  await expect(page.getByTestId('settings-modal')).toBeVisible();
  await page.getByTestId('settings-tab-llm').click();
  await expect(page.getByTestId('llm-panel')).toBeVisible();
  await expect(page.getByTestId('add-provider-btn')).toBeVisible({ timeout: 10_000 });
}

// ── Helper: clean up a credential by id via API ───────────────────────────────
async function deleteCredential(page: Page, id: string) {
  await page.request.delete(`${API_BASE}/credentials/${id}`);
}

// ── Tests ─────────────────────────────────────────────────────────────────────
test.describe('LLMPanel E2E', () => {
  test('LLM panel is visible when settings modal is opened', async ({ page }) => {
    await openLLMPanel(page);
    await expect(page.getByTestId('llm-panel')).toBeVisible();
  });

  test('"Add Provider" button opens the add form', async ({ page }) => {
    await openLLMPanel(page);
    await expect(page.getByTestId('add-provider-form')).not.toBeVisible();
    await page.getByTestId('add-provider-btn').click();
    await expect(page.getByTestId('add-provider-form')).toBeVisible();
  });

  test('can fill in name, provider, apiKey, model', async ({ page }) => {
    await openLLMPanel(page);
    await page.getByTestId('add-provider-btn').click();

    await page.getByRole('textbox', { name: /name/i }).fill('E2E Test Key');
    await page.getByRole('button', { name: 'DeepSeek' }).click();
    await page.getByTestId('add-provider-apikey').fill('sk-e2e-test');
    const modelInput = page.getByTestId('add-provider-model');
    await expect(modelInput).toHaveValue('deepseek-reasoner');
    await modelInput.fill('deepseek-chat');

    // Verify values are set
    await expect(page.getByRole('textbox', { name: /name/i })).toHaveValue('E2E Test Key');
    await expect(page.getByTestId('add-provider-model')).toHaveValue('deepseek-chat');
  });

  test('cancel button closes the form without adding', async ({ page }) => {
    await openLLMPanel(page);
    const initialRows = await page.getByTestId(/^provider-row-/).count();
    await page.getByTestId('add-provider-btn').click();
    await page.getByRole('button', { name: 'Cancel' }).click();
    await expect(page.getByTestId('add-provider-form')).not.toBeVisible();
    await expect(page.getByTestId('add-provider-btn')).toBeVisible();
    expect(await page.getByTestId(/^provider-row-/).count()).toBe(initialRows);
  });

  test('after adding, credential appears in list', async ({ page }) => {
    await openLLMPanel(page);
    await page.getByTestId('add-provider-btn').click();

    await page.getByRole('textbox', { name: /name/i }).fill('E2E Ollama');
    await page.getByRole('button', { name: 'Ollama' }).click();
    await page.getByTestId('add-provider-apikey').fill('local');
    await page.getByTestId('add-provider-submit').click();

    // Scope to provider rows: the "E2E Ollama saved" toast also contains the name.
    const row = page.getByTestId(/^provider-row-/).filter({ hasText: 'E2E Ollama' }).first();
    await expect(row).toBeVisible({ timeout: 5000 });
    await expect(page.getByTestId('llm-panel-toast')).toContainText('E2E Ollama');

    // cleanup
    const testId = await row.getAttribute('data-testid');
    if (testId) await deleteCredential(page, testId.replace('provider-row-', ''));
  });

  test('activating a credential shows the active badge', async ({ page }) => {
    // Create a credential via API first
    const res = await page.request.post(`${API_BASE}/credentials`, {
      data: { name: 'E2E Activate Test', provider: 'ollama', apiKey: 'local', model: 'llama3.2' },
    });
    const cred = await res.json() as { id: string };

    try {
      await openLLMPanel(page);
      const row = page.getByTestId(`provider-row-${cred.id}`);
      await expect(row).toBeVisible();

      // Click the activate button (first button in row = circle/checkmark)
      await row.locator('button').first().click();
      // Settled state under the forced-env E2E stack: selected, but reported as not in use.
      await expect(row.getByTestId(`provider-badge-not-in-use-${cred.id}`)).toBeVisible({ timeout: 5000 });
      expect(await getActiveCredentialId(page.request)).toBe(cred.id);
    } finally {
      await deleteCredential(page, cred.id);
    }
  });

  test('saved provider stays selected after F5, is reported not in use under forced env, and mock is a notice', async ({ page }) => {
    if (!process.env['DATABASE_PATH']?.replaceAll('\\', '/').includes('playwright-stack/')) {
      throw new Error('Provider persistence fixture requires isolated Playwright storage');
    }
    const previousActiveId = await getActiveCredentialId(page.request);
    let credentialId: string | null = null;
    try {
      const clearResponse = await page.request.delete(`${API_BASE}/credentials/active`);
      expect(clearResponse.ok()).toBeTruthy();
      const configResponse = await page.request.get(`${API_BASE}/llm/config`);
      expect(configResponse.ok()).toBeTruthy();
      const config = await configResponse.json() as { provider: string };
      expect(config.provider).toBe('mock');

      const res = await page.request.post(`${API_BASE}/credentials`, {
        data: {
          name: 'E2E Env Fallback Test',
          provider: 'ollama',
          apiKey: 'local',
          model: 'e2e-saved-model-switch-check',
        },
      });
      expect(res.ok()).toBeTruthy();
      const cred = await res.json() as { id: string };
      credentialId = cred.id;

      await openLLMPanel(page);
      const row = page.getByTestId(`provider-row-${cred.id}`);
      await expect(row).toBeVisible();

      await row.locator('button').first().click();
      // The E2E stack forces the env provider (KALIO_FORCE_ENV_LLM=1), so the saved provider is selected but the
      // server keeps running mock: Settings must say so instead of claiming the saved provider is in use.
      await expect(row.getByTestId(`provider-badge-not-in-use-${cred.id}`)).toBeVisible({ timeout: 5000 });
      await expect(page.getByTestId('provider-not-in-use-banner')).toBeVisible();
      await page.getByTestId('settings-tab-runtime').click();
      await expect(page.getByTestId('model-selector')).toHaveValue('mock');

      await page.getByTestId('settings-tab-llm').click();
      // GET /api/llm/env-default reports the (test-only mock) environment provider independently of the saved
      // provider in use, so the server-default slot is always populated: for mock it is the non-selectable notice.
      await expect(page.getByTestId('provider-env-mock')).toBeVisible();
      await expect(page.getByTestId('provider-row-env')).toHaveCount(0);
      await expect(page.getByTestId('provider-activate-env')).toHaveCount(0);
      await page.reload();
      await openLLMPanel(page);
      await expect(row.getByTestId(`provider-badge-not-in-use-${cred.id}`)).toBeVisible();
      expect(await getActiveCredentialId(page.request)).toBe(cred.id);
      // After F5 the env default is still known (no session history needed): notice stays, mock is never selectable.
      await expect(page.getByTestId('provider-env-mock')).toBeVisible();
      await expect(page.getByTestId('provider-row-env')).toHaveCount(0);
      await expect(page.getByTestId('provider-activate-env')).toHaveCount(0);
      await page.getByTestId('settings-tab-runtime').click();
      await expect(page.getByTestId('model-selector')).toHaveValue('mock');
    } finally {
      await restoreActiveCredential(page.request, previousActiveId);
      if (credentialId) await deleteCredential(page, credentialId);
    }
  });

  test('deleting a credential removes it from the list', async ({ page }) => {
    const res = await page.request.post(`${API_BASE}/credentials`, {
      data: { name: 'E2E Delete Test', provider: 'ollama', apiKey: 'local', model: 'llama3.2' },
    });
    const cred = await res.json() as { id: string };

    await openLLMPanel(page);
    const row = page.getByTestId(`provider-row-${cred.id}`);
    await expect(row).toBeVisible({ timeout: 10_000 });

    // Click the trash/delete button (last button in row)
    await row.locator('button').last().click();
    await expect(row).not.toBeVisible({ timeout: 5000 });
  });

  test('context window slider updates the badge value', async ({ page }) => {
    await openLLMPanel(page);
    await page.getByTestId('settings-tab-runtime').click();
    const slider = page.getByTestId('context-window-slider');
    await expect(slider).toBeVisible();

    // The slider stays disabled until the saved value loads; pressing earlier lost the Home press under load.
    await expect(slider).toBeEnabled({ timeout: 10_000 });
    await slider.press('Home');
    for (let step = 0; step < 15; step += 1) {
      await slider.press('ArrowRight');
    }

    await expect(page.getByTestId('context-window-value')).toHaveText(/64k/, { timeout: 3000 });
  });
});
