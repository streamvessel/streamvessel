import { TestBed } from '@angular/core/testing';
import { of, Subject } from 'rxjs';
import { DialogService } from 'primeng/dynamicdialog';
import { ConnectorRegistry } from '../../connectors/connector-registry.service';
import { fakeConnector } from '../../connectors/testing/fake-connector';
import { effectiveCapabilities, NO_CAPABILITIES } from '../../connectors/capabilities';
import { ActionOverlayService } from '../action-overlay.service';
import { VERSION_HISTORY_DIALOG } from '../dialog-components';
import { ExplorerItem } from '../../common/explorer-item';
import { Observable, throwError } from 'rxjs';
import { BucketVersioningStatus } from '../../service/dto/object-version';
import { VersionHistoryComponent } from './version-history.component';
import { VersionHistoryService } from './version-history.service';
import { UNKNOWN_KEPT_MS } from '../../service/bucket-versioning-store.service';

describe('VersionHistoryService.offered: when the item menu shows Version history', () => {
    const file: ExplorerItem = { id: 'notes.txt', parentId: '', name: 'notes.txt', displayPath: 'notes.txt', isFolder: false, extension: 'txt' };
    const folder: ExplorerItem = { ...file, id: 'docs/', name: 'docs', isFolder: true, extension: '' };
    const caps = { ...NO_CAPABILITIES, history: true };
    const own = { connectionId: 'c1', rootId: 'bucket', ownsConnection: true };

    function service(status: BucketVersioningStatus | Observable<never>) {
        const connector = fakeConnector();
        connector.readVersioning!.mockImplementation(() => typeof status === 'string' ? of(status) : status);
        TestBed.configureTestingModule({ providers: [
            VersionHistoryService,
            { provide: VERSION_HISTORY_DIALOG, useValue: VersionHistoryComponent },
            { provide: DialogService, useValue: {} },
            { provide: ActionOverlayService, useValue: {} },
            { provide: ConnectorRegistry, useValue: { for: () => connector } },
        ] });
        const history = TestBed.inject(VersionHistoryService);
        // The first ask starts the bucket's lookup; the fake answers at once.
        history.offered(own, file, caps);
        return history;
    }

    it('shows on an owner\'s file in a bucket that keeps history', () => {
        expect(service('ON').offered(own, file, caps)).toBe(true);
        TestBed.resetTestingModule();
        expect(service('SUSPENDED').offered(own, file, caps)).toBe(true);
    });

    it('leaves it out where the bucket never versioned or cannot', () => {
        expect(service('NEVER_ON').offered(own, file, caps)).toBe(false);
        TestBed.resetTestingModule();
        expect(service('NOT_SUPPORTED').offered(own, file, caps)).toBe(false);
    });

    it('greys it, with the reason, on an Azure account that can keep no versions', () => {
        const azure = { ...own, connector: 'azure' as const };
        const history = service('NOT_SUPPORTED');
        history.offered(azure, file, caps);

        expect(history.offered(azure, file, caps)).toBe(true);
        expect(history.refusal(azure, file)).toContain('hierarchical namespace');
        TestBed.resetTestingModule();
        const reported = service('NOT_REPORTED');
        reported.offered(azure, file, caps);
        expect(reported.offered(azure, file, caps)).toBe(true);
        expect(reported.refusal(azure, file)).toBe('');
    });

    it('leaves it out on a folder, a connector without history, and a shared device record', () => {
        const history = service('ON');

        expect(history.offered(own, folder, caps)).toBe(false);
        expect(history.offered(own, file, effectiveCapabilities({ ...NO_CAPABILITIES, history: false } as any, {}))).toBe(false);
        // Not an account connection: nobody could grant history there.
        expect(history.offered({ ...own, ownsConnection: false }, file, caps)).toBe(false);
    });

    it('greys it for a recipient whose share holds no history, with the reason', () => {
        const history = service('ON');
        const shared = { connectionId: 'c1', rootId: 'bucket', accountConnection: true, ownerEmail: 'owner@example.com' };

        expect(history.offered(shared, file, caps)).toBe(true);
        expect(history.refusal(shared, file)).toBe('The owner has not shared this file\'s history with you');
        // History on another folder of the share: this file's own answer still says none.
        expect(history.refusal({ ...shared, history: 'SEE' }, { ...file, history: 'NONE' })).not.toBe('');
    });

    it('offers it to a recipient whose share holds history at the file', () => {
        const history = service('ON');
        const shared = { connectionId: 'c1', rootId: 'bucket', accountConnection: true, history: 'SEE' as const };
        history.offered(shared, file, caps);

        expect(history.offered(shared, { ...file, history: 'SEE' }, caps)).toBe(true);
        expect(history.refusal(shared, { ...file, history: 'SEE' })).toBe('');
        expect(history.refusal(own, file)).toBe('');
    });

    it('offers it where the bucket\'s state could not be read, and asks again only after a while', () => {
        vi.useFakeTimers();
        try {
            const history = service(throwError(() => new Error('AccessDenied')));
            const connector = TestBed.inject(ConnectorRegistry).for(own);

            // A template asks on every pass; a failed read must not turn that into a request loop.
            for (let pass = 0; pass < 20; pass++) {
                expect(history.offered(own, file, caps)).toBe(true);
            }
            expect(connector.readVersioning).toHaveBeenCalledTimes(1);

            vi.advanceTimersByTime(UNKNOWN_KEPT_MS);
            history.offered(own, file, caps);
            expect(connector.readVersioning).toHaveBeenCalledTimes(2);
        } finally {
            vi.useRealTimers();
        }
    });
});

describe('VersionHistoryService.open', () => {
    const file: ExplorerItem = { id: 'notes.txt', parentId: '', name: 'notes.txt', displayPath: 'notes.txt', isFolder: false, extension: 'txt' };
    const scope = { connectionId: 'c1', rootId: 'bucket', ownsConnection: true };

    function render(open: () => unknown) {
        const overlay = new ActionOverlayService();
        const dialogs = { open: vi.fn(open) };
        TestBed.configureTestingModule({ providers: [
            VersionHistoryService,
            { provide: VERSION_HISTORY_DIALOG, useValue: VersionHistoryComponent },
            { provide: DialogService, useValue: dialogs },
            { provide: ActionOverlayService, useValue: overlay },
            { provide: ConnectorRegistry, useValue: { for: () => fakeConnector() } },
        ] });
        return { overlay, dialogs, history: TestBed.inject(VersionHistoryService) };
    }

    it('counts as open from the click until the dialog closes', () => {
        const onClose = new Subject<void>();
        const { overlay, dialogs, history } = render(() => ({ onClose }));

        history.open(scope, file);
        expect(overlay.count).toBe(1);
        expect(dialogs.open).toHaveBeenCalledWith(VersionHistoryComponent,
            expect.objectContaining({ data: { scope, item: file } }));

        onClose.next();
        onClose.complete();
        expect(overlay.count).toBe(0);
    });

    it('is not left counted as open when no dialog came up', () => {
        const { overlay, history } = render(() => null);

        history.open(scope, file);

        expect(overlay.count).toBe(0);
    });
});
