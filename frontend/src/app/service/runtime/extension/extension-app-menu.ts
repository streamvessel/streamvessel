import { Injectable } from '@angular/core';
import { EMPTY, Observable } from 'rxjs';
import { AppMenu } from '../app-menu';

@Injectable()
export class ExtensionAppMenu extends AppMenu {
    readonly available = false;
    set(): void {}
    commands(): Observable<string> { return EMPTY; }
    native(): void {}
    state(): void {}
}
