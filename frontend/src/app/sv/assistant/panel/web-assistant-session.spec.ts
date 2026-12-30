import { TestBed } from '@angular/core/testing';
import { HttpXsrfTokenExtractor } from '@angular/common/http';
import { AuthService } from '../../../service/auth.service';
import { spyObj } from '../../../../testing/spy-obj';
import { WebAssistantSession } from './web-assistant-session';

describe('WebAssistantSession', () => {
    let token: string | null;
    let session: WebAssistantSession;
    let auth: ReturnType<typeof spyObj<AuthService>>;

    beforeEach(() => {
        token = 'from-cookie';
        auth = spyObj<AuthService>('AuthService', ['login']);
        TestBed.configureTestingModule({
            providers: [
                WebAssistantSession,
                { provide: HttpXsrfTokenExtractor, useValue: { getToken: () => token } },
                { provide: AuthService, useValue: auth },
            ],
        });
        session = TestBed.inject(WebAssistantSession);
    });

    // The token HttpClient would send: the agent's fetch is no HttpClient call.
    it('reads the CSRF token Angular reads, each time it is asked', () => {
        expect(session.headers()).toEqual({ 'X-XSRF-TOKEN': 'from-cookie' });
        token = 'renewed';
        expect(session.headers()).toEqual({ 'X-XSRF-TOKEN': 'renewed' });
        token = null;
        expect(session.headers()).toEqual({});
    });

    it('sends the user to sign in as NotAuthorizedInterceptor does', () => {
        session.signIn();
        expect(auth.login).toHaveBeenCalledWith(undefined, 'forced');
    });
});
