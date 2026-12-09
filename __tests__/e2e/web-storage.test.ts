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
    // The second tab may have picked up 1 by reading storage when it subscribed. Either way it has
    // subscribed once it shows 1, so the next write can reach it only as a storage event.
    await expect(second.getByRole('status')).toHaveText('1')

    await first.getByRole('button', incrementButton).click()

    await expect(second.getByRole('status')).toHaveText('2')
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
