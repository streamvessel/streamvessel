import type { BrowserContext } from '@playwright/test';

export const GA_ROUTE_RE = /^https:\/\/www\.google-analytics\.com\//;

// Fulfill every GA4 Measurement Protocol hit with 204 (GA4's real non-debug response),
// so the app's success path runs and no run reaches the live property. Needed for as
// long as any build sends GA4; the DNS null-route in launchExtensionContext backs it up.
// Capturing the events for assertions lives in e2e/cloud/, not here.
export async function blockGa4(context: BrowserContext): Promise<void> {
    await context.route(GA_ROUTE_RE, route => route.fulfill({ status: 204, body: '' }));
}
