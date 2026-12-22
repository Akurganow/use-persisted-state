import { expect, test } from '@playwright/test'

const incrementButton = { name: 'Increment' }

test.describe('web storage in a real browser', () => {
  test('shows a local storage change from another tab', async ({ context }) => {
    const first = await context.newPage()
    const second = await context.newPage()

    await first.goto('/?storage=local')
    await second.goto('/?storage=local')
    await expect(second.getByRole('status')).toHaveText('0')

    await first.getByRole('button', incrementButton).click()
    // Once the second tab shows 1, it has subscribed, so the next write can reach it only as a storage event.
    await expect(second.getByRole('status')).toHaveText('1')

    await first.getByRole('button', incrementButton).click()

    await expect(second.getByRole('status')).toHaveText('2')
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
})
