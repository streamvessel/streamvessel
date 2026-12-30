import { Injectable } from '@angular/core';
import { AuthTokenService } from '../../../service/auth-token.service';
import { AssistantSession } from './assistant-agent';

/** A packaged app's session is its account token, sent as `AuthTokenInterceptor` sends it. */
@Injectable()
export class ClientTokenAssistantSession extends AssistantSession {

    constructor(private tokens: AuthTokenService) {
        super();
    }

    headers(): Record<string, string> {
        const token = this.tokens.token;
        return token ? { Authorization: `Bearer ${token}` } : {};
    }

    /** The token is dead: forgetting it opens the sign-in page. */
    signIn(): void {
        void this.tokens.invalidate();
    }
}
