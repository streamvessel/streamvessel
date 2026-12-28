import type { Page, Route } from '@playwright/test';
import { expect, test, MOCK_CONNECTION } from '../../fixtures/web';
import { explorerRowByPath, sel } from '../../helpers/selectors';
import { openExplorerView } from '../../helpers/explorer';

/**
 * Automations against a mock of `/be/api/webhooks`: list, approve, create, and the Explorer marker.
 * The flag is off everywhere, so each goto adds `features=AUTOMATIONS`.
 */

type Automation = Record<string, unknown> & { id: string; name: string; status: string; targetHost: string };

function automation(overrides: Partial<Automation>): Automation {
    return {
        id: 'w1', name: 'Thumbnails', kind: 'custom', status: 'active', connectionId: 'c1', connectionName: 'Backups',
        bucket: 'media', prefix: 'inbox/', recursive: true, glob: null, interval: '5m',
        targetUrl: 'https://hooks.example.com/thumbs', targetHost: 'hooks.example.com', linkMinutes: 60,
        signatureEnabled: true, headerName: null, previousSecretValidUntil: null, createdAt: '2026-10-02T16:38:00Z',
        createdBy: { type: 'web', name: null, tokenId: null }, managedRef: null, lastCheckedAt: null, nextCheckAt: null,
        lastSentAt: null, lastStatusCode: null, failingSince: null, missedEvents: null,
        ...overrides,
    };
}

class Webhooks {
    automations: Automation[] = [];
    addresses: { id: string; host: string; approvedAt: string; automations: number; inactiveAutomations: number }[] = [];
    created: Record<string, unknown>[] = [];
    approved: Record<string, unknown>[] = [];

    page() {
        const count = (statuses: string[]) => this.automations.filter(a => statuses.includes(a.status)).length;
        return {
            items: this.automations, page: 0, size: 100, total: this.automations.length,
            counts: { all: this.automations.length, attention: count(['pending_approval', 'failing', 'too_large']),
                inactive: count(['paused', 'disabled']) },
        };
    }
}

async function mockWebhooks(page: Page, hooks: Webhooks): Promise<void> {
    const json = (route: Route, body: unknown, status = 200) =>
        route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    await page.route(/\/be\/api\/webhooks\/addresses(\?|$)/, async (route, request) => {
        if (request.method() === 'POST') {
            const body = request.postDataJSON();
            hooks.approved.push(body);
            let started = 0;
            for (const a of hooks.automations) {
                if (a.targetHost === body.host && a.status === 'pending_approval') { a.status = 'active'; started++; }
            }
            const address = { id: 'ad-' + body.host, host: body.host, approvedAt: new Date().toISOString(),
                automations: started, inactiveAutomations: 0 };
            hooks.addresses.push(address);
            return json(route, { address, automationsStarted: started }, 201);
        }
        return json(route, { items: hooks.addresses });
    });
    await page.route(/\/be\/api\/webhooks(\?|$)/, async (route, request) => {
        if (request.method() === 'POST') {
            const body = request.postDataJSON();
            hooks.created.push(body);
            const created = automation({ ...body, id: 'w-new', connectionName: 'prod',
                targetHost: new URL(body.targetUrl).host });
            hooks.automations.push(created);
            return json(route, { automation: created, secret: 'whsec_e2eSecretForTheReceiverOnly000000000', approvalUrl: null }, 201);
        }
        return json(route, hooks.page());
    });
}

// Every test requests mockBackend, even unused: the fixture is lazy, and without its routes
// (session, registration) the app never reaches /automations.
test('lists automations and approves the address an agent set one up on', async ({ page, mockBackend: _ }) => {
    const hooks = new Webhooks();
    hooks.automations = [
        automation({ id: 'w1', name: 'Contracts to CRM', status: 'pending_approval', targetHost: 'crm.example.org',
            targetUrl: 'https://crm.example.org/hooks', createdBy: { type: 'oauth', name: 'Claude', tokenId: 't1' } }),
        automation({ id: 'w2', name: 'Thumbnails' }),
    ];
    await mockWebhooks(page, hooks);
    await page.goto('/automations?features=AUTOMATIONS');

    await expect(page.getByTestId('automation-name')).toHaveText(['Contracts to CRM', 'Thumbnails']);
    await expect(page.getByTestId('automation-status')).toHaveText(['Needs your approval', 'Active']);
    await expect(page.getByTestId('automations-approval-banner')).toContainText('“Contracts to CRM”, set up by Claude, sends new files to');

    await page.getByTestId('automations-review').click();
    const submit = page.getByTestId('approve-submit');
    await expect(submit).toBeDisabled();
    await page.getByTestId('approve-confirm').fill('crm.example.org');
    await submit.click();

    expect(hooks.approved).toEqual([{ host: 'crm.example.org', confirmation: 'crm.example.org' }]);
    await expect(page.getByTestId('automations-approval-banner')).toHaveCount(0);
    await expect(page.getByTestId('automation-status')).toHaveText(['Active', 'Active']);
    await expect(page.getByTestId('address-row')).toContainText('crm.example.org');
});

test('creates an automation on a folder and shows its secret once', async ({ page, mockBackend }) => {
    const connectionId = mockBackend.seedConnection({ ...MOCK_CONNECTION, connectionName: 'prod' }).connectionId!;
    mockBackend.setBuckets(connectionId, ['media']);
    const hooks = new Webhooks();
    hooks.automations = [automation({ id: 'w2', name: 'Thumbnails' })];
    await mockWebhooks(page, hooks);
    await page.goto('/automations?features=AUTOMATIONS');

    await page.getByTestId('automations-new').click();
    const form = page.getByTestId('automation-form');
    await form.locator('#automation-name').fill('Invoice OCR');
    const row = form.getByTestId('mcp-scope-row');
    await row.getByTestId('mcp-scope-connection').click();
    await page.getByRole('option', { name: 'prod' }).click();
    await row.getByTestId('mcp-scope-bucket').click();
    await page.getByRole('option', { name: 'media' }).click();
    await form.locator('#mcp-scope-prefix-0').fill('inbox');
    await form.locator('#automation-glob').fill('*.pdf');
    await form.locator('#automation-url').fill('https://acme.app.n8n.cloud/webhook/abc');
    await form.getByTestId('automation-submit').click();

    await expect(page.getByTestId('automation-secret-value')).toHaveText('whsec_e2eSecretForTheReceiverOnly000000000');
    expect(hooks.created).toEqual([{
        name: 'Invoice OCR', connectionId, bucket: 'media', prefix: 'inbox/', recursive: true, glob: '*.pdf',
        interval: '5m', targetUrl: 'https://acme.app.n8n.cloud/webhook/abc', linkMinutes: 60, signatureEnabled: true,
    }]);
    await page.getByTestId('automation-secret-done').click();
    await expect(page.getByTestId('automation-name')).toHaveText(['Thumbnails', 'Invoice OCR']);
});

// The marker sits in three templates under CUSTOM_ELEMENTS_SCHEMA, where a dropped binding
// would pass every unit spec.
test('marks the watched folder in the tree-table, the folder tree and the file list', async ({ page, mockBackend }) => {
    const connectionId = mockBackend.seedConnection({ ...MOCK_CONNECTION, connectionName: 'prod' }).connectionId!;
    mockBackend.setBuckets(connectionId, ['mock-bucket']);
    const folder = (key: string) => ({ bucket: 'mock-bucket', key, size: 0, lastModified: '2026-01-01T00:00:00Z' });
    mockBackend.seedListing(connectionId, 'mock-bucket', '', [folder('inbox/'), folder('archive/')]);
    const hooks = new Webhooks();
    hooks.automations = [automation({ name: 'Invoice OCR', connectionId, bucket: 'mock-bucket', prefix: 'inbox/' })];
    await mockWebhooks(page, hooks);
    await page.goto(`/s3-explorer/${connectionId}?features=AUTOMATIONS`);

    const marker = '[data-testid="automation-marker"]';
    await expect(page.locator(explorerRowByPath('inbox')).locator(marker)).toBeVisible({ timeout: 10_000 });
    await expect.soft(page.locator(explorerRowByPath('archive')).locator(marker)).toHaveCount(0);

    await openExplorerView(page);
    await expect.soft(page.locator(sel.feRow('inbox')).locator(marker)).toBeVisible();
    await expect.soft(page.locator(sel.feRow('archive')).locator(marker)).toHaveCount(0);
    await expect.soft(page.getByTestId('folder-node-inbox').locator(marker)).toBeVisible();
});
