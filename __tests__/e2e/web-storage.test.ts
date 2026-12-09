import { expect, test } from '@playwright/test'

const incrementButton = { name: 'Increment' }

test.describe('web storage in a real browser', () => {
  test('keeps the local storage count across a reload', async ({ page }) => {
    await page.goto('/?storage=local')
    await page.getByRole('button', incrementButton).click()
    await expect(page.locator('output')).toHaveText('1')

    await page.reload()

    await expect(page.locator('output')).toHaveText('1')
  })

  test('shows a local storage change from another tab', async ({ context }) => {
    const first = await context.newPage()
    const second = await context.newPage()

    await first.goto('/?storage=local')
    await second.goto('/?storage=local')
    await expect(second.locator('output')).toHaveText('0')

    await first.getByRole('button', incrementButton).click()

    await expect(second.locator('output')).toHaveText('1')
  })

  test('keeps the session storage count in its own tab', async ({ context }) => {
    const first = await context.newPage()
    const second = await context.newPage()

    await first.goto('/?storage=session')
    await first.getByRole('button', incrementButton).click()
    await expect(first.locator('output')).toHaveText('1')

    // A reload keeps the tab's session, so an adapter that stored nothing shows 0 here.
    await first.reload()
    await expect(first.locator('output')).toHaveText('1')

    // A tab opened by the context has a session of its own.
    await second.goto('/?storage=session')
    await expect(second.locator('output')).toHaveText('0')
  })
})
