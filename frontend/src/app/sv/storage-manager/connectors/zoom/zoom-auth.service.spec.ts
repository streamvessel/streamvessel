import type { MockedObject } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { firstValueFrom, of } from 'rxjs';
import { environment } from '../../../../../environments/environment';
import { WebAuthFlow } from '../../../../service/runtime/web-auth-flow';
import { ZoomApiService } from './zoom-api.service';
import { ZoomAuthService } from './zoom-auth.service';
import { AUTHORIZATION_FRESH_MS, readRedirect, RecordingsAuthorizationDeclined, RecordingsAuthorizationMismatch, usable } from '../recordings/recordings-auth';
import { spyObj } from '../../../../../testing/spy-obj';

describe('ZoomAuthService', () => {
    let api: MockedObject<ZoomApiService>;
    let flow: MockedObject<WebAuthFlow>;
    let service: ZoomAuthService;
    let savedTarget: string;

    beforeEach(() => {
        savedTarget = environment.target;
        api = spyObj<ZoomApiService>('ZoomApiService', ['authorize', 'complete']);
        flow = spyObj<WebAuthFlow>('WebAuthFlow', ['getRedirectUri', 'launch']);
        flow.getRedirectUri.mockImplementation((path: string) => `https://app.test/${path}`);
        TestBed.configureTestingModule({
            providers: [{ provide: ZoomApiService, useValue: api }, { provide: WebAuthFlow, useValue: flow }],
        });
        service = TestBed.inject(ZoomAuthService);
    });

    afterEach(() => Object.assign(environment, { target: savedTarget }));

    it('lands on the shared callback on the web and on its own path in the extension', () => {
        Object.assign(environment, { target: 'web' });
        expect(service.redirectUri()).toBe('https://app.test/oauth2');
        Object.assign(environment, { target: 'extension' });
        expect(service.redirectUri()).toBe('https://app.test/zoom');
    });

    it('authorizes, signs in through the browser and hands the code to the backend', async () => {
        Object.assign(environment, { target: 'web' });
        api.authorize.mockReturnValue(of({ authorizeUrl: 'https://zoom.us/oauth/authorize?state=s1', state: 's1' }));
        flow.launch.mockReturnValue(of('https://app.test/oauth2?code=k&state=s1'));
        api.complete.mockReturnValue(of({ connectionId: 'c1' } as any));

        const saved = await firstValueFrom(service.connect('company', 'Acme', 'c0'));

        expect(api.authorize).toHaveBeenCalledWith('company', 'https://app.test/oauth2', 'c0');
        expect(flow.launch).toHaveBeenCalledWith('https://zoom.us/oauth/authorize?state=s1', true);
        expect(api.complete).toHaveBeenCalledWith('k', 's1', 'Acme');
        expect(saved.connectionId).toBe('c1');
    });

    it('does nothing until subscribed', () => {
        service.connect('personal');
        expect(api.authorize).not.toHaveBeenCalled();
    });

    it('prepares without opening anything, then signs in from what it prepared', async () => {
        Object.assign(environment, { target: 'web' });
        api.authorize.mockReturnValue(of({ authorizeUrl: 'https://zoom.us/oauth/authorize?state=s2', state: 's2' }));
        const prepared = await firstValueFrom(service.prepare('personal'));
        expect(flow.launch).not.toHaveBeenCalled();
        expect(prepared).toEqual(expect.objectContaining({ state: 's2', kind: 'personal' }));

        flow.launch.mockReturnValue(of('https://app.test/oauth2?code=k2&state=s2'));
        api.complete.mockReturnValue(of({ connectionId: 'c2' } as any));
        await firstValueFrom(service.signIn(prepared, 'Mine'));

        expect(api.authorize).toHaveBeenCalledTimes(1);
        expect(api.complete).toHaveBeenCalledWith('k2', 's2', 'Mine');
    });

    it('uses a prepared authorization only for its own kind and connection, and only while fresh', () => {
        const prepared = { authorizeUrl: 'u', state: 's', kind: 'personal' as const, preparedAt: 1_000 };
        expect(usable(prepared, 'personal', undefined, 2_000)).toBe(true);
        expect(usable(prepared, 'company', undefined, 2_000)).toBe(false);
        expect(usable(prepared, 'personal', 'c1', 2_000)).toBe(false);
        expect(usable(prepared, 'personal', undefined, 1_000 + AUTHORIZATION_FRESH_MS)).toBe(false);
        expect(usable(undefined, 'personal', undefined)).toBe(false);
    });

    describe('readRedirect', () => {
        it('reads the code and state off the query', () => {
            expect(readRedirect('https://x/cb?code=a&state=s', 's')).toEqual({ code: 'a', state: 's' });
        });

        it('refuses another attempt\'s state, and a missing code', () => {
            expect(() => readRedirect('https://x/cb?code=a&state=other', 's')).toThrowError(RecordingsAuthorizationMismatch);
            expect(() => readRedirect('https://x/cb?state=s', 's')).toThrowError(RecordingsAuthorizationMismatch);
        });

        it('reports a refusal on Zoom\'s screen', () => {
            expect(() => readRedirect('https://x/cb?error=access_denied&state=s', 's'))
                .toThrowError(RecordingsAuthorizationDeclined);
        });
    });
});
