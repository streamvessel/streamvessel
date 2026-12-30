import { spyObj } from '../../../../testing/spy-obj';
import { AuthService } from '../../../service/auth.service';
import { AuthTokenService } from '../../../service/auth-token.service';
import { FakeKeyValueStorage } from '../../../service/runtime/testing/fake-key-value-storage';
import { ClientTokenAssistantSession } from './client-token-assistant-session';

describe('ClientTokenAssistantSession', () => {
    let tokens: AuthTokenService;
    let auth: ReturnType<typeof spyObj<AuthService>>;
    let session: ClientTokenAssistantSession;
    const signIn = (token: string) =>
        tokens.store({ token, expiresAt: new Date(Date.now() + 60_000).toISOString(), email: 'user@example.com' });

    beforeEach(() => {
        tokens = new AuthTokenService(new FakeKeyValueStorage());
        auth = spyObj<AuthService>('AuthService', ['login']);
        session = new ClientTokenAssistantSession(tokens, auth);
    });

    afterEach(() => tokens.clear());

    it('sends the account token, read each time it is asked', async () => {
        expect(session.headers()).toEqual({});
        await signIn('svcs_1');
        expect(session.headers()).toEqual({ Authorization: 'Bearer svcs_1' });
        await signIn('svcs_2');
        expect(session.headers()).toEqual({ Authorization: 'Bearer svcs_2' });
    });

    it('forgets a refused token, which opens the sign-in page', async () => {
        await signIn('svcs_1');
        let ended = 0;
        tokens.invalidated$.subscribe(() => ended++);
        session.signIn();
        await vi.waitFor(() => expect(ended).toBe(1));
        expect(session.headers()).toEqual({});
        expect(auth.login).not.toHaveBeenCalled();
    });

    it('opens the sign-in page itself once the token is gone', () => {
        session.signIn();
        expect(auth.login).toHaveBeenCalledWith(undefined, 'forced');
    });
});
