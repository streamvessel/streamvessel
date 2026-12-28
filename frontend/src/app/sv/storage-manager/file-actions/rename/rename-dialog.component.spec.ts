import type { MockedObject } from 'vitest';
import { ApplicationRef } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { HttpErrorResponse } from '@angular/common/http';
import { NoopAnimationsModule } from '@angular/platform-browser/animations';
import { DialogService, DynamicDialogConfig, DynamicDialogModule, DynamicDialogRef } from 'primeng/dynamicdialog';
import { provideDialogService } from '../../../../service/app-dialog.service';
import { ButtonModule } from 'primeng/button';
import { InputTextModule } from 'primeng/inputtext';
import { RenameDialogComponent } from './rename-dialog.component';
import { RenameService } from './rename.service';
import { ExplorerItem } from '../../common/explorer-item';
import { ConnectionScope } from '../../common/connection-scope';
import { NameTakenError } from '../../service/dto/name-taken';
import { ActionOverlayService } from '../action-overlay.service';
import { FolderDeletions } from '../delete-object/folder-deletions.service';
import { spyObj } from '../../../../../testing/spy-obj';

describe('RenameDialogComponent', () => {
    let fixture: ComponentFixture<RenameDialogComponent>;
    let component: RenameDialogComponent;
    let renames: MockedObject<RenameService>;
    let ref: MockedObject<DynamicDialogRef>;
    let config: DynamicDialogConfig;

    const s3: ConnectionScope = { connectionId: 'c', rootId: 'b' };
    const webdav: ConnectionScope = { connectionId: 'w', rootId: 'dav', connector: 'webdav' };
    const file = (name: string): ExplorerItem => ({ id: `a/${name}`, parentId: 'a/',
        displayPath: `a/${name}`, name, isFolder: false, extension: '' });
    const folder = (name: string): ExplorerItem => ({ id: `a/${name}/`, parentId: 'a/',
        displayPath: `a/${name}/`, name, isFolder: true, extension: '' });

    function open(item: ExplorerItem, scope: ConnectionScope = s3): void {
        renames = spyObj<RenameService>('RenameService', ['rename', 'renamesInPlace']);
        renames.renamesInPlace.mockReturnValue((scope.connector ?? 's3') !== 's3');
        ref = spyObj<DynamicDialogRef<any>>('DynamicDialogRef', ['close']);
        config = { data: { storageDescriptor: scope, item } };
        TestBed.configureTestingModule({
            declarations: [RenameDialogComponent],
            imports: [ButtonModule, InputTextModule],
            providers: [
                { provide: DynamicDialogConfig, useValue: config },
                { provide: DynamicDialogRef, useValue: ref },
                { provide: RenameService, useValue: renames },
            ],
        });
        fixture = TestBed.createComponent(RenameDialogComponent);
        component = fixture.componentInstance;
        fixture.detectChanges();
    }

    const input = (): HTMLInputElement => fixture.nativeElement.querySelector('#rename-name');
    const submit = (): HTMLButtonElement => fixture.nativeElement.querySelector('[data-testid="rename-submit"] button');
    const error = (): string | null => fixture.nativeElement.querySelector('[data-testid="rename-error"]')?.textContent.trim() ?? null;

    const escape = (): boolean => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));

    function type(value: string): void {
        input().value = value;
        input().dispatchEvent(new Event('input'));
        fixture.detectChanges();
    }

    it('selects the part before the extension, so typing keeps it', () => {
        open(file('report.final.pdf'));

        expect(input().value).toBe('report.final.pdf');
        expect([input().selectionStart, input().selectionEnd]).toEqual([0, 12]);
    });

    it('selects a dotfile whole', () => {
        open(file('.env'));

        expect([input().selectionStart, input().selectionEnd]).toEqual([0, 4]);
    });

    it('selects a folder name whole', () => {
        open(folder('photos.2024'));

        expect([input().selectionStart, input().selectionEnd]).toEqual([0, 11]);
    });

    it('keeps Rename off until the name changes, without complaining', () => {
        open(file('a.txt'));

        expect(submit().disabled).toBe(true);
        expect(error()).toBeNull();
    });

    it('says what is wrong with the name as it is typed', () => {
        open(file('a.txt'));

        type('x/y');
        expect(error()).toBe('A name cannot contain /.');
        expect(submit().disabled).toBe(true);

        type('b.txt');
        expect(error()).toBeNull();
        expect(submit().disabled).toBe(false);
    });

    it('holds a WebDAV name to no byte limit', () => {
        open(file('a.txt'), webdav);

        type('x'.repeat(2000));

        expect(error()).toBeNull();
    });

    it('closes once the rename is under way', async () => {
        open(file('a.txt'));
        renames.rename.mockResolvedValue(undefined);
        type('b.txt');

        await component.submit();

        expect(renames.rename).toHaveBeenCalledWith(s3, file('a.txt'), 'b.txt');
        expect(ref.close).toHaveBeenCalled();
    });

    it('stays open and says so when the name is taken', async () => {
        open(file('a.txt'));
        renames.rename.mockRejectedValue(new NameTakenError('b.txt'));
        type('b.txt');

        await component.submit();
        fixture.detectChanges();

        expect(ref.close).not.toHaveBeenCalled();
        expect(error()).toBe('A file or folder named b.txt already exists here');
    });

    it('shows any other failure as it came, and clears it once the name is edited', async () => {
        open(file('a.txt'));
        renames.rename.mockRejectedValue(Object.assign(new Error('403 Forbidden'), { status: 403 }));
        type('A.txt');

        await component.submit();
        fixture.detectChanges();
        expect(error()).toBe('403 Forbidden');

        type('B.txt');
        expect(error()).toBeNull();
    });

    it('shows the server\'s own message over the HTTP status line', async () => {
        open(file('a.txt'));
        renames.rename.mockRejectedValue(new HttpErrorResponse({
            status: 403, statusText: 'Forbidden', url: '/be/api/s3/copy',
            error: { message: 'You cannot write to a/' },
        }));
        type('b.txt');

        await component.submit();
        fixture.detectChanges();

        expect(error()).toBe('You cannot write to a/');
    });

    it('never shows a refusal without a message as [object Object]', async () => {
        open(file('a.txt'));
        renames.rename.mockRejectedValue({ status: 0 });
        type('b.txt');

        await component.submit();
        fixture.detectChanges();

        expect(error()).toBe('The rename failed.');
    });

    it('ignores Enter while an input method is composing', () => {
        open(file('a.txt'));
        renames.rename.mockResolvedValue(undefined);
        type('b.txt');

        input().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', isComposing: true }));
        expect(renames.rename).not.toHaveBeenCalled();

        input().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
        expect(renames.rename).toHaveBeenCalledWith(s3, file('a.txt'), 'b.txt');
    });

    it('closes on Escape, but not while the rename is in flight', async () => {
        open(file('a.txt'));
        let fail: (reason: unknown) => void;
        renames.rename.mockReturnValue(new Promise<void>((_, reject) => { fail = reject; }));
        type('b.txt');

        const done = component.submit();
        expect(config.closable).toBe(false);
        escape();
        expect(ref.close).not.toHaveBeenCalled();

        fail(new Error('Conflict'));
        await done;
        expect(config.closable).toBe(true);
        escape();
        expect(ref.close).toHaveBeenCalledTimes(1);
    });

    describe('inside a real PrimeNG dialog', () => {
        let opened: DynamicDialogRef | undefined;

        beforeEach(() => {
            TestBed.configureTestingModule({
                declarations: [RenameDialogComponent],
                imports: [DynamicDialogModule, NoopAnimationsModule, ButtonModule, InputTextModule],
                providers: [
                    provideDialogService(),
                    { provide: ActionOverlayService, useValue: new ActionOverlayService() },
                    {
                        provide: RenameService,
                        useFactory: (dialogs: DialogService, overlay: ActionOverlayService) => new RenameService(null, null, null, null, null, null, null, dialogs, overlay, null, null, new FolderDeletions(), null, RenameDialogComponent),
                        deps: [DialogService, ActionOverlayService],
                    },
                ],
            });
        });

        afterEach(() => opened?.close());

        const tick = (): void => TestBed.inject(ApplicationRef).tick();
        const shown = (): HTMLElement | null => document.body.querySelector('.p-dialog');
        const closeButton = (): Element | null => shown()?.querySelector('.p-dialog-close-button') ?? null;

        it('hides the close button and ignores Escape until the rename settles', async () => {
            let fail: (reason: unknown) => void;
            vi.spyOn(TestBed.inject(RenameService), 'rename').mockReturnValue(new Promise<void>((_, reject) => { fail = reject; }));
            const closed = vi.fn();
            const dialogs = TestBed.inject(DialogService);
            const realOpen = dialogs.open.bind(dialogs);
            vi.spyOn(dialogs, 'open').mockImplementation((...args: Parameters<DialogService['open']>) => {
                opened = realOpen(...args);
                opened.onClose.subscribe(closed);
                return opened;
            });
            TestBed.inject(RenameService).openDialog({ storageDescriptor: s3, item: file('a.txt') });
            tick();
            expect(closeButton()).not.toBeNull();

            const field = shown().querySelector<HTMLInputElement>('#rename-name');
            field.value = 'b.txt';
            field.dispatchEvent(new Event('input'));
            field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
            tick();
            expect(closeButton()).toBeNull();
            escape();
            expect(closed).not.toHaveBeenCalled();

            fail(new Error('Conflict'));
            await new Promise(resolve => setTimeout(resolve));
            tick();
            expect(closeButton()).not.toBeNull();
            escape();
            expect(closed).toHaveBeenCalledTimes(1);
        });
    });

    describe('what a rename costs, and a way out', () => {
        const hint = () => fixture.nativeElement.querySelector('[data-testid="rename-copy-hint"]');

        it('says an S3 folder is copied and deleted object by object', () => {
            open(folder('old'));

            expect(hint().textContent).toContain('copies every object in it to the new name');
        });

        it('says nothing of the kind for a file, or where the server renames', () => {
            open(file('a.txt'));
            expect(hint()).toBeNull();
            TestBed.resetTestingModule();
            open(folder('old'), webdav);
            expect(hint()).toBeNull();
        });

        it('closes on Cancel without renaming', () => {
            open(file('a.txt'));

            (fixture.nativeElement.querySelector('[data-testid="rename-cancel"] button') as HTMLButtonElement).click();

            expect(ref.close).toHaveBeenCalled();
            expect(renames.rename).not.toHaveBeenCalled();
        });
    });
});
