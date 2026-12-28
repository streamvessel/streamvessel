import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideLocationMocks } from '@angular/common/testing';
import { provideRouter, Router, ROUTES } from '@angular/router';
import { FeaturesService } from '../service/features.service';
import { ServerConfigState } from '../service/server-config/server-config';
import { ServerConfigStateService } from '../service/server-config/server-config-state.service';
import { configServing, dedicatedInstall } from '../service/server-config/server-features.testing';
import { environment } from '../../environments/environment';
import { SIGNED_IN_PAGES } from '../extension-points/signed-in-pages';
import { registeredKeepingUrlGuard } from './common/service/registered-keeping-url.guard';
import { SV_ROUTES, SvRoutingModule, signedInPageRoutes } from './sv-routing.module';

describe('the my-profile route', () => {

    @Component({ template: '' })
    class NotFoundStub {}

    const navigateToProfile = async (state: ServerConfigState) => {
        TestBed.configureTestingModule({
            providers: [
                { provide: FeaturesService, useValue: { isEnabled: () => false } },
                provideRouter([
                    ...SV_ROUTES.filter(route => route.path === 'my-profile')
                        .map(route => ({ ...route, component: NotFoundStub })),
                    { path: 'notfound', component: NotFoundStub },
                    { path: '**', redirectTo: '/notfound' },
                ]),
                provideLocationMocks(),
            ]
        });
        TestBed.inject(ServerConfigStateService).set(state);
        const router = TestBed.inject(Router);
        await router.navigateByUrl('/my-profile');
        return router.url;
    };

    it('opens on the shared install', async () => {
        expect(await navigateToProfile(configServing({}))).toBe('/my-profile');
    });

    it('is not found on a provider\'s install', async () => {
        expect(await navigateToProfile(dedicatedInstall())).toBe('/notfound');
    });
});

describe('the contributed pages', () => {

    const PAGE = { path: 'extra', loadComponent: () => Promise.resolve(class {}) };
    let originalTarget: string;

    beforeEach(() => {
        originalTarget = environment.target;
    });

    afterEach(() => {
        environment.target = originalTarget;
    });

    it('are routes beside the app\'s own, under the guard that keeps a link\'s query', () => {
        environment.target = 'web';
        TestBed.configureTestingModule({
            imports: [SvRoutingModule],
            providers: [{ provide: SIGNED_IN_PAGES, useValue: PAGE, multi: true }],
        });

        const routes = TestBed.inject(ROUTES).flat();

        expect(routes).toContain(SV_ROUTES[0]);
        expect(routes.filter(route => route.path === 'extra'))
            .toEqual([{ ...PAGE, canActivate: [registeredKeepingUrlGuard] }]);
    });

    it('are none where nothing contributes one', () => {
        environment.target = 'web';
        TestBed.configureTestingModule({ imports: [SvRoutingModule] });

        expect(TestBed.inject(ROUTES).flat()).toEqual(SV_ROUTES);
    });

    it('are none in a packaged app, which has no account of the console\'s', () => {
        for (const target of ['extension', 'desktop'] as const) {
            environment.target = target;
            expect(signedInPageRoutes([PAGE]), target).toEqual([]);
        }
    });
});
