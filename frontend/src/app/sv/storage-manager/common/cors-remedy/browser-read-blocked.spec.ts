import { BrowserReadBlocked, browserReadBlocked } from './browser-read-blocked';
import { isUserFacing } from '../../../../service/user-facing-error';

describe('BrowserReadBlocked', () => {
    it('keeps a user-facing message for the places that show no remedy', () => {
        const blocked = new BrowserReadBlocked({ connectionId: 'c', rootId: 'b' }, 'k', 'https://x');
        expect(isUserFacing(blocked)).toBe(true);
        expect(blocked.message).toContain('Apply CORS');
    });

    it('is found behind a wrapping error', () => {
        const blocked = new BrowserReadBlocked({ connectionId: 'c', rootId: 'b' }, 'k', undefined);
        expect(browserReadBlocked(new Error('outer', { cause: new Error('inner', { cause: blocked }) }))).toBe(blocked);
        expect(browserReadBlocked(new TypeError('Failed to fetch'))).toBeUndefined();
        expect(browserReadBlocked(undefined)).toBeUndefined();
    });
});
