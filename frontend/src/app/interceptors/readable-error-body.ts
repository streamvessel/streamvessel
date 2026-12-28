import { HttpErrorResponse } from '@angular/common/http';
import { from, Observable, throwError } from 'rxjs';

/**
 * The same failure with its JSON body parsed, where HttpClient left it unread: a `blob` or
 * `arraybuffer` request's error keeps the body in that form, so the server's coded refusal
 * (`{ errorCode, fieldErrors }`) could not be read, and nothing could tell a 503
 * `FederatedKeysUnavailable` from any other 503. Only a body sent as JSON is parsed: a
 * storage's own error (S3 answers XML) and an unparseable body stay exactly as they came.
 */
export function readableErrorBody(error: unknown): Observable<never> {
    if (!(error instanceof HttpErrorResponse) || !isJson(error)) {
        return throwError(() => error);
    }
    const body = error.error;
    if (body instanceof ArrayBuffer) {
        return throwError(() => withBody(error, new TextDecoder().decode(body)));
    }
    if (body instanceof Blob) {
        return from(body.text().then(
            text => Promise.reject(withBody(error, text)),
            () => Promise.reject(error)));
    }
    return throwError(() => error);
}

function isJson(error: HttpErrorResponse): boolean {
    const type = error.headers?.get('Content-Type')?.toLowerCase() ?? '';
    return /^application\/([\w.+-]*\+)?json\b/.test(type);
}

function withBody(error: HttpErrorResponse, text: string): HttpErrorResponse {
    let parsed: unknown;
    try {
        parsed = JSON.parse(text);
    } catch {
        return error;
    }
    return new HttpErrorResponse({
        error: parsed,
        headers: error.headers,
        status: error.status,
        statusText: error.statusText,
        url: error.url ?? undefined,
    });
}
