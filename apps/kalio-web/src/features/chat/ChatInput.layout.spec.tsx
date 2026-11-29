// @vitest-environment node
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { chromium, type Browser, type BrowserServer, type Page } from 'playwright';
import { ChatInput } from './ChatInput';

vi.mock('../../store/sessionStore', () => ({
  useSessionStore: () => ({ activeSessionId: 'session-1', sessions: [{ id: 'session-1', personaId: 'default', title: 'Test', createdAt: 1, updatedAt: 1 }] }),
}));
vi.mock('../voice/VoiceInputControl', () => ({
  VoiceInputControl: () => <button type="button" style={{ width: 210, minWidth: 210, height: 44 }}>Busy recorder fixture</button>,
}));

describe('ChatInput browser layout', () => {
  let browser: Browser | undefined;
  let server: BrowserServer | undefined;
  let page: Page;

  // Playwright owns the DOM here. Keep its Node transport out of jsdom and
  // browser startup/shutdown out of the unchanged 5000ms layout test budget.
  beforeAll(async () => {
    server = await chromium.launchServer({ headless: true });
    browser = await chromium.connect(server.wsEndpoint());
    const context = await browser.newContext();
    page = await context.newPage();
  });
  afterAll(async () => {
    const disconnected = browser?.isConnected()
      ? new Promise<void>(resolve => { browser!.once('disconnected', () => resolve()); })
      : undefined;
    // Dispose only the process tree returned by this fixture's launchServer.
    // Windows graceful Chromium shutdown can outlive the hook deadline.
    await server?.kill();
    await disconnected;
  });

  it('contains a wide busy fixture and Send inside the 320/390 action budget', async () => {
    await page.setContent(renderToStaticMarkup(<ChatInput onSend={vi.fn()} disabled={false} />));
    const group = await page.getByTestId('chat-voice-send').evaluate(row => row.outerHTML);
    // Isolated utility-layout fixture, not the application stylesheet or deployed UI.
    const css = `*{box-sizing:border-box}body{margin:0}.flex{display:flex}.flex-wrap{flex-wrap:wrap}.min-w-0{min-width:0}.max-w-full{max-width:100%}.items-center{align-items:center}.justify-end{justify-content:flex-end}.gap-2{gap:8px}.shrink-0{flex-shrink:0}.h-11{height:44px}.min-h-11{min-height:44px}.w-11{width:44px}`;
    for (const viewport of [320, 390]) {
      await page.setViewportSize({ width: viewport, height: 844 });
      // Sidebar 56px plus 28px composer padding/borders leaves 236/306px.
      await page.setContent(`<style>${css}</style><main style="margin-left:70px;width:${viewport - 84}px">${group}</main>`);
      const bounds = await page.evaluate(() => {
        const row = document.querySelector('[data-testid="chat-voice-send"]')!;
        const rect = row.getBoundingClientRect();
        return { left: rect.left, right: rect.right, scroll: row.scrollWidth, width: row.clientWidth,
          children: [...row.children].map((child) => { const r = child.getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, width: r.width, height: r.height }; }) };
      });
      expect(bounds.scroll).toBeLessThanOrEqual(bounds.width);
      for (const child of bounds.children) {
        expect(child.left).toBeGreaterThanOrEqual(bounds.left);
        expect(child.right).toBeLessThanOrEqual(bounds.right);
      }
      expect(bounds.children[1].width).toBe(44);
      expect(bounds.children[1].height).toBe(44);
      if (viewport === 320) expect(bounds.children[1].top).toBeGreaterThan(bounds.children[0].top);
      else expect(bounds.children[1].top).toBe(bounds.children[0].top);
    }
  });
});
