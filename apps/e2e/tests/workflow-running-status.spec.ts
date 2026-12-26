import { test, expect } from '@playwright/test';
import { API_BASE, deleteSessionIfExists, selectArchitectureInComposer } from './helpers/test-config';
import { createLocalTitleProvider } from './helpers/local-title-provider';
import { createWorkflowRoleProfiles } from './helpers/workflow-role-profiles';

test('a running workflow keeps Stop and "Running" on the host chat between steps and after F5', async ({ page, request }) => {
  test.setTimeout(90_000);
  // Each role answers after 2 s, so the run has several quiet gaps in which the state used to fall back to idle.
  const provider = await createLocalTitleProvider(request, 2_000);
  let roles: Awaited<ReturnType<typeof createWorkflowRoleProfiles>> | undefined;
  let hostId: string | null = null;
  try {
    roles = await createWorkflowRoleProfiles(request, 'strategic-decision-council', provider.executionProfileId);
    const slotOverrides = roles.slotOverrides;
    await page.route('**/api/architecture-runs/async', async route => {
      await route.continue({ postData: JSON.stringify({ ...route.request().postDataJSON(), slotOverrides }) });
    });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/');
    await page.getByTestId('nav-talk').click();
    await page.getByTestId('new-session-btn').click();
    await selectArchitectureInComposer(page, 'strategic-decision-council');
    await page.getByRole('combobox', { name: 'Provider and model', exact: true }).fill(provider.model);
    await page.getByRole('option').filter({ hasText: provider.model }).click();
    await page.getByTestId('welcome-prompt-input').fill('Evaluate the project architecture.');
    const launched = page.waitForResponse(response =>
      response.request().method() === 'POST' && new URL(response.url()).pathname === '/api/architecture-runs/async');
    await page.getByTestId('welcome-run-prompt').click();
    const { id: runId } = await (await launched).json() as { id: string };
    hostId = await page.evaluate(() => window.sessionStorage.getItem('kalio:last-active-session-id'));

    const isRunning = async () => {
      const { status } = await (await request.get(`${API_BASE}/architecture-runs/${runId}`)).json() as { status: string };
      return status === 'queued' || status === 'running';
    };
    const stopButton = page.getByTestId('chat-stop-btn');
    const runStatus = page.getByTestId('canvas-run-status');
    await expect(stopButton).toBeVisible({ timeout: 10_000 });
    if (!await runStatus.isVisible()) await page.getByTestId('canvas-toggle').click();

    /** Compares the screen with the backend; a sample counts only if the run was active before and after it. */
    const sampleWhileRunning = async (durationMs: number) => {
      const wrong: string[] = [];
      let samples = 0;
      const end = Date.now() + durationMs;
      while (Date.now() < end && await isRunning()) {
        const seen = `stop=${await stopButton.isVisible()} status=${(await runStatus.innerText()).trim()}`;
        if (!await isRunning()) break;
        samples += 1;
        if (seen !== 'stop=true status=Running') wrong.push(seen);
      }
      return { samples, wrong };
    };

    const beforeReload = await sampleWhileRunning(4_000);
    expect(beforeReload.wrong).toEqual([]);
    expect(beforeReload.samples).toBeGreaterThan(5);

    await page.reload();
    await expect(stopButton).toBeVisible({ timeout: 10_000 });
    const afterReload = await sampleWhileRunning(30_000);
    expect(afterReload.wrong).toEqual([]);
    expect(afterReload.samples).toBeGreaterThan(0);

    await expect.poll(isRunning, { timeout: 30_000 }).toBe(false);
    await expect(stopButton).toBeHidden({ timeout: 10_000 });
    await expect(runStatus).toHaveText('Idle');
  } finally {
    try {
      if (hostId) await deleteSessionIfExists(request, hostId);
    } finally {
      try { await roles?.close(); } finally { await provider.close(); }
    }
  }
});
