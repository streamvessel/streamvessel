import type { Mock, MockedObject } from 'vitest';
import { EMPTY } from 'rxjs';
import { TestBed } from '@angular/core/testing';
import { ItemMenuActionService, ItemMenuEventAction } from './item-menu-action.service';
import { ActionsService } from '../../file-actions/actions.service';
import { ItemMenuEvent, SelectionMenu } from './ItemMenuEvent';
import { ExplorerClipboardService } from '../../file-actions/clipboard/explorer-clipboard.service';
import { parentOf } from '../../common/explorer-item';
import { ConnectorRegistry } from '../../connectors/connector-registry.service';
import { fakeRegistry } from '../../connectors/testing/fake-registry';
import { FAKE_CAPABILITIES, fakeConnector } from '../../connectors/testing/fake-connector';
import { ConnectorCapabilities } from '../../connectors/capabilities';
import { Connector } from '../../connectors/connector';
import { SendToDriveService } from '../../file-actions/send-to-drive/send-to-drive.service';
import { ImportFromDriveService } from '../../file-actions/import-from-drive/import-from-drive.service';
import { FeaturesService } from '../../../../service/features.service';
import { KEY_PLATFORM } from '../../common/keyboard/key-platform';
import { environment } from '../../../../../environments/environment';
import { LogViewerService } from '../../file-actions/log-viewer/log-viewer.service';
import { AutomationDialogService } from '../../../automations/automation-dialog.service';
import { ExplorerItem } from '../../common/explorer-item';
import { spyObj } from '../../../../../testing/spy-obj';
import type { MultiFileDownloadService } from '../../file-actions/file-downloader/multi-file-download.service';
import type { FileDownloaderService } from '../../file-actions/file-downloader/file-downloader.service';
import { CompareSelection } from '../../file-actions/compare/compare-selection.service';
import { FileCompareService } from '../../file-actions/compare/file-compare.service';
import { ComparePair } from '../../file-actions/compare/compare-side';


describe('ItemMenuActionService.getItemActionMenuItems', () => {
    let service: ItemMenuActionService;
    let actionsService: MockedObject<ActionsService>;
    let clipboard: ExplorerClipboardService;
    let connector: MockedObject<Connector>;
    let sendToDrive: MockedObject<SendToDriveService>;
    let saver: MockedObject<FileDownloaderService>;
    /** Folders save where the browser can pick a folder; a test that wants that says so. */
    let picker: {
        download: Mock;
        savesFolders: boolean;
    };

    beforeEach(() => {
        saver = spyObj<FileDownloaderService>('FileDownloaderService', ['savesAs', 'saveAs']);
        saver.savesAs.mockReturnValue(false);
        picker = spyObj<MultiFileDownloadService>('MultiFileDownloadService', ['download'], { savesFolders: false });
        actionsService = spyObj<ActionsService>('ActionsService', ['handleItemMenuClick'], {
            downloadFiles: picker, downloadFile: saver as any });
        clipboard = new ExplorerClipboardService();
        connector = fakeConnector();
        sendToDrive = spyObj<SendToDriveService>('SendToDriveService', ['send']);
        sendToDrive.destinations = [];
        TestBed.configureTestingModule({ providers: [
                ItemMenuActionService,
                { provide: KEY_PLATFORM, useValue: 'other' },
                { provide: ActionsService, useValue: actionsService },
                { provide: ExplorerClipboardService, useValue: clipboard },
                { provide: ConnectorRegistry, useValue: fakeRegistry(connector) },
                { provide: SendToDriveService, useValue: sendToDrive },
                { provide: ImportFromDriveService,
                    useValue: spyObj<ImportFromDriveService>('ImportFromDriveService', ['import']) },
                // Drive, Automate and Compare off: excludeActions can't remove them (no `action`).
                // Each has its own describe.
                { provide: FeaturesService,
                    useValue: { isEnabled: (flag: string) => flag !== 'GOOGLE_DRIVE' && flag !== 'AUTOMATIONS' } },
                // The viewer's entries have their own describe.
                { provide: LogViewerService, useValue: {} },
                { provide: AutomationDialogService, useValue: { openNew: () => EMPTY } },
            ] });
        service = TestBed.inject(ItemMenuActionService);
    });

    const SD = { connectionId: 'c', rootId: 'b' };

    const fileEvent = (excludeActions?: any): ItemMenuEvent => ({
        storageDescriptor: SD,
        browserEvent: new MouseEvent('click'),
        item: { id: 'a/x.txt', parentId: parentOf('a/x.txt'), displayPath: 'a/x.txt', name: 'x.txt', isFolder: false, extension: 'txt' },
        excludeActions,
    });

    const folderEvent = (excludeActions?: any): ItemMenuEvent => ({
        storageDescriptor: SD,
        browserEvent: new MouseEvent('click'),
        item: { id: 'photos/', parentId: parentOf('photos/'), displayPath: 'photos/', name: 'photos', isFolder: true, extension: '' },
        excludeActions,
    });

    const fileEventWithExtension = (extension: string): ItemMenuEvent => ({
        storageDescriptor: SD,
        browserEvent: new MouseEvent('click'),
        item: { id: `a/x.${extension}`, parentId: parentOf(`a/x.${extension}`),
            displayPath: `a/x.${extension}`,
            name: `x.${extension}`, isFolder: false, extension },
        excludeActions: undefined,
    });

    const labelsOf = (event: ItemMenuEvent) => service.getItemActionMenuItems(event).filter(i => !i.separator).map(i => i.label);

    // The two-pane folder tree's root node. Copying it would transfer the whole
    // scope, which no other single action does and nothing asks to confirm.
    const rootEvent = (): ItemMenuEvent => ({
        storageDescriptor: SD,
        browserEvent: new MouseEvent('click'),
        item: { id: '', parentId: parentOf(''), displayPath: '', name: 'bucket', isFolder: true, extension: '' },
    });

    it('does not offer Download on the scope root, which would save the whole bucket', () => {
        picker.savesFolders = true;
        expect(service.getItemActionMenuItems(rootEvent()).map(i => i.label)).not.toContain('Download');
    });

    it('does not offer Copy or Cut on the scope root', () => {
        clipboard.set(SD, [], 'copy');

        const labels = labelsOf(rootEvent());

        expect(labels).not.toContain('Copy');
        expect(labels).not.toContain('Cut');
        expect(labels).toContain('Paste');
    });

    // A scoped connection's root has a NON-EMPTY id ('team/docs/'), so an emptiness
    // check silently stops guarding it. Cut-then-paste there is a recursive
    // copy-then-delete of the user's whole scope.
    const SCOPED = { connectionId: 'c', rootId: 'b', rootPrefix: 'team/docs/' };

    const scopedRootEvent = (): ItemMenuEvent => ({
        storageDescriptor: SCOPED,
        browserEvent: new MouseEvent('click'),
        item: { id: 'team/docs/', parentId: 'team/', displayPath: '',
            name: 'docs', isFolder: true, extension: '' },
    });

    it('does not offer Copy or Cut on a SCOPED connection root', () => {
        clipboard.set(SCOPED, [], 'copy');

        const labels = labelsOf(scopedRootEvent());

        expect(labels).not.toContain('Copy');
        expect(labels).not.toContain('Cut');
        expect(labels).toContain('Paste');
    });

    describe('the separator', () => {

        // View logs has no `action`, so excludeActions cannot strip it the way these tests strip
        // the rest of the open section; a connection that reads nothing does not offer it.
        beforeEach(() => {
            connector.capabilities.mockReturnValue({ ...FAKE_CAPABILITIES, view: false, download: false });
        });

        // PrimeNG draws a separator at index 0 if you let it. Everything above
        // the organise section can be excluded, and then nothing may precede it.
        it('is never drawn first', () => {
            const items = service.getItemActionMenuItems(folderEvent(['searchFolder', 'upload', 'createFolder', 'share']));

            expect(items[0].label).toBe('Copy');
        });

        it('is drawn only where the section changes', () => {
            const shape = service.getItemActionMenuItems(folderEvent(['searchFolder', 'upload', 'share']))
                .map(i => i.separator ? '—' : i.label);

            expect(shape).toEqual(['Create folder', 'Copy', 'Cut', 'Rename', '—', 'Delete']);
        });
    });

    it('sets Delete apart in its own colour', () => {
        const items = service.getItemActionMenuItems(fileEvent());

        expect(items.find(i => i.label === 'Delete').styleClass).toBe('sv-menu-item-danger');
        expect(items.find(i => i.label === 'Rename').styleClass).toBeUndefined();
    });

    // The e2e only checks these labels are visible; nothing clicked View, Edit or
    // Properties, so swapping two action strings used to pass everything.
    const FILE_DISPATCH: Array<[
        string,
        ItemMenuEventAction
    ]> = [
        ['View', 'view'], ['Edit', 'edit'], ['Download', 'download'],
        ['Share…', 'share'], ['Properties', 'properties'],
        ['Copy', 'copy'], ['Cut', 'cut'], ['Rename', 'rename'], ['Delete', 'delete'],
    ];
    const FOLDER_DISPATCH: Array<[
        string,
        ItemMenuEventAction
    ]> = [
        ['Search', 'searchFolder'], ['Upload', 'upload'], ['Create folder', 'createFolder'],
        ['Copy', 'copy'], ['Cut', 'cut'], ['Rename', 'rename'], ['Delete', 'delete'],
    ];

    FILE_DISPATCH.forEach(([label, action]) => {
        it(`dispatches ${action} from the file menu's ${label}`, () => {
            const event = fileEvent();

            service.getItemActionMenuItems(event).find(i => i.label === label).command({} as any);

            expect(actionsService.handleItemMenuClick).toHaveBeenCalledWith({
                action, storageDescriptor: event.storageDescriptor, item: event.item,
            });
        });
    });

    FOLDER_DISPATCH.forEach(([label, action]) => {
        it(`dispatches ${action} from the folder menu's ${label}`, () => {
            const event = folderEvent();

            service.getItemActionMenuItems(event).find(i => i.label === label).command({} as any);

            expect(actionsService.handleItemMenuClick).toHaveBeenCalledWith({
                action, storageDescriptor: event.storageDescriptor, item: event.item,
            });
        });
    });

    // View from the menu must open the viewer exactly as a double-click does, Next included.
    it("hands View the listing the row sits in, read only when it is picked", () => {
        const listing = [{ ...fileEvent().item, id: 'other' }];
        const siblings = vi.fn().mockReturnValue(listing);
        const event = { ...fileEvent(), siblings };

        const items = service.getItemActionMenuItems(event);
        expect(siblings).not.toHaveBeenCalled();
        items.find(i => i.label === 'View').command({} as any);

        expect(actionsService.handleItemMenuClick).toHaveBeenCalledWith(expect.objectContaining({
            action: 'view', siblings: listing
        }));
    });

    it('reads no listing for an action that opens no viewer', () => {
        const siblings = vi.fn().mockReturnValue([]);
        const event = { ...fileEvent(), siblings };

        service.getItemActionMenuItems(event).find(i => i.label === 'Download').command({} as any);

        expect(siblings).not.toHaveBeenCalled();
    });

    // Paste is absent while the clipboard is empty, so find(...) in the FOLDER_DISPATCH
    // loop would return undefined. It needs its own case, with the clipboard loaded.
    it("dispatches paste from the folder menu's Paste", () => {
        clipboard.set(SD, [], 'copy');
        const event = folderEvent();

        service.getItemActionMenuItems(event).find(i => i.label === 'Paste').command({} as any);

        expect(actionsService.handleItemMenuClick).toHaveBeenCalledWith({
            action: 'paste', storageDescriptor: event.storageDescriptor, item: event.item,
        });
    });

    it('shows the key beside entries whose key does the same', () => {
        const items = service.getItemActionMenuItems(fileEvent());
        const badge = (label: string) => items.find(i => i.label === label)?.badge;

        expect(badge('View')).toBe('Enter');
        expect(badge('Properties')).toBe('Alt+Enter');
        expect(badge('Rename')).toBe('F2');
        expect(badge('Copy')).toBe('Ctrl+C');
        expect(badge('Download')).toBeUndefined();
    });

    it('shows no keys where the explorer keys do not reach', () => {
        const items = service.getItemActionMenuItems(fileEvent(), false);

        expect(items.find(i => i.label === 'Rename')?.badge).toBeUndefined();
    });

    it('shows no key for folder entries that act on the clicked folder', () => {
        clipboard.set(SD, [], 'copy');
        const items = service.getItemActionMenuItems(folderEvent());

        expect(items.find(i => i.label === 'Paste')?.badge).toBeUndefined();
        expect(items.find(i => i.label === 'Create folder')?.badge).toBeUndefined();
        expect(items.find(i => i.label === 'Search')?.badge).toBeUndefined();
    });

    // No Share… here: the folder is not on a connection this user owns on the account.
    const folderMenuLabels = ['Search', 'View logs', 'Upload', 'Create folder', 'Copy', 'Cut', 'Rename', 'Delete'];

    it('renders the file menu in sections: open, share, organise, delete', () => {
        const shape = service.getItemActionMenuItems(fileEvent())
            .map(i => i.separator ? '—' : i.label);

        expect(shape).toEqual(['View', 'Edit', 'Download', 'Select for compare', 'Properties', '—', 'Share…',
            '—', 'Copy', 'Cut', 'Rename', '—', 'Delete']);
    });

    it('offers Save as beside Download for a file, only where the dialog can serve it', () => {
        expect(labelsOf(fileEvent())).not.toContain('Save as…');

        saver.savesAs.mockReturnValue(true);
        expect(labelsOf(folderEvent())).not.toContain('Save as…');
        const items = service.getItemActionMenuItems(fileEvent());
        const at = items.findIndex(i => i.label === 'Save as…');
        expect(items[at - 1].label).toBe('Download');
        items[at].command({} as any);

        expect(saver.saveAs).toHaveBeenCalledExactlyOnceWith({ storageDescriptor: SD, key: 'a/x.txt', name: 'x.txt' });
    });

    // Only into a chosen folder: separate downloads would lose the folder's shape.
    it('offers Download on a folder where it can be saved into a chosen folder, and runs it there', () => {
        expect(labelsOf(folderEvent())).not.toContain('Download');

        picker.savesFolders = true;
        const items = service.getItemActionMenuItems(folderEvent());
        expect(items.map(i => i.label)[0]).toBe('Download');
        items[0].command({} as any);

        expect(actionsService.downloadFiles.download).toHaveBeenCalledTimes(1);

        expect(actionsService.downloadFiles.download).toHaveBeenCalledWith(SD, [folderEvent().item]);
        expect(actionsService.handleItemMenuClick).not.toHaveBeenCalled();
    });

    it('offers the folder actions in order', () => {
        expect(labelsOf(folderEvent())).toEqual(folderMenuLabels);
    });

    it('offers Paste on a folder only when the clipboard holds something', () => {
        expect(labelsOf(folderEvent())).not.toContain('Paste');

        clipboard.set(SD, [], 'copy');

        expect(labelsOf(folderEvent())).toContain('Paste');
    });

    it('never offers Paste on a file row', () => {
        clipboard.set(SD, [], 'copy');

        expect(labelsOf(fileEvent())).not.toContain('Paste');
    });

    // The pair bucket-search-dialog sends. Its own rows are always files, where
    // both are already absent; this pins the mechanism where it would bite.
    it('excludeActions removes folder capabilities', () => {
        expect(labelsOf(folderEvent(['createFolder', 'upload']))).toEqual(['Search', 'View logs', 'Copy', 'Cut', 'Rename', 'Delete']);
    });

    describe('Edit', () => {

        it('is offered for a file the text editor can edit', () => {
            expect(labelsOf(fileEventWithExtension('txt'))).toContain('Edit');
        });

        // viewFile routes by extension BEFORE it reads event.edit, so on a .png
        // Edit opened the identical dialog View opens.
        it('is hidden for an image, which ignores the edit flag', () => {
            const labels = labelsOf(fileEventWithExtension('png'));
            expect(labels).not.toContain('Edit');
            expect(labels).toContain('View');
        });

        // ExplorerItem.extension preserves case in both view adapters.
        it('is hidden for an uppercase image extension', () => {
            expect(labelsOf(fileEventWithExtension('PNG'))).not.toContain('Edit');
        });

        // Sniffed before the editor opens, so a binary one still never reaches it editable.
        it('is offered for an extension the type table does not know', () => {
            expect(labelsOf(fileEventWithExtension('xyz'))).toContain('Edit');
        });

        it('is hidden for a kind with no preview, which would be saved back mangled', () => {
            ['zip', 'xlsx', 'docx', 'ttf', 'exe'].forEach(extension => expect(labelsOf(fileEventWithExtension(extension)), extension).not.toContain('Edit'));
        });

        // A folder's extension is '' and opensInTextEditor('') is true, so Edit
        // stays hidden only because the itemType filter also runs. Pin that: the
        // two conditions must both apply, in either order.
        it('is hidden for a folder even though its empty extension reads as text', () => {
            expect(labelsOf(folderEvent())).not.toContain('Edit');
        });
    });

    const eventAt = (permission: any, isFolder: boolean, canManageAccess = false): any => ({
        storageDescriptor: { connectionId: 'c', rootId: 'b', permission, canManageAccess },
        browserEvent: new MouseEvent('click'),
        item: isFolder
            ? { id: 'photos/', parentId: parentOf('photos/'), displayPath: 'photos/',
                name: 'photos', isFolder: true, extension: '' }
            : { id: 'a/x.txt', parentId: parentOf('a/x.txt'), displayPath: 'a/x.txt',
                name: 'x.txt', isFolder: false, extension: 'txt' },
    });

    const labels = (permission: any, isFolder: boolean, manage = false) => service.getItemActionMenuItems(eventAt(permission, isFolder, manage))
        .filter(i => !i.separator).map(i => i.label);

    const DENIED = 'sv-menu-item-denied';
    const classesOf = (item: any): string[] => (item.styleClass ?? '').split(' ').filter(Boolean);

    const entry = (event: ItemMenuEvent, label: string): any => service.getItemActionMenuItems(event).find(i => i.label === label);

    // Both directions require the entry to be present, so a removed one fails either way
    // rather than reading as permitted. The class greys it, `disabled` binds aria-disabled,
    // and the absent command is what actually stops a click acting: TieredMenu invokes a
    // command whether or not the entry is disabled.
    const isDenied = (event: ItemMenuEvent, label: string): boolean => {
        const found = entry(event, label);
        return !!found && classesOf(found).includes(DENIED) && found.disabled === true
            && found.command === undefined;
    };

    const isLive = (event: ItemMenuEvent, label: string): boolean => {
        const found = entry(event, label);
        return !!found && !classesOf(found).includes(DENIED) && !found.disabled && !!found.command;
    };

    it('greys every write action on a folder at READ and leaves the read actions live', () => {
        const event = eventAt('READ', true);

        expect(isDenied(event, 'Upload')).toBe(true);
        expect(isDenied(event, 'Create folder')).toBe(true);
        expect(isDenied(event, 'Delete')).toBe(true);
        expect(isDenied(event, 'Cut')).toBe(true);
        expect(isLive(event, 'Search')).toBe(true);
        expect(isLive(event, 'Copy')).toBe(true);
    });

    // GitHub's rows are READ, but no grant makes GitHub writable: the greyed writes say so, as the
    // keys do, while the level still explains Delete.
    it('gives a never-writing connector\'s reason on its greyed writes', () => {
        connector.capabilities.mockReturnValue({ ...FAKE_CAPABILITIES, write: false });
        const event = eventAt('READ', true);
        event.storageDescriptor.connector = 'github';
        const reason = 'This GitHub connection is read-only. Make changes in GitHub itself.';

        expect(entry(event, 'Create folder').tooltipOptions.tooltipLabel).toBe(reason);
        expect(entry(event, 'Upload').tooltipOptions.tooltipLabel).toBe(reason);
        expect(entry(event, 'Delete').tooltipOptions.tooltipLabel).not.toBe(reason);
    });

    it('leaves upload and create folder live at WRITE but greys delete', () => {
        const event = eventAt('WRITE', true);

        expect(isLive(event, 'Upload')).toBe(true);
        expect(isLive(event, 'Create folder')).toBe(true);
        expect(isDenied(event, 'Delete')).toBe(true);
        expect(isDenied(event, 'Cut')).toBe(true);
    });

    it('offers everything at FULL', () => {
        expect(labels('FULL', true)).toContain('Upload');
        expect(labels('FULL', true)).toContain('Delete');
        expect(labels('FULL', true)).toContain('Cut');
    });

    it('offers everything when the level is unset, so local connections are unaffected', () => {
        expect(labels(undefined, true)).toContain('Upload');
        expect(labels(undefined, true)).toContain('Delete');
    });

    it('greys Edit on a text object at READ', () => {
        expect(isDenied(eventAt('READ', false), 'Edit')).toBe(true);
    });

    it('offers Share… on a folder only to the owner of an account connection', () => {
        expect(labels('FULL', true, true)).toContain('Share…');
        expect(labels('FULL', true, false)).not.toContain('Share…');
    });

    it('offers Share… on a file, owned or not', () => {
        expect(labels('FULL', false, true)).toContain('Share…');
        expect(labels('READ', false, false)).toContain('Share…');
    });


    // A folder inside an archive is not a prefix in the bucket, so it cannot be granted.
    it('does not offer Share… on an item that withdraws sharing', () => {
        connector.itemCapabilities.mockReturnValue({ share: false });

        expect(labels('FULL', false, true)).not.toContain('Share…');
    });

    describe('per-object gating', () => {

        const on = (connectionMax: any, itemLevel: any, isFolder: boolean): ItemMenuEvent => {
            const event = eventAt(connectionMax, isFolder);
            event.item.permission = itemLevel;
            return event;
        };

        // The bug this exists for: FULL across the connection, READ on this object.
        it('greys Delete on a READ file inside a FULL connection', () => {
            expect(isDenied(on('FULL', 'READ', false), 'Delete')).toBe(true);
        });

        it('leaves Delete live on a FULL file', () => {
            const found = entry(on('FULL', 'FULL', false), 'Delete');

            expect(classesOf(found)).not.toContain(DENIED);
            expect(found.tooltipOptions).toBeUndefined();
        });

        // tooltipOptions, not tooltip: p-menu binds only the former, so a plain
        // `tooltip` field would render nothing and the entry could not explain itself.
        it('carries the reason in the tooltip options p-menu binds', () => {
            expect(entry(on('FULL', 'READ', false), 'Delete').tooltipOptions)
                .toEqual({ tooltipLabel: 'You have read only access here' });
        });

        it('calls NONE browse-only rather than naming it as a level', () => {
            expect(entry(on('FULL', 'NONE', true), 'Upload').tooltipOptions)
                .toEqual({ tooltipLabel: 'You can browse here but not change anything' });
        });

        // The tooltip is mouse-only. PrimeNG names each entry from item.label alone — an
        // aria-label on the <li> beats any text placed inside it — so the menu's own name is
        // the one channel left for a reader that cannot hover.
        it('names the menu with the reason its greyed entries carry', () => {
            const items = service.getItemActionMenuItems(on('FULL', 'READ', false));

            expect(service.menuAriaLabel(items)).toBe('Item actions. You have read only access here');
        });

        it('names the menu plainly when nothing is greyed', () => {
            const items = service.getItemActionMenuItems(on('FULL', 'FULL', false));

            expect(service.menuAriaLabel(items)).toBe('Item actions');
        });

        // PrimeNG's Menu.itemClick returns on a disabled item BEFORE it calls hide(), so a
        // greyed entry neither acts nor dismisses the menu the reader is still reading.
        it('marks a greyed entry disabled and a live one not', () => {
            expect(entry(on('FULL', 'READ', false), 'Delete').disabled).toBe(true);
            expect(entry(on('FULL', 'FULL', false), 'Delete').disabled).toBeFalsy();
        });

        // All three target containingPrefix(item), which for a folder is its OWN id,
        // so the folder's level is the level they would write at.
        it('greys Upload, Create folder and Paste on a READ folder', () => {
            clipboard.set(SD, [], 'copy');
            const event = on('FULL', 'READ', true);

            expect(isDenied(event, 'Upload')).toBe(true);
            expect(isDenied(event, 'Create folder')).toBe(true);
            expect(isDenied(event, 'Paste')).toBe(true);
        });

        // An archive's folders are READ like any read-only folder, but no grant would change
        // that, so their write entries are left out rather than greyed with a level to blame.
        it('leaves out Upload, Create folder and Paste on a folder that takes no writes', () => {
            clipboard.set(SD, [], 'copy');
            connector.itemCapabilities.mockReturnValue({ write: false, rename: false, move: false, delete: false });
            const event = on('FULL', 'READ', true);
            const labels = service.getItemActionMenuItems(event).map(item => item.label);

            for (const label of ['Upload', 'Create folder', 'Paste', 'Rename', 'Cut', 'Delete']) {
                expect(labels, label).not.toContain(label);
            }
            expect(labels).toContain('Copy');
        });

        it('leaves the read-only actions live on a READ file', () => {
            const event = on('FULL', 'READ', false);

            expect(isLive(event, 'View')).toBe(true);
            expect(isLive(event, 'Download')).toBe(true);
            expect(isLive(event, 'Copy')).toBe(true);
        });

        it('falls back to the connection maximum when the item carries no level', () => {
            expect(isDenied(eventAt('READ', true), 'Delete')).toBe(true);
            expect(isLive(eventAt('FULL', true), 'Delete')).toBe(true);
        });

        // A capability the connector does not have is not a permission denial, and
        // there is nothing to explain — it stays absent.
        it('hides an action the connector cannot perform rather than greying it', () => {
            withCaps({ delete: false });

            expect(labelsOf(on('FULL', 'READ', false))).not.toContain('Delete');
        });
    });

    function withCaps(overrides: Partial<ConnectorCapabilities>): void {
        connector.capabilities.mockReturnValue({ ...FAKE_CAPABILITIES, ...overrides });
    }

    it('hides Download when the connector cannot download', () => {
        withCaps({ download: false });

        expect(labelsOf(fileEvent())).not.toContain('Download');
    });

    it('hides Share… unless the connector signs links', () => {
        withCaps({ share: 'permissions' });

        expect(labelsOf(fileEvent())).not.toContain('Share…');
    });

    // Zoom: delete moves to its trash, and what is in the trash comes back with Restore.
    it('names Delete for the trash the connector moves to', () => {
        withCaps({ trash: true });

        const shown = labelsOf({ ...fileEvent(), storageDescriptor: { ...SD, connector: 'zoom' } });
        expect(shown).toContain('Move to Zoom trash');
        expect(shown).not.toContain('Delete');
    });

    it('names the connector\'s own bin, and offers a permanent delete beside it only where there is one', () => {
        withCaps({ trash: true });
        expect(labelsOf(fileEvent())).not.toContain('Delete permanently');

        Object.assign(connector, { trashName: 'the Recycle Bin', deleteForGood: vi.fn() });
        const remove = vi.fn();
        Object.assign(actionsService, { delete: { delete: remove } });

        expect(labelsOf(fileEvent())).toEqual(expect.arrayContaining(['Move to Recycle Bin', 'Delete permanently']));
        const root = { id: '', parentId: '', displayPath: '', name: 'Home', isFolder: true, extension: '' };
        expect(labelsOf({ ...fileEvent(), item: root }), 'a whole place').not.toContain('Delete permanently');
        service.getItemActionMenuItems(fileEvent()).find(i => i.label === 'Delete permanently').command({});
        expect(remove).toHaveBeenCalledWith({ storageDescriptor: SD, items: [fileEvent().item], forGood: true });
    });

    describe('entryForKey', () => {
        const key = (init: KeyboardEventInit) => new KeyboardEvent('keydown', init);
        const labelFor = (init: KeyboardEventInit, showKeys = true) =>
            service.entryForKey(service.getItemActionMenuItems(fileEvent(), showKeys), key(init))?.label;

        it('finds the entry whose key was pressed', () => {
            expect(labelFor({ key: 'F2' })).toBe('Rename');
            expect(labelFor({ key: 'Delete' })).toBe('Delete');
            expect(labelFor({ key: 'c', ctrlKey: true })).toBe('Copy');
        });

        it('finds nothing for another key, or where the menu shows no keys', () => {
            expect(labelFor({ key: 'c' })).toBeUndefined();
            expect(labelFor({ key: 'Delete', shiftKey: true })).toBeUndefined();
            expect(labelFor({ key: 'F2' }, false)).toBeUndefined();
        });
    });

    it('offers Restore where the item can be restored, and runs it', () => {
        const restore = vi.fn();
        Object.assign(actionsService, { delete: { restore } });
        expect(labelsOf(fileEvent())).not.toContain('Restore');

        withCaps({ restore: true });
        service.getItemActionMenuItems(fileEvent()).find(i => i.label === 'Restore').command({});

        expect(restore).toHaveBeenCalledTimes(1);

        expect(restore).toHaveBeenCalledWith(SD, fileEvent().item);
    });

    it('shows Restore in the ordinary colour, not the delete colour', () => {
        withCaps({ restore: true });
        expect(service.getItemActionMenuItems(fileEvent()).find(i => i.label === 'Restore').styleClass).toBeUndefined();
    });

    it('offers no Select for compare on a deleted file', () => {
        const deleted = { ...fileEvent(), item: { ...fileEvent().item, deleted: true as const } };
        expect(labelsOf(deleted)).not.toContain('Select for compare');
        expect(labelsOf(fileEvent())).toContain('Select for compare');
    });

    it('leaves Restore out on an item that withdraws it', () => {
        withCaps({ restore: true });
        connector.itemCapabilities.mockReturnValue({ restore: false });

        expect(labelsOf(fileEvent())).not.toContain('Restore');
    });

    it('hides Search when the connector cannot search', () => {
        withCaps({ search: 'none' });

        expect(labelsOf(folderEvent())).not.toContain('Search');
    });

    it('hides View and Properties when the connector withholds them', () => {
        withCaps({ view: false, properties: false });

        const shown = labelsOf(fileEvent());
        expect(shown).not.toContain('View');
        expect(shown).not.toContain('Properties');
    });

    // An item may withdraw what the connector offers; the menu must honour that too.
    it('honours a per-item withdrawal', () => {
        connector.itemCapabilities.mockReturnValue({ download: false });

        expect(labelsOf(fileEvent())).not.toContain('Download');
    });

    // A file inside an archive has no key of its own to presign.
    it('drops sharing an item withdraws', () => {
        connector.itemCapabilities.mockReturnValue({ share: false });

        expect(labelsOf(fileEvent())).not.toContain('Share…');
    });

    it('still offers everything for a connector that withholds nothing', () => {
        const shown = labelsOf(fileEvent());

        expect(shown).toContain('Download');
        expect(shown).toContain('Share…');
        expect(shown).toContain('View');
    });

    it('hides Paste for a held cut when the connector cannot move', () => {
        clipboard.set(SD, [fileEvent().item], 'move');
        withCaps({ move: false, copy: true });

        expect(labelsOf(folderEvent())).not.toContain('Paste');
    });

    it('still offers Paste for a held copy when the connector can copy', () => {
        clipboard.set(SD, [fileEvent().item], 'copy');
        withCaps({ move: false, copy: true });

        expect(labelsOf(folderEvent())).toContain('Paste');
    });

    describe('Rename', () => {
        const at = (item: any, parent: any, connectionMax?: any): ItemMenuEvent => {
            const event = eventAt(connectionMax, false);
            event.item.permission = item;
            event.parentPermission = parent;
            return event;
        };

        it('is not offered on the scope root', () => {
            expect(labelsOf(rootEvent())).not.toContain('Rename');
            expect(labelsOf(scopedRootEvent())).not.toContain('Rename');
        });

        it('is not offered where the connector cannot rename', () => {
            connector.capabilities.mockReturnValue({ ...FAKE_CAPABILITIES, rename: false });

            expect(labelsOf(fileEvent())).not.toContain('Rename');
        });

        it('is live with full access at the item and write access at its folder', () => {
            expect(isLive(at('FULL', 'WRITE'), 'Rename')).toBe(true);
            expect(isLive(at(undefined, undefined), 'Rename')).toBe(true);
        });

        it('is greyed without full access at the item, saying so the way the menu does', () => {
            expect(isDenied(at('WRITE', 'FULL'), 'Rename')).toBe(true);
            expect(entry(at('READ', 'FULL'), 'Rename').tooltipOptions)
                .toEqual({ tooltipLabel: 'You have read only access here' });
        });

        it('is greyed without write access at the folder the item sits in', () => {
            expect(isDenied(at('FULL', 'READ'), 'Rename')).toBe(true);
            expect(entry(at('FULL', 'READ'), 'Rename').tooltipOptions)
                .toEqual({ tooltipLabel: 'You have read only access to the folder it is in' });
        });

        it('is greyed on a FULL grant folder under a READ root, even on a FULL connection', () => {
            expect(isDenied(at('FULL', 'READ', 'FULL'), 'Rename')).toBe(true);
            expect(entry(at('FULL', 'READ', 'FULL'), 'Rename').tooltipOptions)
                .toEqual({ tooltipLabel: 'You have read only access to the folder it is in' });
        });

        it('reads an unknown parent as the connection maximum', () => {
            expect(isDenied(at('FULL', undefined, 'READ'), 'Rename')).toBe(true);
        });
    });

    describe('on a row inside a selection of several', () => {

        const file = (name: string): ExplorerItem => ({ id: `a/${name}`, parentId: 'a/',
            displayPath: `a/${name}`, name, isFolder: false, extension: 'txt' });
        const folder: ExplorerItem = { id: 'a/sub/', parentId: 'a/', displayPath: 'a/sub/',
            name: 'sub', isFolder: true, extension: '' };

        let run: MockedObject<Required<SelectionMenu['run']>>;

        beforeEach(() => {
            run = spyObj<Required<SelectionMenu['run']>>('run', ['share', 'copy', 'cut', 'delete']);
        });

        const onSelection = (items: ExplorerItem[], clicked = items[0], deleteDenied = ''): ItemMenuEvent => ({
            storageDescriptor: SD,
            browserEvent: new MouseEvent('click'),
            item: clicked,
            selection: { items, run, deleteDenied },
        });

        it('acts on the whole selection and says how much', () => {
            const shape = service.getItemActionMenuItems(onSelection([file('x.txt'), file('y.txt'), folder]))
                .map(i => i.separator ? '—' : i.label);

            // Drive is off in this suite, so Send is not offered.
            expect(shape).toEqual(['Download 2 files', '—', 'Share 3 items…',
                '—', 'Copy 3 items', 'Cut 3 items', '—', 'Delete 3 items']);
        });

        it('runs the view\'s own selection action on the rows its label counted', () => {
            const selected = [file('x.txt'), file('y.txt')];
            const items = service.getItemActionMenuItems(onSelection(selected));

            items.find(i => i.label === 'Delete 2 items').command({} as any);

            expect(run.delete).toHaveBeenCalledTimes(1);

            expect(run.delete).toHaveBeenCalledWith(selected);
            expect(actionsService.handleItemMenuClick).not.toHaveBeenCalled();
        });

        it('downloads the selection through the path the toolbar takes', () => {
            const selected = [file('x.txt'), folder];
            const items = service.getItemActionMenuItems(onSelection(selected));

            items.find(i => i.label === 'Download 1 file').command({} as any);

            expect(actionsService.downloadFiles.download).toHaveBeenCalledTimes(1);

            expect(actionsService.downloadFiles.download).toHaveBeenCalledWith(SD, selected);
            expect(actionsService.handleItemMenuClick).not.toHaveBeenCalled();
        });

        it('counts the folders where they can be saved into a chosen folder, and downloads them all', () => {
            picker.savesFolders = true;
            const selected = [file('x.txt'), folder];
            const items = service.getItemActionMenuItems(onSelection(selected));

            items.find(i => i.label === 'Download 2 items').command({} as any);

            expect(actionsService.downloadFiles.download).toHaveBeenCalledTimes(1);

            expect(actionsService.downloadFiles.download).toHaveBeenCalledWith(SD, selected);
        });

        it('offers Download for a selection of folders only where they can be saved', () => {
            const labels = () => service.getItemActionMenuItems(onSelection([folder, { ...folder, id: 'a/two/' }]))
                .map(i => i.label);

            expect(labels()).not.toContain('Download 2 items');
            picker.savesFolders = true;
            expect(labels()).toContain('Download 2 items');
        });

        it('keeps the keys, which act on the same selection', () => {
            const items = service.getItemActionMenuItems(onSelection([file('x.txt'), file('y.txt')]));

            expect(items.find(i => i.label === 'Copy 2 items').badge).toBe('Ctrl+C');
        });

        it('leaves out file-only actions when only folders are selected', () => {
            const other = { ...folder, id: 'a/other/', name: 'other' };
            const labels = labelsOf(onSelection([folder, other]));

            expect(labels).toEqual(['Copy 2 items', 'Cut 2 items', 'Delete 2 items']);
        });

        it('offers Share on folders alone only to whoever can invite and publish there', () => {
            const other = { ...folder, id: 'a/other/', name: 'other' };
            const event = { ...onSelection([folder, other]), storageDescriptor: { ...SD, canManageAccess: true } };

            expect(labelsOf(event)).toContain('Share 2 items…');
        });

        it('leaves out what the view does not offer', () => {
            const event = onSelection([file('x.txt'), file('y.txt')]);
            delete event.selection.run.share;

            expect(labelsOf(event)).not.toContain('Share 2 items…');
        });

        it('greys Cut and Delete with the reason when the selection may not be removed', () => {
            const event = onSelection([file('x.txt'), file('y.txt')], undefined, 'You have read only access here');
            const del = entry(event, 'Delete 2 items');

            expect(isDenied(event, 'Delete 2 items')).toBe(true);
            expect(isDenied(event, 'Cut 2 items')).toBe(true);
            expect(isLive(event, 'Copy 2 items')).toBe(true);
            expect(del.tooltipOptions).toEqual({ tooltipLabel: 'You have read only access here' });
        });

        // An archive's entries withdraw every change; one of them in the selection narrows all.
        it('offers only what every selected row allows', () => {
            const inArchive = file('in-zip.txt');
            connector.itemCapabilities.mockImplementation((item: ExplorerItem) => item === inArchive
                ? { copy: false, move: false, delete: false, share: false } : {});

            const labels = labelsOf(onSelection([file('x.txt'), inArchive]));

            // Comparing only reads, so it stays where every write is withdrawn.
            expect(labels).toEqual(['Download 2 files', 'Compare']);
        });

        it('falls back to the row menu for a row outside the selection', () => {
            const event = onSelection([file('x.txt'), file('y.txt')], file('z.txt'));

            expect(labelsOf(event)).toContain('Rename');
            expect(labelsOf(event)).not.toContain('Delete 2 items');
        });

        it('falls back to the row menu when only that row is selected', () => {
            expect(labelsOf(onSelection([file('x.txt')]))).toContain('Rename');
        });
    });
});

describe('ItemMenuActionService — Send to Drive', () => {
    let service: ItemMenuActionService;
    let sendToDrive: MockedObject<SendToDriveService>;
    let importer: MockedObject<ImportFromDriveService>;
    let saved: Partial<typeof environment>;

    const SD = { connectionId: 'c', rootId: 'b' };
    const fileEvent = (): ItemMenuEvent => ({
        storageDescriptor: SD,
        browserEvent: new MouseEvent('click'),
        item: { id: 'a/x.txt', parentId: parentOf('a/x.txt'), displayPath: 'a/x.txt', name: 'x.txt', isFolder: false, extension: 'txt' },
    });

    function build(enabled: boolean) {
        sendToDrive = spyObj<SendToDriveService>('SendToDriveService', ['send']);
        importer = spyObj<ImportFromDriveService>('ImportFromDriveService', ['import']);
        sendToDrive.destinations = [{ id: 'folder1', name: 'doc' }, { id: 'folder2', name: 'platforms' }];
        TestBed.resetTestingModule();
        TestBed.configureTestingModule({ providers: [
                ItemMenuActionService,
                { provide: ActionsService, useValue: spyObj<ActionsService>('ActionsService', ['handleItemMenuClick'], { downloadFile: { savesAs: () => false } as any, downloadFiles: { savesFolders: false } }) },
                { provide: ExplorerClipboardService, useValue: new ExplorerClipboardService() },
                { provide: ConnectorRegistry, useValue: fakeRegistry(fakeConnector()) },
                { provide: SendToDriveService, useValue: sendToDrive },
                { provide: ImportFromDriveService, useValue: importer },
                { provide: FeaturesService, useValue: { isEnabled: () => enabled } },
                { provide: LogViewerService, useValue: {} },
                { provide: AutomationDialogService, useValue: { openNew: () => EMPTY } },
            ] });
        service = TestBed.inject(ItemMenuActionService);
    }

    const driveEntry = () => service.getItemActionMenuItems(fileEvent()).find(i => i.label === 'Send to Drive');

    beforeEach(() => {
        const { google, target } = environment;
        saved = { google, target };
        Object.assign(environment, {
            target: 'extension', google: { driveClientId: 'test-client' },
        });
    });

    afterEach(() => Object.assign(environment, saved));

    it('lists every remembered folder, then the way to grant another', () => {
        build(true);

        expect(driveEntry().items.map((i: any) => i.label))
            .toEqual(['doc', 'platforms', undefined, 'Choose another folder…']);
    });

    it('sends to the folder whose row was clicked', () => {
        build(true);

        driveEntry().items[1].command({} as any);

        expect(sendToDrive.send).toHaveBeenCalledWith(SD, [expect.objectContaining({ name: 'x.txt' })], { id: 'folder2', name: 'platforms' });
    });

    // The selection form offers the same choice of folder, for every selected file.
    it('sends a selection\'s files to the folder picked from its own submenu', () => {
        build(true);
        const event = fileEvent();
        const other = { ...event.item, id: 'a/y.txt', displayPath: 'a/y.txt', name: 'y.txt' };
        const folder = { ...event.item, id: 'a/sub/', name: 'sub', isFolder: true, extension: '' };
        event.selection = { items: [event.item, other, folder], run: {} };

        const send = service.getItemActionMenuItems(event).find(i => i.label === 'Send 2 files to Drive');
        send.items[1].command({} as any);

        expect(sendToDrive.send).toHaveBeenCalledWith(SD, [event.item, other], { id: 'folder2', name: 'platforms' });
    });

    // No destination argument means "ask Google".
    it('passes no destination for Choose another folder', () => {
        build(true);

        driveEntry().items[3].command({} as any);

        expect(sendToDrive.send).toHaveBeenCalledWith(SD, expect.any(Array), undefined);
    });

    // "another" would promise a first folder that is not there.
    it('offers only the picker, worded for a first time, when nothing has been granted', () => {
        build(true);
        sendToDrive.destinations = [];

        expect(driveEntry().items.map((i: any) => i.label)).toEqual(['Choose a folder…']);
    });

    it('is absent when the flag is off', () => {
        build(false);

        expect(driveEntry()).toBeUndefined();
    });

    // Send is object-only and Import folder-only, so each is asserted on its own event.
    it('offers both directions on a target that is not the extension', () => {
        environment.target = 'web';
        build(true);

        expect(driveEntry()).toBeDefined();
        expect(service.getItemActionMenuItems(folderEvent()).map(item => item.label))
            .toContain('Import from Google Drive');
    });

    const folderEvent = (): ItemMenuEvent => ({
        storageDescriptor: SD,
        browserEvent: new MouseEvent('click'),
        item: { id: 'photos/', parentId: parentOf('photos/'), displayPath: 'photos/',
            name: 'photos', isFolder: true, extension: '' },
    });

    it('offers Import from Google Drive on a folder and calls the importer', () => {
        build(true);

        service.getItemActionMenuItems(folderEvent())
            .find(item => item.label === 'Import from Google Drive')
            .command({} as any);

        // containingPrefix of a folder is its own id: import into it, not beside it.
        expect(importer.import).toHaveBeenCalledWith(SD, 'photos/');
    });

    it('leaves Import, Upload and Create folder out on a connection that never writes (Zoom), not Send', () => {
        build(true);
        const connector = TestBed.inject(ConnectorRegistry).for(SD) as MockedObject<Connector>;
        connector.capabilities.mockReturnValue({ ...FAKE_CAPABILITIES, write: false });

        const labels = service.getItemActionMenuItems(folderEvent()).map(item => item.label);

        for (const label of ['Import from Google Drive', 'Upload', 'Create folder']) {
            expect(labels, label).not.toContain(label);
        }
        expect(driveEntry(), 'Send to Drive').toBeDefined();
    });

    it('does not offer it on a file', () => {
        build(true);

        expect(service.getItemActionMenuItems(fileEvent())
            .some(item => item.label === 'Import from Google Drive')).toBe(false);
    });

    // This capability runs its own command rather than routing through the actions service,
    // so a greyed entry that kept one would start an import into a folder it cannot write.
    it('carries no command when the folder is read-only', () => {
        build(true);
        const readOnly = { ...folderEvent(), item: { ...folderEvent().item, permission: 'READ' as const } };

        const entry = service.getItemActionMenuItems(readOnly)
            .find(item => item.label === 'Import from Google Drive');

        expect(entry.disabled).toBe(true);
        expect(entry.command).toBeUndefined();
    });

});

describe('ItemMenuActionService — log viewer', () => {
    let service: ItemMenuActionService;
    let connector: MockedObject<Connector>;
    let logViewer: {
        open: Mock;
    };

    const SD = { connectionId: 'c', rootId: 'b' };
    const event = (item: Partial<ExplorerItem>): ItemMenuEvent => ({
        storageDescriptor: SD,
        browserEvent: new MouseEvent('click'),
        item: { id: 'x', parentId: '', displayPath: 'x', name: 'x', isFolder: false, extension: '', ...item },
    });
    const file = (name: string) => event({ id: `logs/${name}`, name, displayPath: `logs/${name}` });
    const folder = event({ id: 'logs/', name: 'logs', displayPath: 'logs/', isFolder: true });
    const labelsOf = (e: ItemMenuEvent) => service.getItemActionMenuItems(e).map(i => i.label);

    beforeEach(() => {
        connector = fakeConnector();
        connector.capabilities.mockReturnValue(FAKE_CAPABILITIES);
        connector.itemCapabilities.mockReturnValue({});
        logViewer = { open: vi.fn() };
        TestBed.configureTestingModule({ providers: [
                ItemMenuActionService,
                { provide: KEY_PLATFORM, useValue: 'other' },
                { provide: ActionsService, useValue: spyObj<ActionsService>('ActionsService', ['handleItemMenuClick'], { downloadFile: { savesAs: () => false } as any, downloadFiles: { savesFolders: false } }) },
                { provide: ExplorerClipboardService, useValue: new ExplorerClipboardService() },
                { provide: ConnectorRegistry, useValue: fakeRegistry(connector) },
                { provide: SendToDriveService, useValue: spyObj<SendToDriveService>('SendToDriveService', ['send']) },
                { provide: ImportFromDriveService, useValue: spyObj<ImportFromDriveService>('ImportFromDriveService', ['import']) },
                { provide: FeaturesService, useValue: { isEnabled: () => false } },
                { provide: LogViewerService, useValue: logViewer },
                { provide: AutomationDialogService, useValue: { openNew: () => EMPTY } },
            ] });
        service = TestBed.inject(ItemMenuActionService);
    });

    it('offers View as log on a file named like a log, and opens the viewer over it', () => {
        const logpush = file('20261019T120000Z_20261019T120500Z_abc123.log.gz');

        service.getItemActionMenuItems(logpush).find(i => i.label === 'View as log').command({} as any);

        expect(logViewer.open).toHaveBeenCalledWith(SD, logpush.item);
        expect(labelsOf(file('app.log'))).toContain('View as log');
    });

    it('does not offer View as log on other files', () => {
        expect(labelsOf(file('notes.txt'))).not.toContain('View as log');
        expect(labelsOf(file('site.tar.gz'))).not.toContain('View as log');
    });

    it('offers View logs on a folder', () => {
        service.getItemActionMenuItems(folder).find(i => i.label === 'View logs').command({} as any);

        expect(logViewer.open).toHaveBeenCalledWith(SD, folder.item);
    });

    // This PC: its files are on the computer already, so it has no Download, and it reads them.
    it('offers both where files can be viewed and not downloaded', () => {
        connector.capabilities.mockReturnValue({ ...FAKE_CAPABILITIES, download: false });

        expect(labelsOf(file('app.log'))).toContain('View as log');
        expect(labelsOf(folder)).toContain('View logs');
    });

    it('offers neither where nothing can be read', () => {
        connector.capabilities.mockReturnValue({ ...FAKE_CAPABILITIES, view: false, download: false });

        expect(labelsOf(file('app.log'))).not.toContain('View as log');
        expect(labelsOf(folder)).not.toContain('View logs');
    });

    it('does not offer View logs on a Zoom or Webex folder, which hold recordings', () => {
        for (const connector of ['zoom', 'webex'] as const) {
            const recordings = { ...folder, storageDescriptor: { ...SD, connector } };

            expect(labelsOf(recordings), connector).not.toContain('View logs');
        }
    });
});



describe('ItemMenuActionService: Automate', () => {
    let openNew: Mock;
    let flags: Record<string, boolean>;

    function build(connector = fakeConnector()): ItemMenuActionService {
        openNew = vi.fn().mockReturnValue(EMPTY);
        TestBed.resetTestingModule();
        TestBed.configureTestingModule({ providers: [
                ItemMenuActionService,
                { provide: KEY_PLATFORM, useValue: 'other' },
                { provide: ActionsService, useValue: spyObj<ActionsService>('ActionsService', ['handleItemMenuClick'], { downloadFile: { savesAs: () => false } as any, downloadFiles: { savesFolders: false } }) },
                { provide: ExplorerClipboardService, useValue: new ExplorerClipboardService() },
                { provide: ConnectorRegistry, useValue: fakeRegistry(connector) },
                { provide: SendToDriveService, useValue: { destinations: [] } },
                { provide: ImportFromDriveService, useValue: {} },
                { provide: FeaturesService, useValue: { isEnabled: (flag: string) => flags[flag] ?? false } },
                { provide: LogViewerService, useValue: {} },
                { provide: AutomationDialogService, useValue: { openNew } },
            ] });
        return TestBed.inject(ItemMenuActionService);
    }

    const SCOPE = { connectionId: 'c', rootId: 'media', rootPrefix: 'team/' };
    const file: ExplorerItem = { id: 'team/inbox/x.pdf', parentId: 'team/inbox/', displayPath: 'inbox/x.pdf',
        name: 'x.pdf', isFolder: false, extension: 'pdf' };
    const folder: ExplorerItem = { id: 'team/inbox/', parentId: 'team/', displayPath: 'inbox/', name: 'inbox',
        isFolder: true, extension: '' };
    const event = (item: ExplorerItem, storageDescriptor: any = SCOPE): ItemMenuEvent => ({ storageDescriptor, browserEvent: new MouseEvent('click'), item });
    const items = (service: ItemMenuActionService, e: ItemMenuEvent) => service.getItemActionMenuItems(e);
    const entry = (service: ItemMenuActionService, e: ItemMenuEvent) => items(service, e).find(i => i.label === 'Automate…');

    beforeEach(() => { flags = { AUTOMATIONS: true, PUBLIC_LINKS: true, CONNECTION_SHARING: true }; });

    it('is offered on a folder, in the share group right after Share…', () => {
        const labels = items(build(), event(folder, { ...SCOPE, canManageAccess: true })).map(i => i.label);
        expect(labels).toContain('Share…');
        expect(labels.indexOf('Automate…')).toBe(labels.indexOf('Share…') + 1);
    });

    it('is not offered on a file', () => {
        expect(entry(build(), event(file))).toBeUndefined();
    });

    it('opens the new-automation dialog on the folder, its absolute key as the prefix', () => {
        const service = build();
        entry(service, event(folder))!.command!({} as any);
        expect(openNew).toHaveBeenCalledWith({ connectionId: 'c', bucket: 'media', prefix: 'team/inbox/' });
    });

    it('is not offered on a connector other than S3', () => {
        expect(entry(build(), event(folder, { ...SCOPE, connector: 'zoom' }))).toBeUndefined();
    });

    it('is not offered on a folder inside an archive', () => {
        const connector = fakeConnector();
        connector.itemCapabilities.mockReturnValue({ share: false });
        expect(entry(build(connector), event(folder))).toBeUndefined();
    });

    it('is not offered with the flag off', () => {
        flags = { AUTOMATIONS: false };
        expect(entry(build(), event(folder))).toBeUndefined();
    });
});

describe('ItemMenuActionService compare entries', () => {
    let service: ItemMenuActionService;
    let compare: CompareSelection;
    let opened: ComparePair[];
    const SD = { connectionId: 'c', rootId: 'b' };
    const file = (id: string, lastModified?: string): ExplorerItem =>
        ({ id, parentId: '', displayPath: id, name: id, isFolder: false, extension: 'txt', lastModified });
    const event = (item: ExplorerItem, selection?: ExplorerItem[]): ItemMenuEvent => ({
        storageDescriptor: SD, browserEvent: new MouseEvent('click'), item,
        ...(selection ? { selection: { items: selection, run: {} } } : {}),
    });
    const labels = (e: ItemMenuEvent) => service.getItemActionMenuItems(e).map(i => i.label).filter(Boolean);
    const entry = (e: ItemMenuEvent, label: string) => service.getItemActionMenuItems(e).find(i => i.label === label);

    beforeEach(() => {
        opened = [];
        TestBed.configureTestingModule({ providers: [
                ItemMenuActionService,
                { provide: KEY_PLATFORM, useValue: 'other' },
                { provide: ActionsService, useValue: spyObj<ActionsService>('ActionsService', ['handleItemMenuClick'], {
                    downloadFile: { savesAs: () => false } as any, downloadFiles: { savesFolders: false },
                    compare: { open: (pair: ComparePair | null) => { if (pair) { opened.push(pair); } } } as unknown as FileCompareService,
                }) },
                { provide: ExplorerClipboardService, useValue: new ExplorerClipboardService() },
                { provide: ConnectorRegistry, useValue: fakeRegistry(fakeConnector()) },
                { provide: SendToDriveService, useValue: spyObj<SendToDriveService>('SendToDriveService', ['send']) },
                { provide: ImportFromDriveService, useValue: spyObj<ImportFromDriveService>('ImportFromDriveService', ['import']) },
                { provide: FeaturesService, useValue: { isEnabled: () => false } },
                { provide: LogViewerService, useValue: {} },
                { provide: AutomationDialogService, useValue: { openNew: () => EMPTY } },
            ] });
        service = TestBed.inject(ItemMenuActionService);
        compare = TestBed.inject(CompareSelection);
    });

    it('offers Select for compare on a file, then Compare with it on any other', () => {
        expect(labels(event(file('a.txt')))).toContain('Select for compare');
        entry(event(file('a.txt')), 'Select for compare')!.command!({} as never);

        expect(labels(event(file('a.txt')))).not.toContain('Select for compare');
        expect(labels(event(file('a.txt')))).not.toContain('Compare with \'a.txt\'');
        entry(event(file('b.txt')), 'Compare with \'a.txt\'')!.command!({} as never);
        expect(opened.map(p => [p.left.item.id, p.right.item.id])).toEqual([['a.txt', 'b.txt']]);
        expect(compare.first?.item.id).toBe('a.txt');
    });

    it('offers neither on a folder', () => {
        const folder: ExplorerItem = { id: 'd/', parentId: '', displayPath: 'd/', name: 'd', isFolder: true, extension: '' };
        compare.select(SD, file('a.txt'));
        expect(labels(event(folder)).filter(l => /ompare/.test(l))).toEqual([]);
    });

    it('offers Compare for two selected files, the older on the left', () => {
        const older = file('old.txt', '2026-01-01T00:00:00Z');
        const newer = file('new.txt', '2026-02-01T00:00:00Z');
        entry(event(newer, [newer, older]), 'Compare')!.command!({} as never);
        expect(opened.map(p => [p.left.item.id, p.right.item.id])).toEqual([['old.txt', 'new.txt']]);
        expect(labels(event(newer, [newer, older, file('c.txt')]))).not.toContain('Compare');
    });
});

