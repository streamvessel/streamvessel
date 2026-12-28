import { test, expect } from '../../fixtures/web';
import { PHONE_VIEWPORT } from '../../fixtures/constants';

const PHONE = PHONE_VIEWPORT;
test.use({ viewport: PHONE, hasTouch: true, isMobile: true });

// One unbroken string, and the longest a real provider produces: R2 puts a 32-character
// account id in the host. Short endpoints fit at 390px and hide the wrapping bug.
const R2_ENDPOINT = 'https://0123456789abcdef0123456789abcdef.r2.cloudflarestorage.com';

test.describe('the connections list on a phone', () => {

    test('keeps every row action on screen with no sideways scroll', async ({ page, mockBackend }) => {
        mockBackend.seedConnection({
            connectionId: 'c1',
            connectionName: 'Production eu-west-1 archive',
            serviceEndpoint: R2_ENDPOINT,
            accessKey: 'AKIAEXAMPLE',
        });
        mockBackend.seedConnection({ connectionId: 'c2', connectionName: 'Staging' });
        await page.goto('/s3-connections');
        await expect(page.getByTestId('connection-row')).toHaveCount(2);

        // The table, not the page: PrimeNG's wrapper scrolls the row out of reach on
        // its own, which is what hid the actions while the page sat still.
        const overflow = await page.locator('.p-datatable-table-container').first()
            .evaluate(el => el.scrollWidth - el.clientWidth);
        expect.soft(overflow, 'the row must not scroll sideways').toBeLessThanOrEqual(1);

        // Every action, not just the first: Delete is the rightmost and the one that
        // used to sit furthest off the edge.
        for (const action of ['open', 'edit', 'delete']) {
            const button = page.getByTestId(`connection-row-${action}`).first();
            await expect.soft(button).toBeVisible();
            const box = (await button.boundingBox())!;
            expect.soft(box.x + box.width, `${action} reaches past the right edge`)
                .toBeLessThanOrEqual(PHONE.width);
        }

        // The name is what the row is identified by; it must not be the thing that
        // gets squeezed to make room.
        const name = page.getByTestId('connection-row-name').first();
        await expect(name).toContainText('Production eu-west-1 archive');
        const nameBox = (await name.boundingBox())!;
        expect.soft(nameBox.width, 'the name column collapsed').toBeGreaterThan(200);

        // The card's two mechanisms, both of which regress silently: the header row is
        // gone, so the detail cells name themselves; and a cell with nothing in it is
        // hidden rather than left as a stripe of padding.
        const card = page.getByTestId('connection-row').first();
        await expect.soft(card).toContainText('Endpoint');
        await expect.soft(card).toContainText('Account');
        const emptyCells = await page.getByTestId('connection-row').nth(1)
            .locator('td').evaluateAll(tds =>
                tds.filter(td => getComputedStyle(td).display !== 'none'
                    && !td.textContent!.trim() && td.children.length === 0).length);
        expect.soft(emptyCells, 'the Staging row shows blank padded cells').toBe(0);
    });

    // The widest of the three tables: five columns.
    test('stacks the shared list too', async ({ page, mockBackend }) => {
        mockBackend.seedConnection({ connectionId: 'c1', connectionName: 'Mine' });
        mockBackend.seedSharedConnection({
            connectionId: 'c2', connectionName: 'Marketing assets',
            ownerEmail: 'anna@acme.io', permission: 'READ', bucketPath: 'media/marketing/',
            scopes: [{ shareId: 's1', bucket: 'media', keyPrefix: 'marketing/', permission: 'READ' }],
        });
        await page.goto('/s3-connections');
        await page.getByRole('tab', { name: /Shared with me/ }).click();
        await expect(page.getByTestId('shared-connection-row')).toHaveCount(1);

        const overflow = await page.locator('.p-datatable-table-container').first()
            .evaluate(el => el.scrollWidth - el.clientWidth);
        expect.soft(overflow, 'the row must not scroll sideways').toBeLessThanOrEqual(1);

        const leave = page.getByTestId('shared-connection-leave');
        await expect.soft(leave).toBeVisible();
        const box = (await leave.boundingBox())!;
        expect.soft(box.x + box.width, 'Leave reaches past the right edge')
            .toBeLessThanOrEqual(PHONE.width);
    });
});
