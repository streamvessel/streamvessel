import { type Page, expect } from '@playwright/test';
import { sel } from './selectors';

// Default bucket contents shared by the bucket-search spec files.
export const SEED_KEYS = [
    'invoices/2026/Q1/invoice-01.pdf',
    'invoices/2026/Q1/invoice-02.pdf',
    'invoices/templates/invoice-template.docx',
    'reports/2026/report-q1.pdf',
    'reports/2026/report-q2.pdf',
    'media/',
    'media/clip.mp4',
    'readme.txt',
];

// PrimeNG toasts overlap the Search button and force-click still hits them at the
// coordinate level; dispatchEvent bypasses pointer-event intercepts entirely.
export async function openSearch(page: Page): Promise<void> {
    await expect(page.locator(sel.searchButton)).toBeVisible({ timeout: 15_000 });
    await page.locator(sel.searchButton).dispatchEvent('click');
    await expect(page.locator(sel.searchDialog)).toBeVisible();
}

export async function runQuery(page: Page, q: string): Promise<void> {
    await page.locator(sel.searchInput).fill(q);
    await page.locator(sel.searchFind).click();
}
