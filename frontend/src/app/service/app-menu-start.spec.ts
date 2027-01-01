import { TestBed } from '@angular/core/testing';
import { EMPTY, Observable } from 'rxjs';
import { MessageService } from 'primeng/api';
import { AppMenu } from './runtime/app-menu';
import { ExtensionUpdateService } from './extension-update.service';
import { startAppMenu } from './app-menu-start';

class FakeMenu extends AppMenu {
    readonly set = vi.fn();
    readonly native = vi.fn();
    readonly state = vi.fn();
    constructor(readonly available: boolean) {
        super();
    }
    commands(): Observable<string> {
        return EMPTY;
    }
}

describe('startAppMenu', () => {
    it('sends the menu where the host has one, when the page is drawn and before any feature module loads', async () => {
        const menu = new FakeMenu(true);
        // Hears Check for Updates, which the main process may hand over as soon as the menu is set.
        const updates = vi.fn(() => { expect(menu.set).not.toHaveBeenCalled(); return {}; });
        TestBed.configureTestingModule({ providers: [
            { provide: AppMenu, useValue: menu }, { provide: ExtensionUpdateService, useFactory: updates }, MessageService,
        ] });

        TestBed.runInInjectionContext(startAppMenu)();

        await vi.waitFor(() => expect(menu.set).toHaveBeenCalledTimes(1));
        expect(updates).toHaveBeenCalledTimes(1);
    });

    it('loads nothing where the host has no menu', async () => {
        const menu = new FakeMenu(false);
        TestBed.configureTestingModule({ providers: [{ provide: AppMenu, useValue: menu }, MessageService] });

        TestBed.runInInjectionContext(startAppMenu)();

        await new Promise(resolve => setTimeout(resolve, 50));
        expect(menu.set).not.toHaveBeenCalled();
    });
});
