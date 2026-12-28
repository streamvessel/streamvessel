import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { Location } from '@angular/common';
import { NO_ERRORS_SCHEMA } from '@angular/core';
import { Observable, of, throwError } from 'rxjs';
import { provideHttpClient, withXhr } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { routes } from '../app-routing.module';
import { AuthService } from './auth.service';
import { AccountService } from '../sv/common/service/account.service';
import { AnalyticsService } from './analytics.service';
import { DynamicS3ConnectionService } from '../sv/storage-manager/service/dynamic-s3-connection.service';
import { KeyValueStorage } from './runtime/key-value-storage';
import { FakeKeyValueStorage } from './runtime/testing/fake-key-value-storage';

/** Real routes, real guards, real AuthService — only the two network reads are stubbed. */
describe('after-login redirect with a saved request path', () => {

    const HOUR_MS = 60 * 60 * 1000;
    const KEY = 'savedRequestPath';
    const SOURCE_KEY = 'savedLoginSource';

    /** The format written before paths carried a timestamp. */
    const legacyValue = (path: string) => path;
    const savedAgo = (path: string, ageMs: number) => JSON.stringify({ path, savedAt: Date.now() - ageMs });

    let router: Router;
    let location: Location;

    let askedForShared = false;

    const arrive = async (rawSavedValue: string | null, connectionCount: number, connections$?: Observable<unknown[]>, registration$: Observable<boolean> = of(true)) => {
        TestBed.configureTestingModule({
            schemas: [NO_ERRORS_SCHEMA],
            providers: [
                provideHttpClient(withXhr()),
                provideHttpClientTesting(),
                provideRouter(routes),
                { provide: AccountService, useValue: { getRegistrationCompleted: () => of(true), getAccountData: () => of({}) } },
                // Satisfy AuthService's constructor chain; nothing under test uses them.
                { provide: AnalyticsService, useValue: { trackLogout: () => undefined } },
                { provide: KeyValueStorage, useValue: new FakeKeyValueStorage() },
                {
                    provide: DynamicS3ConnectionService,
                    useValue: {
                        getConnections: (includeShared?: boolean) => {
                            askedForShared = includeShared === true;
                            return connections$ ?? of(new Array(connectionCount).fill({}));
                        }
                    }
                }
            ]
        });

        askedForShared = false;
        localStorage.removeItem(KEY);
        if (rawSavedValue !== null) {
            localStorage.setItem(KEY, rawSavedValue);
        }

        vi.spyOn(TestBed.inject(AuthService), 'isUserLoggedIn').mockReturnValue(of(true));
        vi.spyOn(TestBed.inject(AuthService), 'registrationCompleted$').mockReturnValue(registration$);

        router = TestBed.inject(Router);
        location = TestBed.inject(Location);

        await router.navigateByUrl('/after-login');
    };

    afterEach(() => {
        localStorage.removeItem(KEY);
        localStorage.removeItem(SOURCE_KEY);
    });

    it('sends a first-time user to the terms and keeps the saved path for afterwards', async () => {
        await arrive(savedAgo('/s3-explorer?path=docs', 30_000), 2, undefined, of(false));

        expect(location.path()).toBe('/my-profile');
        expect(localStorage.getItem(KEY)).not.toBeNull();
    });

    it('clears the login source once landing here, even a first-time user sent on to the terms', async () => {
        localStorage.setItem(SOURCE_KEY, JSON.stringify({ source: 'mcp', savedAt: Date.now() }));

        await arrive(null, 2, undefined, of(false));

        expect(location.path()).toBe('/my-profile');
        expect(localStorage.getItem(SOURCE_KEY)).toBeNull();
    });

    it('clears the login source once landing on the normal destination', async () => {
        localStorage.setItem(SOURCE_KEY, JSON.stringify({ source: 'connections_banner', savedAt: Date.now() }));

        await arrive(null, 2);

        expect(location.path()).toBe('/s3-explorer');
        expect(localStorage.getItem(SOURCE_KEY)).toBeNull();
    });

    // Unreachable is not "unregistered": the user lands, and the list withholds account rows itself.
    it('lands anyway when the terms cannot be checked', async () => {
        await arrive(null, 2, undefined, throwError(() => new Error('offline')));

        expect(location.path()).toBe('/s3-explorer');
    });

    it('counts a connection shared with the user when choosing where to land', async () => {
        await arrive(null, 0);
        expect(askedForShared).toBe(true);
    });

    it('lands on the connections list when nothing is saved and there are no connections', async () => {
        await arrive(null, 0);

        expect(location.path()).toBe('/s3-connections');
    });

    it('lands on the explorer when nothing is saved and connections exist', async () => {
        await arrive(null, 2);

        expect(location.path()).toBe('/s3-explorer');
    });

    it('honours a recently saved path that is still a real route', async () => {
        await arrive(savedAgo('/s3-connections', 30_000), 2);

        expect(location.path()).toBe('/s3-connections');
    });

    it('resumes a saved path that carries query params', async () => {
        await arrive(savedAgo('/s3-explorer?path=docs', 30_000), 2);

        expect(location.path(true)).toBe('/s3-explorer?path=docs');
    });

    it('ignores a legacy untimestamped path and clears it, since it may predate a route removal', async () => {
        await arrive(legacyValue('/history'), 0);

        expect(location.path()).toBe('/s3-connections');
        expect(localStorage.getItem(KEY)).toBeNull();
    });

    // Stands in for the chunk fetch failing too — same operator catches both, but a failed
    // dynamic import cannot be provoked from a unit test.
    it('falls back to the connections list when the connections read fails', async () => {
        await arrive(null, 2, throwError(() => new Error('offline')));

        expect(location.path()).toBe('/s3-connections');
    });

    it('ignores a saved path older than the resume window', async () => {
        await arrive(savedAgo('/history', 2 * HOUR_MS), 0);

        expect(location.path()).toBe('/s3-connections');
    });
});
