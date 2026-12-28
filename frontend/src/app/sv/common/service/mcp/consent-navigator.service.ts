import { Inject, Injectable, DOCUMENT } from '@angular/core';
import { authorizeEndpoint } from './mcp-oauth-consent';

/** The consent page's two ways of leaving the app, behind one seam so a spec can stop them. */
@Injectable({ providedIn: 'root' })
export class ConsentNavigator {

    constructor(@Inject(DOCUMENT) private document: Document) {
    }

    /** A full-page navigation: the authorize endpoint is the backend's, not a route of this app. */
    assign(url: string): void {
        this.document.location.assign(url);
    }

    /**
     * A real form, not HttpClient: the answer is a 302 to the client's callback on another origin,
     * which only a top-level navigation can follow.
     */
    post(fields: [string, string][]): void {
        const form = this.document.createElement('form');
        form.method = 'post';
        form.action = authorizeEndpoint();
        form.style.display = 'none';
        for (const [name, value] of fields) {
            const input = this.document.createElement('input');
            input.type = 'hidden';
            input.name = name;
            input.value = value;
            form.appendChild(input);
        }
        this.document.body.appendChild(form);
        form.submit();
    }
}
