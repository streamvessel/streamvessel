import type { MockedObject } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { of } from 'rxjs';
import { environment } from '../../../../../environments/environment';
import { WebAuthFlow } from '../../../../service/runtime/web-auth-flow';
import { WebexAuthService } from './webex-auth.service';
import { WebexApiService } from './webex-api.service';
import { RecordingsAuthorizationDeclined } from '../recordings/recordings-auth';
import { spyObj } from '../../../../../testing/spy-obj';

describe('WebexAuthService', () => {
    let service: WebexAuthService;
    let api: MockedObject<WebexApiService>;
    let flow: MockedObject<WebAuthFlow>;
    let savedTarget: string;

    beforeEach(() => {
        savedTarget = environment.target;
        api = spyObj<WebexApiService>('WebexApiService', ['authorize', 'complete']);
        flow = spyObj<WebAuthFlow>('WebAuthFlow', ['getRedirectUri', 'launch']);
        flow.getRedirectUri.mockImplementation((path: string) => `https://app.test/${path}`);
        TestBed.configureTestingModule({
            providers: [{ provide: WebexApiService, useValue: api }, { provide: WebAuthFlow, useValue: flow }],
        });
        service = TestBed.inject(WebexAuthService);
    });

    afterEach(() => Object.assign(environment, { target: savedTarget }));

    it('lands on the web\'s one page, and on its own path in the extension', () => {
        Object.assign(environment, { target: 'web' });
        expect(service.redirectUri()).toBe('https://app.test/oauth2');
        Object.assign(environment, { target: 'extension' });
        expect(service.redirectUri()).toBe('https://app.test/webex');
    });

    it('says Webex declined, in Webex\'s name', async () => {
        flow.launch.mockReturnValue(of('https://app.test/oauth2?error=access_denied&state=s'));
        const prepared = { authorizeUrl: 'u', state: 's', kind: 'personal' as const, preparedAt: Date.now() };

        let failure: unknown;
        service.signIn(prepared).subscribe({ error: e => failure = e });

        expect(failure).toEqual(expect.any(RecordingsAuthorizationDeclined));
        expect((failure as Error).message).toContain('Webex did not authorize');
        expect(api.complete).not.toHaveBeenCalled();
    });
});
