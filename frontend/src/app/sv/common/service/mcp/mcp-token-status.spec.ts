import { customExpiryError, expiryFromPreset, isExpiringSoon, maxExpiryDate, minExpiryDate, tokenStatus } from './mcp-token-status';
import { McpToken } from '../dto/McpToken';

function token(overrides: Partial<McpToken> = {}): McpToken {
    return {
        id: 'a1', name: 'laptop', tokenPrefix: 'svmcp_8Kj2mQxR', scope: 'READ',
        createdAt: '2026-08-01T00:00:00Z', lastUsedAt: null, expiresAt: null, revokedAt: null,
        ...overrides
    };
}

describe('mcp-token-status', () => {

    const NOW = Date.parse('2026-08-15T12:00:00Z');

    it('reports REVOKED even when the token has not expired', () => {
        const t = token({ revokedAt: '2026-08-10T00:00:00Z', expiresAt: '2027-01-01T00:00:00Z' });
        expect(tokenStatus(t, NOW)).toBe('REVOKED');
    });

    it('reports EXPIRED when expiresAt is in the past', () => {
        expect(tokenStatus(token({ expiresAt: '2026-08-14T00:00:00Z' }), NOW)).toBe('EXPIRED');
    });

    it('reports ACTIVE when there is no expiry', () => {
        expect(tokenStatus(token(), NOW)).toBe('ACTIVE');
    });

    it('flags an active token expiring within 14 days', () => {
        expect(isExpiringSoon(token({ expiresAt: '2026-08-20T12:00:00Z' }), NOW)).toBe(true);
    });

    it('does not flag a token expiring beyond 14 days', () => {
        expect(isExpiringSoon(token({ expiresAt: '2026-09-30T12:00:00Z' }), NOW)).toBe(false);
    });

    it('does not flag an already-revoked token as expiring soon', () => {
        const t = token({ expiresAt: '2026-08-20T12:00:00Z', revokedAt: '2026-08-11T00:00:00Z' });
        expect(isExpiringSoon(t, NOW)).toBe(false);
    });

    it('builds preset expiries strictly in the future', () => {
        expect(Date.parse(expiryFromPreset('30d', new Date(NOW))!)).toBeGreaterThan(NOW);
        expect(Date.parse(expiryFromPreset('90d', new Date(NOW))!)).toBeGreaterThan(NOW);
        expect(Date.parse(expiryFromPreset('1y', new Date(NOW))!)).toBeGreaterThan(NOW);
    });

    // A calendar year across 29 February is 366 days, past the server's 365 plus a day of slack
    // as soon as this clock runs a second ahead of the server's.
    it('puts the 1y preset 365 days out, even across a leap day', () => {
        const start = Date.parse('2027-03-01T12:00:00Z');
        const iso = expiryFromPreset('1y', new Date(start));
        expect(Math.round((Date.parse(iso) - start) / 86_400_000)).toBe(365);
    });

    it('caps the calendar at the 365 days the server accepts', () => {
        const max = maxExpiryDate(new Date(NOW));
        expect(Math.round((max.getTime() - NOW) / 86_400_000)).toBe(365);
    });

    it('puts the 90d preset 90 days out', () => {
        const iso = expiryFromPreset('90d', new Date(NOW))!;
        expect(Math.round((Date.parse(iso) - NOW) / 86_400_000)).toBe(90);
    });

    // Guards the @Future contract: a calendar with no minimum lets the user pick today,
    // whose local midnight is always in the past, which 400s in every timezone.
    it('sets the calendar minimum to tomorrow', () => {
        const min = minExpiryDate(new Date(NOW));
        expect(min.getTime()).toBeGreaterThan(NOW);
    });

    describe('customExpiryError', () => {

        const now = new Date(NOW);

        it('requires a date', () => {
            expect(customExpiryError(null, now)).toEqual({ required: true });
        });

        it('refuses a date within a minute of now', () => {
            expect(customExpiryError(new Date(NOW + 30_000), now)).toEqual({ past: true });
        });

        it('refuses a date past the year', () => {
            expect(customExpiryError(new Date(NOW + 366 * 86_400_000), now)).toEqual({ tooFar: true });
        });

        it('accepts tomorrow and the last day allowed', () => {
            expect(customExpiryError(minExpiryDate(now), now)).toBeNull();
            expect(customExpiryError(maxExpiryDate(now), now)).toBeNull();
        });
    });
});
