import { Automation, AutomationPage } from '../automation';
import { inactive, needsAttention } from '../automation-wording';

/** A sample automation, with `overrides` applied. */
export function automation(overrides: Partial<Automation> = {}): Automation {
    return {
        id: 'w1', name: 'Thumbnails', kind: 'custom', status: 'active',
        connectionId: 'c1', connectionName: 'MinIO lab', bucket: 'photos', prefix: 'raw/', recursive: true,
        glob: '*.jpg', interval: '1m', targetUrl: 'https://hooks.example.com/thumbs', targetHost: 'hooks.example.com',
        linkMinutes: 60, signatureEnabled: true, headerName: null, previousSecretValidUntil: null,
        createdAt: '2026-10-02T16:38:00Z', createdBy: { type: 'web', name: null, tokenId: null }, managedRef: null,
        lastCheckedAt: null, nextCheckAt: null, lastSentAt: null, lastStatusCode: null, failingSince: null,
        missedEvents: null,
        ...overrides
    };
}

export function page(items: Automation[]): AutomationPage {
    const attention = items.filter(a => needsAttention(a.status)).length;
    const off = items.filter(a => inactive(a.status)).length;
    return { items, counts: { all: items.length, attention, inactive: off }, page: 0, size: 100, total: items.length };
}
