import type { Mock } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { DOCUMENT } from '@angular/common';
import { ACCENT_VARIABLE, EeBrandingService, PRIMARY_PAINTER, STREAM_VESSEL_PRIMARY_THEME } from './ee-branding.service';
import { ServerConfigStateService } from '../../service/server-config/server-config-state.service';
import { configServing, dedicatedInstall } from '../../service/server-config/server-features.testing';
import { providerNameOrDefault, setProviderName } from '../../service/server-config/provider-name';

describe('EeBrandingService', () => {
    let store: ServerConfigStateService;
    let paint: Mock;
    let service: EeBrandingService;
    let document: Document;
    let title: string;

    beforeEach(() => {
        paint = vi.fn().mockName('paint');
        TestBed.configureTestingModule({
            providers: [EeBrandingService, { provide: PRIMARY_PAINTER, useValue: paint }],
        });
        document = TestBed.inject(DOCUMENT);
        title = document.title;
        store = TestBed.inject(ServerConfigStateService);
        service = TestBed.inject(EeBrandingService);
        service.start();
    });

    afterEach(() => {
        setProviderName(null);
        document.title = title;
        document.documentElement.style.removeProperty(ACCENT_VARIABLE);
    });

    // A federated connection's errors name who to contact.
    it('hands the provider\'s name to the sentences that name it, and takes it back when it goes', () => {
        store.set(dedicatedInstall());
        expect(providerNameOrDefault()).toBe('Acme Cloud');

        store.set(configServing({}));
        expect(providerNameOrDefault()).toBe('your storage provider');
    });

    it('leaves the page alone in every install but a provider\'s', () => {
        store.set(configServing({ mcp: true }));
        store.set({ kind: 'older' });

        expect(paint).not.toHaveBeenCalled();
        expect(document.title).toBe(title);
        expect(document.documentElement.style.getPropertyValue(ACCENT_VARIABLE)).toBe('');
        expect(service.branding).toBeNull();
    });

    it('puts a provider\'s colours and name on the page, and puts the app\'s back when they go', () => {
        store.set(dedicatedInstall());

        expect(paint).toHaveBeenCalledTimes(1);
        const theme = paint.mock.lastCall![0];
        expect(theme.shades['500'].toLowerCase()).toBe('#1a73e8');
        expect(theme.light.color).toBe('600');
        expect(theme.dark.color).toBe('400');
        expect(document.documentElement.style.getPropertyValue(ACCENT_VARIABLE)).toBe('#ff6600');
        expect(document.title).toBe('Acme Cloud');

        store.set(configServing({}));

        expect(paint).toHaveBeenCalledTimes(2);
        expect(paint.mock.lastCall![0]).toBe(STREAM_VESSEL_PRIMARY_THEME);
        expect(document.documentElement.style.getPropertyValue(ACCENT_VARIABLE)).toBe('');
        expect(document.title).toBe(title);
    });

    it('paints a darker step where white text needs it', () => {
        store.set(dedicatedInstall('console-session', { name: 'Acme Cloud', colors: { primary: '#ff6600' } }));

        expect(paint.mock.lastCall![0].light.color).toBe('700');
    });

    it('keeps the app\'s colour, and says why once, where no step of the provider\'s is readable', () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        store.set(dedicatedInstall('console-session', { name: 'Acme Cloud', colors: { primary: '#ffeb3b' } }));
        store.set(dedicatedInstall('console-session', { name: 'Acme Cloud', colors: { primary: '#ffeb3b' } }));

        expect(service.branding.primary).toBeNull();
        expect(paint).not.toHaveBeenCalled();
        expect(warn).toHaveBeenCalledTimes(1);
        expect(warn.mock.lastCall![0]).toContain('#ffeb3b');
    });

    it('drops a logo the browser could not load, so the name shows in its place', () => {
        store.set(dedicatedInstall());

        service.logoFailed('https://acme.example/logo.svg');

        expect(service.branding.logoUrl).toBeNull();
        expect(service.branding.name).toBe('Acme Cloud');
    });

    it('repaints nothing when the same answer comes again, kept or fresh', () => {
        store.set(dedicatedInstall());
        const kept = dedicatedInstall();
        store.set({ ...kept, fresh: false } as typeof kept);

        expect(paint).toHaveBeenCalledTimes(1);
    });
});
