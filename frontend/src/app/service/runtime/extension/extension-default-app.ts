import { Injectable } from '@angular/core';
import { Observable, throwError } from 'rxjs';
import { DefaultApp } from '../default-app';

/** An extension cannot start a program. */
@Injectable()
export class ExtensionDefaultApp extends DefaultApp {
    readonly available = false;

    open(): Observable<void> {
        return throwError(() => new Error('This app cannot open a file with another program.'));
    }
}
