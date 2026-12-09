import path from 'node:path'
import { type BrowserContext, chromium, test as base, expect } from '@playwright/test'

const incrementButton = { name: 'Increment' }

// The webServer's Vite build writes the app, the extension included, to app/dist.
const extensionPath = path.join(__dirname, '..', 'app', 'dist')

// Chromium loads an extension only into a persistent context (https://playwright.dev/docs/chrome-extensions).
const test = base.extend<{ context: BrowserContext; extensionId: string }>({
  // `headless` is passed through so `--headed` shows the extension run too.
  context: async ({ channel, headless }, use) => {
    const context = await chromium.launchPersistentContext('', {
      channel,
      headless,
      args: [`--disable-extensions-except=${extensionPath}`, `--load-extension=${extensionPath}`],
    })

    await use(context)
    await context.close()
  },
  extensionId: async ({ context }, use) => {
    // The service worker's URL carries the id, and it may start after the context does.
    const [startedWorker] = context.serviceWorkers()
    const serviceWorker = startedWorker ?? (await context.waitForEvent('serviceworker'))

    await use(serviceWorker.url().split('/')[2])
  },
})

test('shows a chrome.storage change from another extension page', async ({ context, extensionId }) => {
  const pageUrl = `chrome-extension://${extensionId}/extension/page.html`
  const first = await context.newPage()
  const second = await context.newPage()

  await first.goto(pageUrl)
  await first.getByRole('button', incrementButton).click()
  await expect(first.getByRole('status')).toHaveText('1')

  // Once the second page shows 1, it has subscribed, so the next write can reach it only as a change event.
  await second.goto(pageUrl)
  await expect(second.getByRole('status')).toHaveText('1')

  await first.getByRole('button', incrementButton).click()

  await expect(second.getByRole('status')).toHaveText('2')
})
