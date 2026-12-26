import { test, expect } from '@playwright/test';
import { deleteSessionIfExists, selectArchitectureInComposer, selectSession, sendMessageFromComposer } from './helpers/test-config';
import { createExistingMockConversation } from './helpers/existing-mock-conversation';

test('chat controls remain reachable on narrow phones and desktop', async ({ page, request }) => {
  const title = `Responsive chat ${Date.now()}`;
  const session = await createExistingMockConversation(request, title);
  try {
    await page.goto('/');
    await page.getByTestId('nav-talk').click();
    await page.getByTestId('new-session-btn').click();
    await selectArchitectureInComposer(page, 'strategic-decision-council');
    for (const width of [390, 320, 1440]) {
      await page.setViewportSize({ width, height: 844 });
      const settings = page.getByRole('button', { name: 'Conversation settings', exact: true });
      if (width < 1024) {
        await expect(settings).toBeVisible();
        if (await settings.getAttribute('aria-expanded') === 'false') await settings.click();
      }
      await expect(page.getByTestId('welcome-architecture-select')).toBeVisible();
      const picker = page.getByTestId('welcome-architecture-select');
      await picker.scrollIntoViewIfNeeded();
      await expect(picker).toBeInViewport({ ratio: 1 });
      await expect(picker).toHaveValue('strategic-decision-council');
      await page.screenshot({ path: test.info().outputPath(`draft-${width}.png`), fullPage: true });
    }
    const showConversations = page.getByRole('button', { name: 'Show conversations', exact: true });
    if (await showConversations.isVisible()) await showConversations.click();
    await selectSession(page, session.id, title);
    await expect(page.getByTestId('chat-architecture-select')).toHaveCount(0);
    await sendMessageFromComposer(page, 'Mobile layout regression');
    await expect(page.getByTestId('agent-turn-bubble').first()).toBeVisible();
    await expect(page.getByTestId('chat-stop-btn')).toBeHidden();

    for (const width of [390, 320, 1440]) {
      await page.setViewportSize({ width, height: 844 });
      await page.getByTestId('chat-input').fill('Polski: zażółć gęślą jaźń');
      const controls = [
        page.getByTestId('chat-input'),
        page.getByTestId('chat-send-btn'),
        page.getByTestId('talk-conversation-switcher'),
        page.getByTestId('talk-graph-switcher'),
      ];
      for (const control of controls) {
        await expect(control).toBeInViewport({ ratio: 1 });
      }
      // design.md: below 640 px the header hides the copy button and the model label.
      for (const desktopControl of [
        page.getByRole('button', { name: 'Copy chat to clipboard' }),
        page.getByTestId('chat-runtime-label'),
      ]) {
        if (width < 640) await expect(desktopControl).toBeHidden();
        else await expect(desktopControl).toBeInViewport({ ratio: 1 });
      }
      const header = page.getByTestId('chat-session-header');
      expect(await header.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
      await page.screenshot({ path: test.info().outputPath(`conversation-${width}.png`), fullPage: true });
    }
    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByTestId('chat-send-btn').click();
    await expect(page.getByTestId('agent-turn-bubble').filter({ hasText: 'Polski: zażółć gęślą jaźń' })).toBeVisible();
  } finally {
    await deleteSessionIfExists(request, session.id);
  }
});
