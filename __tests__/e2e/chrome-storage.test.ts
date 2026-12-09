import path from 'node:path'
import { type BrowserContext, chromium, test as base, expect } from '@playwright/test'

const extensionPath = path.join(__dirname, 'fixture', 'dist')

// Chromium loads an extension only into a persistent context (https://playwright.dev/docs/chrome-extensions).
const test = base.extend<{ context: BrowserContext; extensionId: string }>({
  // biome-ignore lint/correctness/noEmptyPattern: Playwright rejects a fixture whose first argument is not destructured.
  context: async ({}, use) => {
    const context = await chromium.launchPersistentContext('', {
      channel: 'chromium',
      args: [`--disable-extensions-except=${extensionPath}`, `--load-extension=${extensionPath}`],
    })

    await use(context)
    await context.close()
  },
  extensionId: async ({ context }, use) => {
    // The service worker's URL carries the id, and it may start after the context does.
    const [serviceWorker = await context.waitForEvent('serviceworker')] = context.serviceWorkers()

    await use(serviceWorker.url().split('/')[2])
  },
})

test('shows a chrome.storage change from another extension page', async ({ context, extensionId }) => {
  const pageUrl = `chrome-extension://${extensionId}/extension/page.html`
  const first = await context.newPage()
  const second = await context.newPage()

  await first.goto(pageUrl)
  await first.getByRole('button', { name: 'Increment' }).click()
  await expect(first.locator('output')).toHaveText('1')

  // The second page has read 1 once it shows it, and it subscribes before it reads, so the next write can
  // reach it only as a change event.
  await second.goto(pageUrl)
  await expect(second.locator('output')).toHaveText('1')

  await first.getByRole('button', { name: 'Increment' }).click()

  await expect(second.locator('output')).toHaveText('2')
})
