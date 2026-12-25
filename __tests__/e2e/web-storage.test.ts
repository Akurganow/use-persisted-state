import { expect, test } from '@playwright/test'

const incrementButton = { name: 'Increment' }
const clearButton = { name: 'Clear' }

test.describe('web storage in a real browser', () => {
  test('follows a set and a clear in another tab, and counts on after the clear', async ({ context }) => {
    const first = await context.newPage()
    const second = await context.newPage()

    await first.goto('/?storage=local')
    await first.getByRole('button', incrementButton).click()
    // A tab that shows its own click has subscribed, so a later change in the other tab reaches it only as a storage
    // event.
    await expect(first.getByRole('status')).toHaveText('1')

    await second.goto('/?storage=local')
    await expect(second.getByRole('status')).toHaveText('1')
    await second.getByRole('button', incrementButton).click()
    await expect(second.getByRole('status')).toHaveText('2')
    await expect(first.getByRole('status')).toHaveText('2')

    await first.getByRole('button', clearButton).click()
    await expect(second.getByRole('status')).toHaveText('0')

    await second.getByRole('button', incrementButton).click()
    await expect(first.getByRole('status')).toHaveText('1')
  })

  test('starts over after a window it opened cleared the storage and wrote another key', async ({ page }) => {
    await page.goto('/?storage=local')
    await page.getByRole('button', incrementButton).click()
    await expect(page.getByRole('status')).toHaveText('1')

    const popupOpened = page.waitForEvent('popup')

    await page.evaluate(() => {
      window.open('/?storage=local')
    })

    const popup = await popupOpened

    // Both changes land in one task, so the page gets the event of the clear when the entry exists again.
    await popup.evaluate(() => {
      localStorage.clear()
      localStorage.setItem('persisted_state_hook:count', '{"other":1}')
    })

    await expect(page.getByRole('status')).toHaveText('0')
    await page.getByRole('button', incrementButton).click()
    await expect(page.getByRole('status')).toHaveText('1')
    expect(await page.evaluate(() => localStorage.getItem('persisted_state_hook:count'))).toBe('{"other":1,"count":1}')
  })

  test('keeps the session storage count in its own tab', async ({ context }) => {
    const first = await context.newPage()
    const second = await context.newPage()

    await first.goto('/?storage=session')
    await first.getByRole('button', incrementButton).click()
    await expect(first.getByRole('status')).toHaveText('1')

    // A reload keeps the tab's session, so an adapter that stored nothing shows 0 here.
    await first.reload()
    await expect(first.getByRole('status')).toHaveText('1')

    // A tab opened by the context has a session of its own.
    await second.goto('/?storage=session')
    await expect(second.getByRole('status')).toHaveText('0')
  })

  test('keeps the stored count when the storage is full, and counts on once there is room', async ({ page }) => {
    await page.goto('/?storage=local')
    // 10 is one character longer than 9, so a completely full storage refuses it.
    await page.evaluate(() => {
      localStorage.setItem('persisted_state_hook:count', '{"count":9}')
    })
    await page.reload()
    await expect(page.getByRole('status')).toHaveText('9')

    // Adds ever smaller pieces until not one more character fits.
    await page.evaluate(() => {
      let filler = ''

      for (let size = 2 ** 23; size >= 1; size /= 2) {
        const longerFiller = filler + 'x'.repeat(size)

        try {
          localStorage.setItem('filler', longerFiller)
          filler = longerFiller
        } catch {
          // This size does not fit, so the next one is tried.
        }
      }
    })

    const setFailed = page.waitForEvent('pageerror')

    await page.getByRole('button', incrementButton).click()
    await setFailed
    await expect(page.getByRole('status')).toHaveText('9')

    await page.evaluate(() => {
      localStorage.removeItem('filler')
    })
    await page.getByRole('button', incrementButton).click()
    await expect(page.getByRole('status')).toHaveText('10')
  })

  test('counts and clears in a frame that the browser denies storage', async ({ page }) => {
    // The frame's relative address resolves against this page.
    await page.goto('/')
    // Without `allow-same-origin`, a sandboxed frame gets a SecurityError when it reads `localStorage`.
    await page.setContent('<iframe sandbox="allow-scripts" src="/?storage=local"></iframe>')

    const frame = page.frameLocator('iframe')

    await frame.getByRole('button', incrementButton).click()
    await frame.getByRole('button', incrementButton).click()
    await expect(frame.getByRole('status')).toHaveText('2')
    // A frame with access would have written to the storage of this page's origin.
    expect(await page.evaluate(() => localStorage.getItem('persisted_state_hook:count'))).toBeNull()

    await frame.getByRole('button', clearButton).click()
    await expect(frame.getByRole('status')).toHaveText('0')
  })
})
