import { ComponentFixture, TestBed } from '@angular/core/testing';
import { NoopAnimationsModule } from '@angular/platform-browser/animations';
import { DialogModule } from 'primeng/dialog';
import { KEY_PLATFORM } from './key-platform';
import { PANE_KEYS } from './pane-keys';
import { MENU_BAR } from './menu-bar';
import { ShortcutListComponent } from './shortcut-list.component';
import { ShortcutListService } from './shortcut-list.service';

describe('ShortcutListComponent', () => {
    let fixture: ComponentFixture<ShortcutListComponent>;
    let component: ShortcutListComponent;
    let list: ShortcutListService;

    function create(paneKeys = false, menuBar = false): void {
        TestBed.configureTestingModule({
            declarations: [ShortcutListComponent],
            imports: [DialogModule, NoopAnimationsModule],
            providers: [{ provide: KEY_PLATFORM, useValue: 'other' }, { provide: PANE_KEYS, useValue: paneKeys },
                { provide: MENU_BAR, useValue: menuBar }],
        });
        fixture = TestBed.createComponent(ShortcutListComponent);
        component = fixture.componentInstance;
        list = TestBed.inject(ShortcutListService);
        fixture.detectChanges();
    }

    beforeEach(() => { create(); });

    afterEach(async () => {
        list.visible.set(false);
        fixture.detectChanges();
        await fixture.whenStable();
        fixture.destroy();
    });

    it('lists every key, grouped, in the platform\'s spelling', async () => {
        list.open();
        fixture.detectChanges();
        await fixture.whenStable();
        const dialog = document.querySelector('[data-testid="shortcut-list"]') as HTMLElement;
        const text = dialog.textContent;
        expect(text).toContain('Moving');
        expect(text).toContain('Ticking');
        expect(text).toContain('Actions');
        const row = (label: string) => Array.from(dialog.querySelectorAll('tr'))
            .find(tr => tr.querySelector('th')?.textContent.trim() === label);
        expect(row('Rename').querySelector('td').textContent.trim()).toBe('F2');
        expect(Array.from(row('Copy').querySelectorAll('kbd')).map(k => k.textContent)).toEqual(['Ctrl+C']);
        expect(row('Jump to a name').querySelector('td').textContent.trim()).toBe('Type its first letters');
        expect(row('Keyboard shortcuts')).toBeTruthy();
    });

    it('lists the F5 row only where the pane keys are on', async () => {
        const rows = async () => {
            list.open();
            fixture.detectChanges();
            await fixture.whenStable();
            return Array.from(document.querySelectorAll('[data-testid="shortcut-list"] th')).map(th => th.textContent.trim());
        };
        expect(await rows()).not.toContain('Copy to another pane');
        expect(await rows()).toContain('Go to pane 1–4');
        list.visible.set(false);
        fixture.detectChanges();
        await fixture.whenStable();
        fixture.destroy();
        TestBed.resetTestingModule();
        create(true);
        expect(await rows()).toContain('Copy to another pane');
    });

    it('lists Refresh only where the host has a menu bar, and no command that has no key', async () => {
        const rows = async () => {
            list.open();
            fixture.detectChanges();
            await fixture.whenStable();
            return Array.from(document.querySelectorAll('[data-testid="shortcut-list"] th')).map(th => th.textContent.trim());
        };
        expect(await rows()).not.toContain('Refresh');
        expect(await rows()).not.toContain('Upload…');
        list.visible.set(false);
        fixture.detectChanges();
        await fixture.whenStable();
        fixture.destroy();
        TestBed.resetTestingModule();
        create(false, true);
        expect(await rows()).toContain('Refresh');
        expect(await rows()).not.toContain('New connection…');
    });

    it('closes and clears the open state', () => {
        list.open();
        fixture.detectChanges();
        component.close();
        expect(list.visible()).toBe(false);
    });

    it('does not stay open when the explorer goes away', () => {
        list.open();
        component.ngOnDestroy();
        expect(list.visible()).toBe(false);
    });
});
