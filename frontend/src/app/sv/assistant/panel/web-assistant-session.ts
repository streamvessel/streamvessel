import { Injectable } from '@angular/core';
import { HttpXsrfTokenExtractor } from '@angular/common/http';
import { AuthService } from '../../../service/auth.service';
import { AssistantSession } from './assistant-agent';

/** On web the CSRF token comes from Angular's own XSRF reader; `CsrfInterceptor` reads one only in a packaged app. */
@Injectable()
export class WebAssistantSession implements AssistantSession {

    constructor(private xsrf: HttpXsrfTokenExtractor, private auth: AuthService) {
    }

    xsrfToken(): string | null {
        return this.xsrf.getToken();
    }

    signIn(): void {
        this.auth.login(undefined, 'forced');
    }
}
