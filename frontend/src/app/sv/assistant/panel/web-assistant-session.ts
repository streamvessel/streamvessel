import { Injectable } from '@angular/core';
import { HttpXsrfTokenExtractor } from '@angular/common/http';
import { AuthService } from '../../../service/auth.service';
import { AssistantSession } from './assistant-agent';

/** The web app's session is its cookie. The CSRF token comes from Angular's own XSRF reader; `CsrfInterceptor` reads one only in a packaged app. */
@Injectable()
export class WebAssistantSession extends AssistantSession {

    constructor(private xsrf: HttpXsrfTokenExtractor, private auth: AuthService) {
        super();
    }

    headers(): Record<string, string> {
        const token = this.xsrf.getToken();
        return token ? { 'X-XSRF-TOKEN': token } : {};
    }

    signIn(): void {
        this.auth.login(undefined, 'forced');
    }
}
