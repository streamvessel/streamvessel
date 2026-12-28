import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Location } from '@angular/common';
import { provideLocationMocks } from '@angular/common/testing';
import { provideRouter, Router, withRouterConfig } from '@angular/router';
import { SV_ROUTES } from '../../sv-routing.module';
import { UncopiedKeyHolder, UncopiedKeyService } from './uncopied-key.service';

@Component({ template: '' })
class PageStub {}

/** A panel with a key on screen: answers each question when the spec says. */
class Holder implements UncopiedKeyHolder {
    guarding = true;
    asked: { proceed: () => void; stay: () => void; leaving: string }[] = [];
    leave(proceed: () => void, stay: () => void, leaving: 'page'): void {
        this.asked.push({ proceed, stay, leaving });
    }
}

describe('UncopiedKeyService', () => {
    let service: UncopiedKeyService;
    let router: Router;
    let location: Location;
    let holder: Holder;

    /** The real route table's pages that host the Share dialog, with their guards' own deps left out. */
    const hosting = SV_ROUTES.filter(route => route.path === 's3-explorer' || route.path === 's3-connections')
        .map(route => ({ path: route.path, canDeactivate: route.canDeactivate, component: PageStub }));

    beforeEach(async () => {
        TestBed.configureTestingModule({
            providers: [
                provideRouter([...hosting, { path: 'sharing', component: PageStub }, { path: 'login', component: PageStub }],
                    withRouterConfig({ canceledNavigationResolution: 'computed' })),
                provideLocationMocks(),
            ],
        });
        service = TestBed.inject(UncopiedKeyService);
        router = TestBed.inject(Router);
        location = TestBed.inject(Location);
        router.setUpLocationChangeListener();
        holder = new Holder();
        await router.navigateByUrl('/s3-connections');
        await router.navigateByUrl('/s3-explorer');
    });

    afterEach(() => service.release(holder));

    it.each([['no key is held', false], ['its key is copied', true]])('lets a page go when %s', async (_, held) => {
        holder.guarding = false;
        if (held) {
            service.hold(holder);
        }
        expect(await router.navigateByUrl('/sharing')).toBe(true);
        expect(holder.asked).toEqual([]);
    });

    it('lets the sign-in page through, which the app opens when the session has ended', async () => {
        service.hold(holder);
        expect(await router.navigateByUrl('/login?error=sign_in_failed')).toBe(true);
        expect(holder.asked).toEqual([]);
    });

    it('never asks for the explorer rewriting its own query', async () => {
        service.hold(holder);
        expect(await router.navigateByUrl('/s3-explorer?path=docs%2F')).toBe(true);
        expect(await router.navigateByUrl('/s3-explorer')).toBe(true);
        expect(holder.asked).toEqual([]);
    });

    it.each([
        ['stays where it is when the user keeps the key', 'stay', false, '/s3-explorer'],
        ['goes on when the user leaves anyway', 'proceed', true, '/sharing'],
    ] as const)('asks before another page, and %s', async (_, answer, navigated, url) => {
        service.hold(holder);
        const leaving = router.navigateByUrl('/sharing');
        await vi.waitFor(() => expect(holder.asked.length).toBe(1));
        expect(holder.asked[0].leaving).toBe('page');
        holder.asked[0][answer]();
        expect(await leaving).toBe(navigated);
        expect(router.url).toBe(url);
        expect(location.path()).toBe(url);
    });

    it('keeps the history whole when Back is refused: the entry left is still there to go back to', async () => {
        service.hold(holder);
        location.back();
        await vi.waitFor(() => expect(holder.asked.length).toBe(1));
        holder.asked[0].stay();
        await vi.waitFor(() => expect(location.path()).toBe('/s3-explorer'));
        expect(router.url).toBe('/s3-explorer');

        holder.guarding = false;
        location.back();
        await vi.waitFor(() => expect(router.url).toBe('/s3-connections'));
    });

    it('asks the browser before a reload or a closed tab, only while a key is uncopied', () => {
        // Only this service's listener: one another spec left on the window would answer too.
        const added = vi.spyOn(window, 'addEventListener');
        const removed = vi.spyOn(window, 'removeEventListener');
        const listener = () => added.mock.calls.find(([type]) => type === 'beforeunload')?.[1] as EventListener | undefined;
        const unload = () => {
            const handler = listener();
            if (!handler || removed.mock.calls.some(([type, fn]) => type === 'beforeunload' && fn === handler)) { return false; }
            const event = new Event('beforeunload', { cancelable: true }) as BeforeUnloadEvent;
            handler(event);
            return event.defaultPrevented;
        };
        service.hold(holder);
        expect(unload()).toBe(true);
        holder.guarding = false;
        expect(unload()).toBe(false);
        holder.guarding = true;
        service.release(holder);
        expect(unload()).toBe(false);
    });
});
