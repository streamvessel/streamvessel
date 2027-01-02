import type { MockedObject } from 'vitest';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { NO_ERRORS_SCHEMA } from '@angular/core';
import { of, throwError } from 'rxjs';
import { ViewerHistoryBarComponent, VersionToShow } from './viewer-history-bar.component';
import { ConnectorRegistry } from '../../../connectors/connector-registry.service';
import { Connector } from '../../../connectors/connector';
import { fakeConnector } from '../../../connectors/testing/fake-connector';
import { fakeRegistry } from '../../../connectors/testing/fake-registry';
import { BucketVersioningStore } from '../../../service/bucket-versioning-store.service';
import { ObjectVersion } from '../../../service/dto/object-version';
import { WriteConflict } from '../../../service/dto/stored-file';
import { AppMessagesService } from '../../../../../service/app-messages.service';
import { ComparePair } from '../../compare/compare-side';
import { VersionRestoreService } from '../version-restore.service';
import { ExplorerItem } from '../../../common/explorer-item';
import { spyObj } from '../../../../../../testing/spy-obj';

const scope = { connectionId: 'c1', rootId: 'b', ownsConnection: true };
const item: ExplorerItem = { id: 'notes/a.txt', parentId: 'notes/', name: 'a.txt', displayPath: 'notes/a.txt', isFolder: false, extension: 'txt' };
const version = (id: string, minutes: number, extra: Partial<ObjectVersion> = {}): ObjectVersion => ({
    key: item.id, versionId: id, latest: false, deleteMarker: false, size: minutes,
    lastModified: new Date(Date.UTC(2026, 9, 21, 10, minutes)).toISOString(), etag: `"${id}"`, ...extra,
});

describe('ViewerHistoryBarComponent', () => {
    let fixture: ComponentFixture<ViewerHistoryBarComponent>;
    let bar: ViewerHistoryBarComponent;
    let connector: MockedObject<Connector>;
    let restorer: MockedObject<VersionRestoreService>;
    let messages: MockedObject<AppMessagesService>;
    let views: (VersionToShow | null)[];
    let pairs: ComparePair[];
    let swaps: ComparePair[];
    let bucketStatus: string;

    const el = (id: string) => fixture.nativeElement.querySelector(`[data-testid="${id}"]`) as HTMLElement | null;

    function openOn(pages: ObjectVersion[][]): void {
        let call = 0;
        connector.listVersions.mockImplementation(() => {
            const page = pages[Math.min(call, pages.length - 1)];
            call++;
            return of({ versions: page, ...(call < pages.length ? { next: { keyMarker: item.id, versionIdMarker: page[page.length - 1].versionId } } : {}) });
        });
        bar.scope = scope;
        bar.item = item;
        bar.ngOnChanges();
        fixture.detectChanges();
    }

    beforeEach(() => {
        connector = fakeConnector();
        restorer = spyObj<VersionRestoreService>('VersionRestoreService', ['restore']);
        messages = spyObj<AppMessagesService>('AppMessagesService', ['showSuccess']);
        TestBed.configureTestingModule({
            declarations: [ViewerHistoryBarComponent],
            schemas: [NO_ERRORS_SCHEMA],
            providers: [
                { provide: ConnectorRegistry, useValue: fakeRegistry(connector) },
                { provide: VersionRestoreService, useValue: restorer },
                { provide: BucketVersioningStore, useValue: { peek: () => 'ON', refresh: () => of(bucketStatus) } },
                { provide: AppMessagesService, useValue: messages },
            ],
        });
        fixture = TestBed.createComponent(ViewerHistoryBarComponent);
        bar = fixture.componentInstance;
        bucketStatus = 'ON';
        views = [];
        pairs = [];
        swaps = [];
        bar.view.subscribe(shown => views.push(shown));
        bar.compare.subscribe(pair => pairs.push(pair));
        bar.swapped.subscribe(pair => swaps.push(pair));
    });

    it('lists the history only when opened, and leaves out deletions', () => {
        expect(connector.listVersions).not.toHaveBeenCalled();
        openOn([[version('v3', 3, { latest: true }), version('d', 2, { deleteMarker: true }), version('v1', 1)]]);

        expect(connector.listVersions).toHaveBeenCalledTimes(1);
        expect(bar.versions.map(v => v.versionId)).toEqual(['v3', 'v1']);
        expect(bar.options[0].label).toContain('current');
    });

    it('steps to an older version read-only, and back to the file as it is now', () => {
        openOn([[version('v3', 3, { latest: true }), version('v2', 2), version('v1', 1)]]);

        bar.step(1);
        fixture.detectChanges();

        const shown = views[0]!;
        expect(shown.version.versionId).toBe('v2');
        expect(shown.scope.version).toEqual({ key: item.id, versionId: 'v2', label: 'Older version' });
        expect(shown.item).toEqual(expect.objectContaining({ size: 2, permission: 'READ' }));
        expect(el('history-restore')).not.toBeNull();
        expect(el('history-back-current')).not.toBeNull();

        el('history-back-current')!.click();
        expect(views[1]).toBeNull();
        expect(bar.shown).toBe(0);
    });

    it('asks for the next page when a step reaches the last version listed', () => {
        openOn([[version('v3', 3, { latest: true }), version('v2', 2)], [version('v1', 1)]]);

        bar.step(1);
        expect(connector.listVersions).toHaveBeenCalledTimes(2);
        bar.step(1);

        expect(views[views.length - 1]!.version.versionId).toBe('v1');
        expect(bar.hasOlder).toBe(false);
    });

    it('opens Compare on the version shown against the one before it, and moves both sides together', () => {
        openOn([[version('v3', 3, { latest: true }), version('v2', 2), version('v1', 1)]]);
        bar.step(1);

        bar.setMode('compare');
        expect(pairs[0].left.versionId).toBe('v1');
        expect(pairs[0].right.versionId).toBe('v2');

        bar.step(-1);
        expect(pairs[1].left.versionId).toBe('v2');
        // The newest side is the file as it is now: its own scope, no version.
        expect(pairs[1].right.scope.version).toBeUndefined();
        expect(pairs[1].right.label).toContain('current');
    });

    it('swaps the sides without asking for new ones', () => {
        openOn([[version('v3', 3, { latest: true }), version('v2', 2)]]);
        bar.setMode('compare');

        bar.swap();

        expect(swaps[0].left.label).toContain('current');
        expect(swaps[0].right.versionId).toBe('v2');
        expect(pairs.length).toBe(1);
    });

    it('offers no Compare on a file with one version, or one that is not text', () => {
        openOn([[version('v1', 1, { latest: true })]]);
        fixture.detectChanges();
        expect(bar.canCompare).toBe(false);
        expect(el('history-only')).not.toBeNull();

        openOn([[version('v2', 2, { latest: true }), version('v1', 1)]]);
        bar.comparable = false;
        bar.setMode('compare');
        expect(bar.mode).toBe('view');
    });

    it('restores the version shown after a confirmation, then shows the file as it now is', () => {
        openOn([[version('v3', 3, { latest: true }), version('v2', 2)]]);
        restorer.restore.mockReturnValue(of({ key: item.id, versionId: 'v4', replacedVersionId: 'v3' } as any));
        bar.step(1);
        fixture.detectChanges();

        el('history-restore')!.click();
        fixture.detectChanges();
        expect(el('history-confirm')?.textContent).toContain('It becomes the current file');
        expect(restorer.restore).not.toHaveBeenCalled();

        el('history-confirm-restore')!.click();

        expect(restorer.restore).toHaveBeenCalledWith(scope, item, expect.objectContaining({ versionId: 'v2' }),
            expect.objectContaining({ versionId: 'v3' }));
        expect(messages.showSuccess).toHaveBeenCalled();
        expect(views[views.length - 1]).toBeNull();
        expect(connector.listVersions).toHaveBeenCalledTimes(2);
    });

    it('asks again, and restores nothing, when versioning was suspended since the confirmation', () => {
        openOn([[version('v3', 3, { latest: true }), version('v2', 2)]]);
        bar.step(1);
        bar.askRestore();
        bucketStatus = 'SUSPENDED';

        bar.restore();

        expect(restorer.restore).not.toHaveBeenCalled();
        expect(bar.confirming).toContain('versioning has just changed');
    });

    it('offers no restore, and says why, to a recipient who may only read', () => {
        openOn([[version('v3', 3, { latest: true }), version('v2', 2)]]);
        bar.scope = { ...scope, ownsConnection: false, history: 'SEE', permission: 'READ' };
        bar.step(1);
        fixture.detectChanges();

        expect((el('history-restore') as HTMLButtonElement).disabled).toBe(true);
        expect(bar.restoreRefused).toBe('Restoring needs read and write access');
        bar.askRestore();
        expect(bar.confirming).toBeNull();
    });

    it('goes back to what the viewer shows when it keeps the file, as with unsaved edits', () => {
        openOn([[version('v3', 3, { latest: true }), version('v2', 2), version('v1', 1)]]);
        bar.step(1);
        bar.accepted();

        bar.step(1);
        bar.refused();
        expect(bar.shown).toBe(1);

        bar.setMode('compare');
        bar.refused();
        expect(bar.mode).toBe('view');
        expect(bar.shown).toBe(1);
    });

    it('says so when the file was saved since the list was read', () => {
        openOn([[version('v3', 3, { latest: true }), version('v2', 2)]]);
        restorer.restore.mockReturnValue(throwError(() => new WriteConflict()));
        bar.step(1);
        bar.askRestore();

        bar.restore();
        fixture.detectChanges();

        expect(el('history-problem')?.textContent).toContain('saved since');
        expect(views[views.length - 1]).toBeNull();
    });
});
