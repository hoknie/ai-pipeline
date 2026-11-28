import { expect, test } from '@playwright/test';

for (const disabled of [false, true]) {
  for (const activation of ['keyboard', 'mouse'] as const) {
    test(`${activation} mention activation opens the specific ${disabled ? 'disabled' : 'enabled'} cross-project waiting card`, async ({
      page,
    }) => {
      const requests: string[][] = [];
      await page.route('**/api/tasks/refs', async (route) => {
        const { keys } = route.request().postDataJSON() as { keys: string[] };
        requests.push(keys);
        await route.fulfill({
          json: {
            refs: keys.includes('OTHER-8')
              ? [
                  {
                    key: 'OTHER-8',
                    repository: '/other',
                    id: 'item8',
                    ref: 'item',
                    title: 'Mention target',
                  },
                ]
              : [],
          },
        });
      });
      await page.goto(`/?mentions${disabled ? '&disabled' : ''}`);
      await expect(page.getByTestId('selected-project')).toHaveText('/own');
      await expect(page.getByText('Wrong project task', { exact: true })).toBeVisible();
      const link = page.getByRole('link', { name: 'OTHER-8: Mention target', exact: true });
      await expect(link).toHaveAttribute(
        'href',
        '#queue/items/item8?repository=%2Fother&key=OTHER-8',
      );
      await expect(page.locator('[data-id="item8"] strong')).toHaveCount(0);
      const resolvedBeforeActivation = requests.length;
      if (activation === 'keyboard') {
        await link.focus();
        await expect(link).toBeFocused();
        await page.keyboard.press('Enter');
      } else {
        await link.click();
      }
      await expect(page.getByTestId('selected-project')).toHaveText('/other');
      await expect(page.getByTestId('mention-route')).toHaveText(
        '#queue/items/item8?repository=%2Fother&key=OTHER-8',
      );
      const target = page.locator('[data-id="item8"]');
      await expect(target).toBeFocused();
      await expect(target).toContainText('Mention target');
      await expect(target).toContainText('Original description, unchanged across projects.');
      await expect(target.locator('strong')).toHaveText('description');
      await expect(page.getByText('Wrong project task', { exact: true })).toHaveCount(0);
      await expect(page.locator('[data-id="item7"]')).not.toBeFocused();
      await expect(page.locator('[data-id="item7"]')).not.toContainText('Unrelated description');
      await expect(page.getByTestId('available-projects')).toHaveText(
        disabled ? '/own' : '/own,/other',
      );
      // Activation re-resolves the rendered link, rather than trusting decoration-time metadata.
      expect(requests.length).toBeGreaterThan(resolvedBeforeActivation);
      expect(requests.every((keys) => keys.length === 1 && keys[0] === 'OTHER-8')).toBe(true);
    });
  }
}
