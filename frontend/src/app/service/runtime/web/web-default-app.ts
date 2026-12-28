import { Injectable } from '@angular/core';
import { Observable, throwError } from 'rxjs';
import { DefaultApp } from '../default-app';

/** A web page cannot start a program. */
@Injectable()
export class WebDefaultApp extends DefaultApp {
    readonly available = false;

    open(): Observable<void> {
        return throwError(() => new Error('This app cannot open a file with another program.'));
    }
}
