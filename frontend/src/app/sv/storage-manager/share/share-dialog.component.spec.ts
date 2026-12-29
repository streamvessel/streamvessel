import type { MockedObject } from 'vitest';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { Component, EventEmitter, Input, NO_ERRORS_SCHEMA, Output, ChangeDetectionStrategy } from '@angular/core';
import { By } from '@angular/platform-browser';
import { GuardsCheckEnd, Router } from '@angular/router';
import { DialogService, DynamicDialogConfig, DynamicDialogRef } from 'primeng/dynamicdialog';
import { Subject, of, throwError } from 'rxjs';
import { ConnectorRegistry } from '../connectors/connector-registry.service';
import { DynamicS3ConnectionService } from '../service/dynamic-s3-connection.service';
import { ConnectionShareService } from '../connectors/s3/backend/connection-share.service';
import { PublicLinkApiService } from '../public-link/public-link-api.service';
import { FeaturesService } from '../../../service/features.service';
import { AnalyticsService } from '../../../service/analytics.service';
import { ExplorerItem } from '../common/explorer-item';
import { ConnectionTypeResolver } from '../service/connection-type-resolver';
import { ConnectionTypeEnum } from '../service/dto/connection';
import { ShareDialogComponent, ShareDialogData, shareDialogTitle } from './share-dialog.component';
import { ServerFeatures } from '../../../service/server-config/server-features.service';
import { McpTokenService } from '../../common/service/mcp/mcp-token.service';
import { AiAccessPanelComponent } from './ai-access-panel.component';
import { spyObj } from '../../../../testing/spy-obj';
import { provideDialogService } from '../../../service/app-dialog.service';

const file: ExplorerItem = { id: 'docs/q3.pdf', parentId: 'docs/', name: 'q3.pdf', displayPath: 'docs/q3.pdf', isFolder: false, extension: 'pdf' };
const folder: ExplorerItem = { id: 'docs/', parentId: '', name: 'docs', displayPath: 'docs/', isFolder: true, extension: '' };

// Stand-ins with the real selectors and outputs, so a binding the template drops or misspells
// fails here rather than leaving the chips frozen.
@Component({ selector: 'app-manage-access', template: '', changeDetection: ChangeDetectionStrategy.Eager,
 standalone: false })
class ManageAccessStub {
    @Input()
    data: unknown;
    @Input()
    embedded = false;
    @Output()
    readonly invitedChange = new EventEmitter<number>();
}

@Component({ selector: 'app-public-link-panel', template: '', changeDetection: ChangeDetectionStrategy.Eager,
 standalone: false })
class PublicLinkPanelStub {
    @Input()
    storageDescriptor: unknown;
    @Input()
    item: unknown;
    @Output()
    readonly countChange = new EventEmitter<number>();
}

@Component({ selector: 'app-ai-access-panel', template: '', changeDetection: ChangeDetectionStrategy.Eager,
 standalone: false, providers: [{ provide: AiAccessPanelComponent, useExisting: AiPanelStub }] })
class AiPanelStub {
    @Input()
    place: unknown;
    @Input()
    connection: unknown;
    guarding = false;
    readonly leave = vi.fn();
    static last?: AiPanelStub;
    constructor() { AiPanelStub.last = this; }
}

describe('ShareDialogComponent', () => {
    let fixture: ComponentFixture<ShareDialogComponent>;
    let events: Subject<unknown>;
    let ref: MockedObject<DynamicDialogRef>;
    let shares: MockedObject<ConnectionShareService>;
    let links: MockedObject<PublicLinkApiService>;
    let connections: MockedObject<DynamicS3ConnectionService>;
    let connectionType: ConnectionTypeEnum;
    const dialog = () => fixture.componentInstance;
    const el = () => fixture.nativeElement as HTMLElement;

    function open(data: ShareDialogData): void {
        TestBed.overrideProvider(DynamicDialogConfig, { useValue: { data, header: '' } });
        fixture = TestBed.createComponent(ShareDialogComponent);
        fixture.detectChanges();
    }

    beforeEach(() => {
        events = new Subject();
        ref = spyObj<DynamicDialogRef<any>>('DynamicDialogRef', ['close']);
        shares = spyObj<ConnectionShareService>('ConnectionShareService', ['list']);
        shares.list.mockReturnValue(of([]));
        connectionType = ConnectionTypeEnum.cloud;
        connections = spyObj<DynamicS3ConnectionService>('DynamicS3ConnectionService', ['getConnection', 'getDeviceConnection', 'getConnections', 'getBuckets']);
        connections.getBuckets.mockReturnValue(of(['acme-finance', 'acme-design']));
        connections.getConnection.mockReturnValue(of({ connectionId: 'c', connectionName: 'Main', owned: true } as never));
        connections.getConnections.mockReturnValue(of([{ connectionId: 'c', connectionName: 'Main', owned: true }] as never));
        links = spyObj<PublicLinkApiService>('PublicLinkApiService', ['list']);
        links.list.mockReturnValue(of([]));
        TestBed.configureTestingModule({
            declarations: [ShareDialogComponent, ManageAccessStub, PublicLinkPanelStub, AiPanelStub],
            providers: [
                provideDialogService(),
                { provide: DynamicDialogConfig, useValue: {} },
                { provide: DynamicDialogRef, useValue: ref },
                { provide: Router, useValue: { events, url: '/s3-explorer?path=docs%2F', navigate: vi.fn() } },
                { provide: ConnectorRegistry, useValue: { for: () => ({ capabilities: () => ({ share: 'presigned' }) }) } },
                { provide: DynamicS3ConnectionService, useValue: connections },
                { provide: ConnectionTypeResolver, useValue: { typeOf: () => of(connectionType) } },
                { provide: ConnectionShareService, useValue: shares },
                { provide: PublicLinkApiService, useValue: links },
                { provide: FeaturesService, useValue: { isEnabled: () => true } },
                { provide: McpTokenService, useValue: { tokens$: of([]), refresh: () => undefined } },
                { provide: AnalyticsService, useValue: spyObj<AnalyticsService>('AnalyticsService', ['trackManageAccessOpened']) },
            ],
            schemas: [NO_ERRORS_SCHEMA],
        });
    });

    it('opens a folder on Invite people and shows all three ways', () => {
        open({ storageDescriptor: { connectionId: 'c', rootId: 'b', canManageAccess: true }, items: [folder] });
        expect(dialog().method).toBe('people');
        expect(el().querySelectorAll('[role="tab"]').length).toBe(3);
        expect(el().querySelector('app-manage-access')).not.toBeNull();
        expect(el().querySelector('[data-testid="share-where"]')!.textContent).toContain('Main › b › docs');
    });

    it('opens on the public link an item already has, and says so at the top', () => {
        links.list.mockReturnValue(of([{ id: 'l', connectionId: 'c', bucket: 'b', key: 'docs/', folder: true } as never]));
        open({ storageDescriptor: { connectionId: 'c', rootId: 'b', canManageAccess: true }, items: [folder] });
        expect(dialog().method).toBe('public');
        expect(el().querySelector('[data-testid="share-summary-public"]')!.getAttribute('aria-label')).toBe('1 public link');
    });

    it('counts people invited to a file’s folder, but not visitors who added a public link', () => {
        shares.list.mockReturnValue(of([
            { shareId: '1', bucket: 'b', keyPrefix: 'docs/', recipientEmail: 'a@x.io' },
            { shareId: '2', bucket: 'b', keyPrefix: 'docs/', recipientEmail: 'v@x.io', publicLinkId: 'l' },
            { shareId: '3', bucket: 'b', keyPrefix: 'other/', recipientEmail: 'o@x.io' },
        ] as never));
        open({ storageDescriptor: { connectionId: 'c', rootId: 'b', canManageAccess: true }, items: [file] });
        expect(dialog().existing).toEqual({ people: 1, publicLinks: 0 });
        expect(dialog().method).toBe('public');
    });

    it('keeps the summary in step with what the panels do', () => {
        open({ storageDescriptor: { connectionId: 'c', rootId: 'b', canManageAccess: true }, items: [folder] });
        dialog().choose('public');
        fixture.detectChanges();
        fixture.debugElement.query(By.directive(PublicLinkPanelStub)).componentInstance.countChange.emit(1);
        fixture.debugElement.query(By.directive(ManageAccessStub)).componentInstance.invitedChange.emit(2);
        fixture.detectChanges();
        expect(el().querySelector('[data-testid="share-summary-public"]')!.getAttribute('aria-label')).toBe('1 public link');
        expect(el().querySelector('[data-testid="share-summary-people"]')!.getAttribute('aria-label')).toBe('2 invited');
    });

    it('keeps a panel’s work when switching tabs and back', () => {
        open({ storageDescriptor: { connectionId: 'c', rootId: 'b', canManageAccess: true }, items: [folder] });
        dialog().choose('public');
        fixture.detectChanges();
        dialog().choose('people');
        fixture.detectChanges();
        const panels = el().querySelectorAll('app-public-link-panel');
        expect(panels.length).toBe(1);
        expect((panels[0] as HTMLElement).hidden).toBe(true);
    });

    it('turns a file into its folder when inviting people', () => {
        open({ storageDescriptor: { connectionId: 'c', rootId: 'b', canManageAccess: true }, items: [file] });
        expect(dialog().method).toBe('public');
        dialog().choose('people');
        fixture.detectChanges();
        expect(el().querySelector('[data-testid="share-unavailable"]')!.textContent).toContain('Invites cover a folder');
        (el().querySelector('[data-testid="share-fix"]') as HTMLButtonElement).click();
        fixture.detectChanges();
        expect(dialog().items).toEqual([expect.objectContaining({ id: 'docs/', isFolder: true })]);
        expect(dialog().method).toBe('people');
        expect(el().querySelector('app-manage-access')).not.toBeNull();
    });

    it('reads no one else’s grants on a connection it does not own', () => {
        open({ storageDescriptor: { connectionId: 'c', rootId: 'b', canManageAccess: false }, items: [file] });
        expect(shares.list).not.toHaveBeenCalled();
        expect(links.list).not.toHaveBeenCalled();
        expect(dialog().method).toBe('presigned');
    });

    it('reads a device connection from the device, not from the account’s listing', () => {
        connectionType = ConnectionTypeEnum.local;
        connections.getDeviceConnection.mockReturnValue(of({ connectionId: 'c', connectionName: 'Main', type: ConnectionTypeEnum.local } as never));
        open({ storageDescriptor: { connectionId: 'c', rootId: 'b' }, items: [file] });
        expect(connections.getConnections).not.toHaveBeenCalled();
        expect(dialog().states.find(s => s.method === 'people')!.fix!.kind).toBe('connections');
    });

    it('says why a SAS token saved on this device signs no link, instead of trying', () => {
        connectionType = ConnectionTypeEnum.local;
        connections.getDeviceConnection.mockReturnValue(of({
            connectionId: 'c', connectionName: 'Main', connector: 'azure', auth: 'sas', type: ConnectionTypeEnum.local,
        } as never));
        open({ storageDescriptor: { connectionId: 'c', rootId: 'b', connector: 'azure' }, items: [file] });
        expect(dialog().method).toBe('presigned');
        expect(el().querySelector('[data-testid="share-unavailable"]')!.textContent).toContain('SAS token');
        expect(el().querySelector('app-presigned-link-panel')).toBeNull();
    });

    it('closes when a move to another page passes its guards, not when the explorer rewrites its query', () => {
        open({ storageDescriptor: { connectionId: 'c', rootId: 'b', canManageAccess: true }, items: [folder] });
        const checked = (id: number, url: string, pass: boolean) => new GuardsCheckEnd(id, url, url, null as never, pass);
        events.next(checked(1, '/s3-explorer?path=other%2F', true));
        expect(ref.close).not.toHaveBeenCalled();
        // The page's guard asked about an uncopied key, and the user stayed.
        events.next(checked(2, '/sharing', false));
        expect(ref.close).not.toHaveBeenCalled();
        events.next(checked(3, '/sharing', true));
        expect(ref.close).toHaveBeenCalled();
    });

    const withAiApps = () => {
        TestBed.overrideProvider(FeaturesService, { useValue: { isEnabled: (name: string) => name !== 'DISABLE_LOGIN' } });
        TestBed.overrideProvider(ServerFeatures, { useValue: { state: () => 'shown', shown: () => true } });
    };
    const panel = () => fixture.debugElement.query(By.directive(AiPanelStub))?.componentInstance as AiPanelStub;

    describe('AI apps', () => {
        beforeEach(withAiApps);
        const owned = { connectionId: 'c', rootId: 'b', canManageAccess: true };

        it('sits beside the other ways, and opens on it when asked', () => {
            open({ storageDescriptor: owned, items: [folder], method: 'ai' });
            expect(el().querySelectorAll('[role="tab"]').length).toBe(4);
            expect(dialog().method).toBe('ai');
            expect(panel().place).toEqual({ connectionId: 'c', bucket: 'b', keyPrefix: 'docs/', name: 'docs' });
        });

        it('opens on its own for a folder shared with you, titled for AI apps', () => {
            const shared = { connectionId: 'c', rootId: 'b', accountConnection: true };
            connections.getConnections.mockReturnValue(of([{ connectionId: 'c', connectionName: 'Main', owned: false, ownerEmail: 'a@x.io' }] as never));
            const refresh = vi.fn();
            TestBed.overrideProvider(McpTokenService, { useValue: { refresh, tokens$: of([]) } });
            open({ storageDescriptor: shared, items: [folder], method: 'ai' });
            expect(refresh).toHaveBeenCalled();
            expect(el().querySelectorAll('[role="tab"]').length).toBe(0);
            expect(dialog().states.map(st => st.method)).toEqual(['ai']);
            expect(shareDialogTitle({ storageDescriptor: shared, items: [folder], method: 'ai' })).toBe('Use “docs” with AI apps');
            expect(el().querySelector('app-ai-access-panel')).not.toBeNull();
        });

        it('turns a file into its folder, and says what it does otherwise', () => {
            open({ storageDescriptor: owned, items: [file], method: 'ai' });
            expect(el().querySelector('[data-testid="share-unavailable"]')!.textContent).toContain('AI apps get a whole folder or bucket, not single files.');
            (el().querySelector('[data-testid="share-fix"]') as HTMLButtonElement).click();
            fixture.detectChanges();
            expect(dialog().method).toBe('ai');
            expect(panel().place).toEqual(expect.objectContaining({ keyPrefix: 'docs/' }));
        });

        it('counts the keys limited to the folder, and opens on them when one is exactly here', () => {
            const refresh = vi.fn();
            TestBed.overrideProvider(McpTokenService, { useValue: { refresh, tokens$: of([
                { id: 't', name: 'k', expiresAt: null, revokedAt: null, scopes: [{ connectionId: 'c', bucket: 'b', keyPrefix: 'docs/' }] },
            ]) } });
            open({ storageDescriptor: owned, items: [folder] });
            expect(refresh).toHaveBeenCalled();
            expect(dialog().method).toBe('ai');
            expect(el().querySelector('[data-testid="share-summary-ai"]')!.getAttribute('aria-label')).toBe('1 AI app');
        });

        it('asks the panel before switching away, or closing, while a key is uncopied', () => {
            open({ storageDescriptor: owned, items: [folder], method: 'ai' });
            panel().guarding = true;
            dialog().choose('people');
            expect(dialog().method).toBe('ai');
            expect(panel().leave).toHaveBeenCalledTimes(1);
            panel().leave.mock.calls[0][0]();
            expect(dialog().method).toBe('people');

            const escape = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
            const wrapper = document.createElement('div');
            wrapper.className = 'p-dialog';
            document.body.appendChild(wrapper);
            wrapper.appendChild(el());
            // An open fold is no open list: Escape still asks. An open select keeps its Escape.
            const fold = document.createElement('button');
            fold.setAttribute('aria-expanded', 'true');
            wrapper.appendChild(fold);
            const select = document.createElement('span');
            select.setAttribute('role', 'combobox');
            select.setAttribute('aria-expanded', 'true');
            wrapper.appendChild(select);
            const forList = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
            document.dispatchEvent(forList);
            expect(forList.defaultPrevented).toBe(false);
            select.remove();
            document.dispatchEvent(escape);
            expect(escape.defaultPrevented).toBe(true);
            expect(panel().leave).toHaveBeenCalledTimes(2);
            panel().leave.mock.calls[1][0]();
            expect(ref.close).toHaveBeenCalled();
            wrapper.remove();
        });
    });

    // In the real PrimeNG dialog: its own Escape, × and mask handlers must not get there first.
    it('keeps the dialog open on Escape, × and the mask while a key is uncopied, and closes once it is copied', async () => {
        withAiApps();
        const opened = TestBed.inject(DialogService).open(ShareDialogComponent, {
            data: { storageDescriptor: { connectionId: 'c', rootId: 'b', accountConnection: true, canManageAccess: true },
                items: [folder], method: 'ai' } satisfies ShareDialogData,
            header: 'Share', closable: true, dismissableMask: true, modal: true,
        })!;
        let closed = false;
        opened.onClose.subscribe(() => closed = true);
        const dialogEl = await vi.waitFor(() => {
            const found = document.querySelector('.p-dialog');
            expect(found).not.toBeNull();
            expect(AiPanelStub.last).toBeDefined();
            return found as HTMLElement;
        });
        const panelNow = AiPanelStub.last!;
        panelNow.guarding = true;

        dialogEl.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
        (dialogEl.querySelector('.p-dialog-close-button') as HTMLElement).click();
        const mask = document.querySelector('.p-dialog-mask') as HTMLElement;
        mask.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
        mask.dispatchEvent(new MouseEvent('click', { bubbles: true }));
        await new Promise(resolve => setTimeout(resolve, 50));
        expect(closed).toBe(false);
        // Escape, ×, and the mask's mousedown and click: each asks, a later question replacing the one before.
        expect(panelNow.leave).toHaveBeenCalledTimes(4);

        panelNow.guarding = false;
        dialogEl.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
        await vi.waitFor(() => expect(closed).toBe(true));
    });

    describe('a connection from the Connections page', () => {
        beforeEach(withAiApps);
        const mine = { connectionId: 'c', connectionName: 'Main', owned: true };
        const ownedScope = { connectionId: 'c', rootId: '', accountConnection: true, canManageAccess: true };
        const people = () => fixture.debugElement.query(By.directive(ManageAccessStub))?.componentInstance as ManageAccessStub;

        it('offers Invite people and AI apps on the whole connection, Where picking a bucket for AI apps', () => {
            open({ storageDescriptor: ownedScope, items: [], connection: mine });
            expect(dialog().states.map(st => st.method)).toEqual(['people', 'ai']);
            expect(dialog().states.every(st => st.available)).toBe(true);
            expect(dialog().method).toBe('people');
            expect(people().embedded, 'the Connections page’s own scope controls').toBe(false);
            expect(people().data).toEqual({ connectionId: 'c', connectionName: 'Main' });
            expect(dialog().whereOptions.map(o => o.label)).toEqual(['Whole connection', 'acme-finance', 'acme-design']);
            expect(el().querySelector('[data-testid="share-where-select"]'), 'People has its own scope control')
                .toBeNull();

            dialog().choose('ai');
            fixture.detectChanges();
            expect(el().querySelector('[data-testid="share-where-select"]')).not.toBeNull();
            expect(panel().place).toEqual({ connectionId: 'c', name: 'Main' });

            dialog().chooseWhere('acme-design');
            fixture.detectChanges();
            expect(panel().place).toEqual({ connectionId: 'c', bucket: 'acme-design', name: 'acme-design' });
            dialog().choose('people');
            fixture.detectChanges();
            expect(people().data).toEqual({ connectionId: 'c', connectionName: 'Main', prefillPath: 'acme-design/' });
        });

        it('starts the panels over on a new place, asking first while a key is uncopied', () => {
            open({ storageDescriptor: ownedScope, items: [], connection: mine, method: 'ai' });
            const before = panel();
            before.guarding = true;
            dialog().whereSelected = 'acme-finance';
            dialog().chooseWhere('acme-finance');
            expect(before.leave).toHaveBeenCalledTimes(1);
            // The user keeps the key: the picker goes back.
            before.leave.mock.calls[0][1]();
            expect(dialog().whereSelected).toBe('');
            expect(dialog().whereBucket).toBe('');

            dialog().chooseWhere('acme-finance');
            before.leave.mock.calls[1][0]();
            fixture.detectChanges();
            expect(panel()).not.toBe(before);
            expect(panel().place).toEqual(expect.objectContaining({ bucket: 'acme-finance' }));
        });

        it('fixes Where to the place a limited connection reaches, with no picker', () => {
            open({ storageDescriptor: { ...ownedScope, rootId: 'brand' }, items: [], method: 'ai',
                connection: { ...mine, bucketPath: 'brand/press' } });
            expect(connections.getBuckets).not.toHaveBeenCalled();
            expect(el().querySelector('[data-testid="share-where-select"]')).toBeNull();
            expect(el().querySelector('[data-testid="share-where"]')!.textContent).toContain('Main › brand › press');
            expect(panel().place).toEqual({ connectionId: 'c', bucket: 'brand', keyPrefix: 'press/', name: 'press' });
        });

        it('offers AI apps alone on a connection shared with you', () => {
            connections.getConnections.mockReturnValue(of([{ connectionId: 'c', connectionName: 'Main', owned: false, ownerEmail: 'a@x.io' }] as never));
            open({ storageDescriptor: { ...ownedScope, canManageAccess: false }, items: [], method: 'ai',
                connection: { ...mine, owned: false } });
            expect(dialog().states.map(st => st.method)).toEqual(['ai']);
            expect(el().querySelectorAll('[role="tab"]').length).toBe(0);
            expect(panel().place).toEqual({ connectionId: 'c', name: 'Main' });
        });

        it('keeps the whole connection alone where its buckets cannot be listed', () => {
            connections.getBuckets.mockReturnValue(throwError(() => new Error('AccessDenied')));
            open({ storageDescriptor: ownedScope, items: [], connection: mine });
            expect(dialog().whereOptions).toEqual([{ label: 'Whole connection', value: '' }]);
        });
    });
});
