import { expect, test } from '@playwright/test';
import { API_BASE, deleteSessionIfExists, selectSession } from './helpers/test-config';

// Offline replay adapter: native-shaped requests, no Codex process or command execution.
test.describe('Native approval replay', () => {
  for (const decision of ['approve', 'reject'] as const) {
    test(`keeps the complete command after F5 in chat and Ongoing actions (${decision})`, async ({ page, request }, testInfo) => {
      const suffix = `${Date.now()}-${decision}`;
      const title = `Native approval replay ${suffix}`;
      const requestId = `native-replay-${suffix}`;
      const command = `Write-Output '${'approval-command-context-'.repeat(12)}END-OF-COMMAND'`;
      const response = await request.post(`${API_BASE}/sessions`, {
        data: { personaId: 'default', title },
      });
      expect(response.ok()).toBeTruthy();
      const session = await response.json() as { id: string };

      try {
        const seed = await request.post(`${API_BASE}/test-support/tool-confirmations/seed-replay`, {
          data: {
            sessionId: session.id, requestId, toolCallId: `native-call-${suffix}`,
            toolName: 'codex_native:item/commandExecution/requestApproval',
            args: { method: 'item/commandExecution/requestApproval', params: { command, cwd: 'C:/fixture-project' } },
            promptMessage: 'Offline native approval replay fixture.',
            assistantMessage: 'Waiting for a native command approval.', timeoutMs: 0,
          },
        });
        expect(seed.ok()).toBeTruthy();
        // Native Codex requests have no dynamic assistant.toolCalls entry. Model that
        // transcript shape while keeping server approval/replay and decisions real.
        await page.route(`**/api/sessions/${session.id}/messages*`, async route => {
          const history = await route.fetch();
          const messages = await history.json() as Array<Record<string, unknown>>;
          await route.fulfill({ response: history, json: messages.map(message => {
            if (message['role'] !== 'assistant') return message;
            const nativeMessage = { ...message };
            delete nativeMessage['toolCalls'];
            return nativeMessage;
          }) });
        });
        await page.goto('/');
        await page.getByTestId('nav-talk').click();
        await selectSession(page, session.id, title);
        const confirm = page.getByTestId('message-list').getByTestId('confirmation-confirm-btn');
        await expect(confirm).toBeVisible();
        await expect(page.getByTestId('chat-pending-approvals')).toBeVisible();
        await expect(page.getByTestId('message-list').getByTestId('args-expanded')).toContainText(command);

        await page.reload();
        await page.getByTestId('nav-talk').click();
        await selectSession(page, session.id, title);
        await expect(confirm).toBeVisible();
        await expect(page.getByTestId('chat-pending-approvals')).toBeVisible();
        await expect(page.getByTestId('message-list').getByTestId('args-expanded')).toContainText(command);
        await page.screenshot({ path: testInfo.outputPath('chat-after-reload.png'), fullPage: true });

        await page.getByTestId('nav-home').click();
        const inbox = page.getByTestId('home-hitl-inbox');
        await expect(inbox.getByText('Ongoing actions')).toBeVisible();
        await expect(page.getByTestId(`home-hitl-summary-${requestId}`)).toContainText(command);
        await expect(page.getByTestId(`home-hitl-${decision}-${requestId}`)).toBeVisible();
        await page.reload();
        await page.getByTestId('nav-home').click();
        const action = page.getByTestId(`home-hitl-${decision}-${requestId}`);
        await expect(action).toBeVisible();
        await expect(page.getByTestId(`home-hitl-summary-${requestId}`)).toContainText(command);
        await page.screenshot({ path: testInfo.outputPath('ongoing-after-reload.png'), fullPage: true });
        await action.focus();
        await expect(action).toBeFocused();
        await action.press('Enter');
        await expect(action).toHaveCount(0);

        await page.getByTestId('nav-talk').click();
        await selectSession(page, session.id, title);
        await expect(confirm).toHaveCount(0);
        await page.reload();
        await page.getByTestId('nav-talk').click();
        await selectSession(page, session.id, title);
        await expect(confirm).toHaveCount(0);
      } finally {
        await deleteSessionIfExists(request, session.id);
      }
    });
  }
});
