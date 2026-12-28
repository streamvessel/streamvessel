import { Injectable } from '@angular/core';
import { Observable, throwError } from 'rxjs';
import { WebAuthFlow } from '../web-auth-flow';

@Injectable()
export class DesktopWebAuthFlow extends WebAuthFlow {
    getRedirectUri(): string {
        throw new Error('WebAuthFlow.getRedirectUri is not available in the desktop runtime target');
    }

    launch(_authUrl: string, _interactive: boolean): Observable<string> {
        return throwError(() => new Error('WebAuthFlow.launch is not available in the desktop runtime target'));
    }
}
