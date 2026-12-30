import { Injectable } from '@angular/core';
import { AuthService } from '../../../service/auth.service';
import { AuthTokenService } from '../../../service/auth-token.service';
import { AssistantSession } from './assistant-agent';

/** A packaged app's session is its account token, sent as `AuthTokenInterceptor` sends it. */
@Injectable()
export class ClientTokenAssistantSession implements AssistantSession {

    constructor(private tokens: AuthTokenService, private auth: AuthService) {
    }

    headers(): Record<string, string> {
        const token = this.tokens.token;
        return token ? { Authorization: `Bearer ${token}` } : {};
    }

    /** The token is dead: forgetting it opens the sign-in page. With it gone already, the page is opened here. */
    signIn(): void {
        if (this.tokens.token) {
            void this.tokens.invalidate();
        } else {
            this.auth.login(undefined, 'forced');
        }
    }
}
