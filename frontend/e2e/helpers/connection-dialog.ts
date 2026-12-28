import { type Page, expect } from '@playwright/test';
import { sel, rowByName, type AddableType } from './selectors';
import {
    MINISTACK_ACCESS_KEY,
    MINISTACK_ENDPOINT,
    MINISTACK_SECRET_KEY,
} from '../fixtures/ministack';
import { dismissToasts } from './toast';

export type ProviderTileId = 'aws' | 'r2' | 'b2' | 'minio' | 'ceph' | 'wasabi' | 'do_spaces' | 'other';

export type ConnectionFormValues = {
    name?: string;
    accessKey?: string;
    secretKey?: string;
    endpoint?: string;
    region?: string;
    pathStyle?: boolean;
    assumeRole?: boolean;
    roleArn?: string;
    externalId?: string;
    stsEndpoint?: string;
};

export const validMinistackValues = (
    overrides: ConnectionFormValues = {},
): Required<Pick<ConnectionFormValues, 'name' | 'accessKey' | 'secretKey' | 'endpoint' | 'region' | 'pathStyle'>> & ConnectionFormValues => ({
    name: 'e2e ministack',
    accessKey: MINISTACK_ACCESS_KEY,
    secretKey: MINISTACK_SECRET_KEY,
    endpoint: MINISTACK_ENDPOINT,
    region: 'us-east-1',
    pathStyle: true,
    ...overrides,
});

/** Opens the Add connection picker and picks a type; where to save is left to the caller. */
export async function pickConnectionType(page: Page, type: AddableType) {
    await page.locator(sel.addConnectionButton).click();
    await page.locator(sel.addType(type)).click();
}

/** Picks a type, then "On this device". */
export async function addOnThisDevice(page: Page, type: AddableType) {
    await pickConnectionType(page, type);
    await page.locator(sel.chooseDeviceConnection).click();
    if (type === 'webdav') {
        // The dialog focuses its first field on a timer once its open animation starts, and the
        // chooser hands focus back to it once its own hide animation ends. A fill before both
        // has a later field's text land in the address, and Test never enables (as seen
        // in the desktop spec).
        await expect(page.locator(sel.chooseDeviceConnection)).toHaveCount(0);
        await expect(page.locator('#webdav-url')).toBeFocused();
    }
}

export async function openNewConnectionDialog(page: Page, initialProvider: ProviderTileId = 'other') {
    await pickConnectionType(page, 's3');
    // The extension asks where to save before it opens a form; the desktop build goes straight there.
    const chooser = page.locator(sel.chooseDeviceConnection);
    const form = page.locator(sel.nameInput);
    await expect(chooser.or(form)).toBeVisible();
    if (await chooser.isVisible()) {
        await chooser.click();
    }
    await expect(form).toBeVisible();
    // The new provider-first UI defaults to AWS, which hides Service Endpoint and
    // path-style. Most specs need those, so default to "Other"; AWS-mode specs pass
    // 'aws' explicitly and skip the click (the form already starts on AWS).
    if (initialProvider !== 'aws') {
        await page.locator(`[data-testid="provider-tile-${initialProvider}"]`).click();
    }
}

export async function ensureAdvancedExpanded(page: Page) {
    const region = page.locator(sel.regionInput);
    if (await region.isVisible().catch(() => false)) return;
    await page.locator(sel.advancedFieldsetToggle).click();
    await region.waitFor({ state: 'visible' });
}

export async function fillConnectionForm(page: Page, values: ConnectionFormValues) {
    if (values.name !== undefined) await page.locator(sel.nameInput).fill(values.name);
    if (values.accessKey !== undefined) await page.locator(sel.accessKeyInput).fill(values.accessKey);
    if (values.secretKey !== undefined) await page.locator(sel.secretKeyInput).fill(values.secretKey);
    if (values.endpoint !== undefined) await page.locator(sel.serviceEndpointInput).fill(values.endpoint);
    if (values.pathStyle !== undefined) {
        const cbInput = page.locator(sel.pathStyleCheckbox);
        const checked = await cbInput.isChecked();
        if (checked !== values.pathStyle) await page.locator(sel.pathStyleCheckboxClick).click();
    }

    const needsAdvanced = values.region !== undefined
        || values.assumeRole !== undefined
        || values.roleArn !== undefined
        || values.externalId !== undefined
        || values.stsEndpoint !== undefined;
    if (needsAdvanced) {
        await ensureAdvancedExpanded(page);
    }

    if (values.region !== undefined) await page.locator(sel.regionInput).fill(values.region);
    if (values.assumeRole !== undefined) {
        const switchInput = page.locator(sel.assumeRoleSwitchInput);
        const checked = await switchInput.isChecked();
        // PrimeNG p-toggleswitch: trigger the underlying input's click in-page.
        // The visible label can be occluded by p-fieldset's legend after the slide-down
        // animation. Calling input.click() in page context fires the change event
        // without pointer hit-testing or viewport checks.
        if (checked !== values.assumeRole) await switchInput.evaluate((el: HTMLInputElement) => el.click());
    }
    if (values.roleArn !== undefined) await page.locator(sel.roleArnInput).fill(values.roleArn);
    if (values.externalId !== undefined) await page.locator(sel.externalIdInput).fill(values.externalId);
    if (values.stsEndpoint !== undefined) await page.locator(sel.stsEndpointInput).fill(values.stsEndpoint);
}

export async function clickTestConnection(page: Page) {
    await page.locator(sel.testButton).click();
}

export async function clickSave(page: Page) {
    await page.locator(sel.saveButton).click();
}

export async function fillBucketPath(page: Page, value: string): Promise<void> {
    await ensureAdvancedExpanded(page);
    await page.locator(sel.bucketPathInput).fill(value);
}

export async function expectScopedTestPositive(page: Page): Promise<void> {
    await expect(page.locator(sel.scopedTestResult)).toBeVisible();
    await expect(page.locator(sel.testPositiveIcon)).toBeVisible();
}

// End-to-end "create a saved connection" choreography: open dialog, fill form
// (defaulting to MiniStack-valid values), run Test, wait for positive icon,
// Save, wait for the row to appear in the list. Returns the saved name.
//
// Don't use for tests that assert mid-flow (e.g., bucket-list contents during
// Test, or save without Test) — keep those explicit.
export async function createConnection(
    page: Page,
    values: ConnectionFormValues & { provider?: ProviderTileId } = {},
): Promise<string> {
    const merged = validMinistackValues(values);
    await openNewConnectionDialog(page, values.provider ?? 'other');
    await fillConnectionForm(page, merged);
    await clickTestConnection(page);
    await expect(page.locator(sel.testPositiveIcon)).toBeVisible();
    await clickSave(page);
    await expect(page.locator(rowByName(merged.name))).toBeVisible();
    await dismissToasts(page);
    return merged.name;
}

