import { NO_ERRORS_SCHEMA } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { Subject, throwError } from 'rxjs';
import { DiskSpace, LocalDisk } from '../../../../service/runtime/local-disk';
import { ConnectorRegistry } from '../../connectors/connector-registry.service';
import { setPinNames } from '../../connectors/disk/disk-ids';
import { ExplorerPanesService } from '../../service/explorer-panes.service';
import { ThisPcHomeComponent } from './this-pc-home.component';

describe('ThisPcHomeComponent', () => {
    let fixture: ComponentFixture<ThisPcHomeComponent>;
    let roots: Subject<string[]>;
    let listRoots: ReturnType<typeof vi.fn>;
    let spaces: { resolve: (value: (DiskSpace | null)[]) => void; reject: (error: unknown) => void };
    let space: ReturnType<typeof vi.fn>;
    let openAt: ReturnType<typeof vi.fn>;
    let navigate: ReturnType<typeof vi.fn>;

    const el = (): HTMLElement => fixture.nativeElement;
    const places = (group: string) => Array.from(el().querySelectorAll(`[data-testid="${group}"] [data-testid="this-pc-place"]`)) as HTMLElement[];

    beforeEach(() => {
        roots = new Subject();
        listRoots = vi.fn(() => roots);
        space = vi.fn(() => new Promise((resolve, reject) => { spaces = { resolve, reject }; }));
        openAt = vi.fn();
        navigate = vi.fn().mockResolvedValue(true);
        setPinNames([{ id: 'pin-abcdefghij', name: 'Projects' }]);
        TestBed.configureTestingModule({
            declarations: [ThisPcHomeComponent],
            schemas: [NO_ERRORS_SCHEMA],
            providers: [
                { provide: ConnectorRegistry, useValue: { for: () => ({ listRoots }) } },
                { provide: LocalDisk, useValue: { space } },
                { provide: ExplorerPanesService, useValue: { whenHydrated: Promise.resolve(), openAt } },
                { provide: Router, useValue: { navigate } },
            ],
        });
        fixture = TestBed.createComponent(ThisPcHomeComponent);
        fixture.detectChanges();
    });

    it('lists the folders and pins apart from the drives, by name', () => {
        expect(el().querySelector('[data-testid="this-pc-home-loading"]')).not.toBeNull();

        roots.next(['home', 'documents', 'drive-c', 'drive-d', 'pin-abcdefghij']);
        fixture.detectChanges();

        expect(el().querySelector('[data-testid="this-pc-home-loading"]')).toBeNull();
        expect(places('this-pc-folders').map(place => place.textContent!.trim())).toEqual(['Home', 'Documents', 'Projects']);
        expect(places('this-pc-drives').map(place => place.getAttribute('data-root-id'))).toEqual(['drive-c', 'drive-d']);
        expect(el().textContent).toContain('Devices and drives');
        expect(space).toHaveBeenCalledWith(['drive-c', 'drive-d']);
    });

    it('shows each drive\'s free space once it is read, and nothing for one that did not answer', async () => {
        roots.next(['home', 'drive-c', 'drive-z']);
        fixture.detectChanges();
        expect(el().querySelectorAll('[data-testid="this-pc-drive-space"]').length).toBe(0);

        spaces.resolve([{ free: 120e9, total: 476e9 }, null]);
        await fixture.whenStable();
        fixture.detectChanges();

        const shown = Array.from(el().querySelectorAll('[data-testid="this-pc-drive-space"]')).map(node => node.textContent!.trim());
        expect(shown).toEqual(['120 GB free of 476 GB']);
        const [c, z] = places('this-pc-drives');
        expect(c.getAttribute('aria-describedby')).toBe('this-pc-space-drive-c');
        expect(z.getAttribute('aria-describedby')).toBeNull();
        expect((c.querySelector('.this-pc-drive-used') as HTMLElement).style.width).toBe('75%');
    });

    it('draws the drives without their space where it cannot be read', async () => {
        roots.next(['drive-c']);
        fixture.detectChanges();
        spaces.reject(new Error('no disk'));
        await fixture.whenStable();
        fixture.detectChanges();
        expect(places('this-pc-drives').length).toBe(1);
        expect(el().querySelectorAll('[data-testid="this-pc-drive-space"]').length).toBe(0);
    });

    it('asks nothing of the drives off Windows, where there are none, and shows no such group', () => {
        roots.next(['home', 'downloads']);
        fixture.detectChanges();
        expect(space).not.toHaveBeenCalled();
        expect(el().querySelector('[data-testid="this-pc-drives"]')).toBeNull();
    });

    it('opens the explorer on the place chosen, in place of the workspace', async () => {
        roots.next(['home', 'drive-d']);
        fixture.detectChanges();

        places('this-pc-drives')[0].click();
        await Promise.resolve();
        await Promise.resolve();

        expect(openAt).toHaveBeenCalledWith({ connectionId: 'this-pc', rootId: 'drive-d', connector: 'disk' });
        expect(navigate).toHaveBeenCalledWith(['s3-explorer']);
    });

    it('offers Try again where the places could not be read', () => {
        roots.error(new Error('main is not serving the disk'));
        fixture.detectChanges();
        expect(el().querySelector('[data-testid="this-pc-home-failed"]')).not.toBeNull();

        listRoots.mockReturnValue(throwError(() => new Error('still not')));
        fixture.componentInstance.load();
        expect(listRoots).toHaveBeenCalledTimes(2);
    });
});
