import type { ElectronApplication, Locator, Page } from '@playwright/test';
import { expect, type Desktop } from './fixtures.js';

/** Observe an existing native journey; no state, focus or operation is synthesized. */
export async function captureDesign(desktop: Desktop, app: ElectronApplication, page: Page, state: string, target: Locator) {
  for (const width of [900, 760]) {
    const height = width === 900 ? 700 : 560;
    await app.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0]!.setSize(size[0]!, size[1]!), [width, height]);
    await expect.poll(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.getSize())).toEqual([width, height]);
    await target.scrollIntoViewIfNeeded();
    // Keep the focus/border inside the same existing scroll owner at fractional zoom.
    await target.evaluate(element => {
      for (let parent = element.parentElement; parent; parent = parent.parentElement) {
        if (parent.scrollHeight <= parent.clientHeight || !/(auto|scroll)/.test(getComputedStyle(parent).overflowY)) continue;
        const view = parent.getBoundingClientRect(), rect = element.getBoundingClientRect();
        if (rect.top < view.top + 8) parent.scrollTop += rect.top - view.top - 8;
        else if (rect.bottom > view.bottom - 8) parent.scrollTop += rect.bottom - view.bottom + 8;
        break;
      }
    });
    await expect(target).toBeInViewport({ ratio: 1 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
    await desktop.capture(`design-gap-${state}-${width}`);
  }
}
