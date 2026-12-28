import type { Mock } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { BehaviorSubject, Subject, distinctUntilChanged, map, of, throwError } from 'rxjs';
import { AuthService } from '../../service/auth.service';
import { environment } from '../../../environments/environment';
import { FeaturesService } from '../../service/features.service';
import { AutomationApiService } from './automation-api.service';
import { WatchedFoldersService } from './watched-folders.service';
import { automation, page } from './testing/automation-fixtures';

describe('WatchedFoldersService', () => {
    let api: {
        list: Mock;
        changed$: Subject<void>;
    };
    let enabled: boolean;
    let session: BehaviorSubject<{
        signedIn: boolean;
        email: string | null;
    }>;
    let originalTarget: string;

    function build(): WatchedFoldersService {
        TestBed.resetTestingModule();
        TestBed.configureTestingModule({ providers: [
                WatchedFoldersService,
                { provide: AutomationApiService, useValue: api },
                { provide: FeaturesService, useValue: { isEnabled: (flag: string) => enabled && flag === 'AUTOMATIONS' } },
                { provide: AuthService, useValue: {
                        sessionKey$: session.pipe(map(s => s.signedIn ? `in:${s.email}` : null), distinctUntilChanged())
                    } },
            ] });
        return TestBed.inject(WatchedFoldersService);
    }

    beforeEach(() => {
        originalTarget = environment.target;
        environment.target = 'web';
        enabled = true;
        session = new BehaviorSubject<{
            signedIn: boolean;
            email: string | null;
        }>({ signedIn: true, email: 'a@example.com' });
        api = {
            list: vi.fn().mockReturnValue(of(page([
                automation({ name: 'Raw', bucket: 'photos', prefix: 'raw/' }),
                automation({ name: 'Root', bucket: 'photos', prefix: '' }),
            ]))),
            changed$: new Subject<void>(),
        };
    });

    afterEach(() => environment.target = originalTarget);

    it('matches the folder itself, with or without its trailing slash', () => {
        const service = build();
        let names: string[] = [];
        service.watching('c1', 'photos', 'raw/').subscribe(list => names = list.map(a => a.name));
        expect(names).toEqual(['Raw']);
        service.watching('c1', 'photos', 'raw').subscribe(list => names = list.map(a => a.name));
        expect(names).toEqual(['Raw']);
        service.watching('c1', 'photos', '').subscribe(list => names = list.map(a => a.name));
        expect(names).toEqual(['Root']);
        service.watching('c2', 'photos', 'raw/').subscribe(list => names = list.map(a => a.name));
        expect(names).toEqual([]);
    });

    it('lists once for every row that asks, and again after a change', () => {
        const service = build();
        const subs = [service.watching('c1', 'photos', 'raw/').subscribe(), service.watching('c1', 'photos', 'a/').subscribe()];
        expect(api.list).toHaveBeenCalledTimes(1);
        api.changed$.next();
        expect(api.list).toHaveBeenCalledTimes(2);
        subs.forEach(sub => sub.unsubscribe());
    });

    it('asks again for a folder opened once the listing is a minute old', () => {
        vi.useFakeTimers();
        try {
            vi.setSystemTime(new Date('2026-11-08T12:00:00Z'));
            const service = build();
            service.watching('c1', 'photos', 'raw/').subscribe();
            service.watching('c1', 'photos', 'a/').subscribe();
            expect(api.list).toHaveBeenCalledTimes(1);
            vi.advanceTimersByTime(61_000);
            service.watching('c1', 'photos', 'b/').subscribe();
            expect(api.list).toHaveBeenCalledTimes(2);
        }
        finally {
            vi.useRealTimers();
        }
    });

    it("drops the listing when the session changes, so another account's automations never mark a folder", () => {
        const service = build();
        let names: string[] = [];
        service.watching('c1', 'photos', 'raw/').subscribe(list => names = list.map(a => a.name));
        expect(names).toEqual(['Raw']);
        api.list.mockReturnValue(of(page([])));
        session.next({ signedIn: false, email: null });
        expect(names).toEqual([]);
        expect(api.list).toHaveBeenCalledTimes(1);
        session.next({ signedIn: true, email: 'b@example.com' });
        expect(api.list).toHaveBeenCalledTimes(2);
        expect(names).toEqual([]);
    });

    it('does not ask again for every folder row after a failure', () => {
        api.list.mockReturnValue(throwError(() => ({ status: 404 })));
        const service = build();
        for (const folder of ['a/', 'b/', 'c/', 'd/'])
            service.watching('c1', 'photos', folder).subscribe();
        expect(api.list).toHaveBeenCalledTimes(1);
    });

    it('asks nothing in a build without automations', () => {
        enabled = false;
        build().watching('c1', 'photos', 'raw/').subscribe();
        environment.target = 'extension';
        enabled = true;
        build().watching('c1', 'photos', 'raw/').subscribe();
        expect(api.list).not.toHaveBeenCalled();
    });
});
