import { test, expect } from '@playwright/test';
import { deleteSessionIfExists, selectSession, sendMessageFromComposer } from './helpers/test-config';
import { createExistingMockConversation } from './helpers/existing-mock-conversation';

test('audit events can be read on a phone', async ({ page, request }) => {
  const title = `Phone audit ${Date.now()}`;
  const session = await createExistingMockConversation(request, title);
  try {
    await page.goto('/');
    await page.getByTestId('nav-talk').click();
    await selectSession(page, session.id, title);
    await sendMessageFromComposer(page, 'Phone audit');
    await expect(page.getByTestId('agent-turn-bubble').first()).toBeVisible();

    await page.setViewportSize({ width: 390, height: 844 });
    await page.locator('[data-testid="nav-observe"]:visible').first().click();
    const event = page.getByTestId('audit-events').getByText(title).first();
    await event.scrollIntoViewIfNeeded();
    await expect(event).toBeInViewport({ ratio: 1 });
    // The list has its full height; the page around it scrolls.
    expect(await page.getByTestId('audit-events').evaluate((list) => list.scrollHeight - list.clientHeight)).toBeLessThanOrEqual(1);
  } finally {
    await deleteSessionIfExists(request, session.id);
  }
});
