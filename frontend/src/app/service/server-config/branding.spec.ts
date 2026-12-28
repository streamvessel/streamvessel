import { brandingOf, webUrl } from './branding';
import { configServing, dedicatedInstall } from './server-features.testing';
import { ServerConfigState } from './server-config';

describe('brandingOf', () => {

    it('reads a dedicated install\'s branding', () => {
        expect(brandingOf(dedicatedInstall())).toEqual({
            name: 'Acme Cloud',
            logoUrl: 'https://acme.example/logo.svg',
            primary: '#1a73e8',
            accent: '#ff6600',
            consoleUrl: 'https://console.acme.example/',
        });
    });

    it('shows none in the shared install, on an older server or with nothing read', () => {
        expect(brandingOf(configServing({}))).toBeNull();
        expect(brandingOf({ kind: 'older' })).toBeNull();
        expect(brandingOf({ kind: 'not-read' })).toBeNull();
        expect(brandingOf({ kind: 'unreachable' })).toBeNull();
    });

    it('ignores branding a shared install sends anyway', () => {
        const state = configServing({}) as Extract<ServerConfigState, { kind: 'config' }>;
        state.config.branding = { name: 'Not a provider' };
        expect(brandingOf(state)).toBeNull();
    });

    it('drops each value that is not what it should be, and keeps the rest', () => {
        const branding = brandingOf(dedicatedInstall('console-session', {
            name: '   ',
            logoUrl: 'javascript:alert(1)',
            colors: { primary: 'red', accent: '#abc' },
            consoleUrl: '/relative',
        }));
        expect(branding).toEqual({ name: null, logoUrl: null, primary: null, accent: '#abc', consoleUrl: null });
    });

    it('shows none when nothing is usable', () => {
        expect(brandingOf(dedicatedInstall('none', { name: 'x'.repeat(61), colors: {} }))).toBeNull();
        expect(brandingOf(dedicatedInstall('none', null))).toBeNull();
    });

    it('drops a primary colour no shade of which keeps text readable', () => {
        const branding = brandingOf(dedicatedInstall('console-session', {
            name: 'Acme Cloud', colors: { primary: '#ffeb3b', accent: '#ffeb3b' },
        }));
        expect(branding.primary).toBeNull();
        // The accent draws no text, so it is kept.
        expect(branding.accent).toBe('#ffeb3b');
    });

    it('takes absolute http(s) addresses only', () => {
        expect(webUrl('https://user:secret@a.example/logo.svg')).toBeNull();
        expect(webUrl('https://user@a.example/logo.svg')).toBeNull();
        expect(webUrl('https://a.example/x')).toBe('https://a.example/x');
        expect(webUrl('http://a.example')).toBe('http://a.example/');
        expect(webUrl('data:image/svg+xml,<svg/>')).toBeNull();
        expect(webUrl('//a.example')).toBeNull();
        expect(webUrl(42)).toBeNull();
    });
});
