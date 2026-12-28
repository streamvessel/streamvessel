import { TestBed } from '@angular/core/testing';
import { provideLocationMocks } from '@angular/common/testing';
import { ROUTER_CONFIGURATION } from '@angular/router';
import { AppRoutingModule, routes } from './app-routing.module';
import { AppLayoutComponent } from './layout/app.layout.component';

describe('app routes (web)', () => {

    it('mounts the app shell at the root path (no landing module)', () => {
        const first = routes.find(r => r.path === '');
        expect(first, 'a root route must exist').toBeDefined();
        expect(first!.component).toBe(AppLayoutComponent);
        expect((first as any).loadChildren).toBeUndefined();
    });

    it('externally redirects each retired site path', () => {
        for (const page of ['tos', 'privacy', 'faq', 'contact-us']) {
            const route = routes.find(r => r.path === page);
            expect(route, page).toBeDefined();
            expect((route as any)!.canActivate?.length, page).toBe(1);
        }
    });
});

describe('the app router', () => {
    it('puts a refused Back on the entry it left, so the history stays whole (uncopiedKeyGuard)', () => {
        TestBed.configureTestingModule({ imports: [AppRoutingModule], providers: [provideLocationMocks()] });
        expect(TestBed.inject(ROUTER_CONFIGURATION).canceledNavigationResolution).toBe('computed');
    });
});
