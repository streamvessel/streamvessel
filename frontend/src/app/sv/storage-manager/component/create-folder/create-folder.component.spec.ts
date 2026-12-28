import type { MockedObject } from 'vitest';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { HttpErrorResponse } from '@angular/common/http';
import { DynamicDialogConfig, DynamicDialogRef } from 'primeng/dynamicdialog';
import { ButtonModule } from 'primeng/button';
import { InputTextModule } from 'primeng/inputtext';
import { of, Subject, throwError } from 'rxjs';
import { CreateFolderComponent } from './create-folder.component';
import { CreateFolderActionExecutorService } from './create-folder-action-executor.service';
import { ConnectionScope } from '../../common/connection-scope';
import { ExplorerItem } from '../../common/explorer-item';
import { S3Object } from '../../service/dto/s3-object';
import { ActionsService } from '../../file-actions/actions.service';
import { spyObj } from '../../../../../testing/spy-obj';

describe('CreateFolderComponent', () => {
    let fixture: ComponentFixture<CreateFolderComponent>;
    let component: CreateFolderComponent;
    let folders: MockedObject<CreateFolderActionExecutorService>;
    let actions: MockedObject<ActionsService>;
    let ref: MockedObject<DynamicDialogRef>;
    let config: DynamicDialogConfig;

    const s3: ConnectionScope = { connectionId: 'c', rootId: 'b' };
    const reports: ExplorerItem = { id: 'a/reports/', parentId: 'a/', displayPath: 'a/reports/',
        name: 'reports', isFolder: true, extension: '' };
    const notes: ExplorerItem = { id: 'a/notes.txt', parentId: 'a/', displayPath: 'a/notes.txt',
        name: 'notes.txt', isFolder: false, extension: 'txt' };

    function open(siblings = of([reports, notes]), scope: ConnectionScope = s3): void {
        folders = spyObj<CreateFolderActionExecutorService>('CreateFolderActionExecutorService', ['createFolder', 'siblings', 'location']);
        actions = spyObj<ActionsService>('ActionsService', ['openFolder']);
        folders.siblings.mockReturnValue(siblings);
        folders.location.mockReturnValue(of('b/a/'));
        folders.createFolder.mockReturnValue(of({ key: 'a/photos/' } as S3Object));
        ref = spyObj<DynamicDialogRef<any>>('DynamicDialogRef', ['close']);
        config = { data: { storageDescriptor: scope, key: 'a/' } };
        TestBed.configureTestingModule({
            declarations: [CreateFolderComponent],
            imports: [ButtonModule, InputTextModule],
            providers: [
                { provide: DynamicDialogConfig, useValue: config },
                { provide: DynamicDialogRef, useValue: ref },
                { provide: CreateFolderActionExecutorService, useValue: folders },
                { provide: ActionsService, useValue: actions },
            ],
        });
        fixture = TestBed.createComponent(CreateFolderComponent);
        component = fixture.componentInstance;
        fixture.detectChanges();
    }

    const query = (selector: string): HTMLElement | null => fixture.nativeElement.querySelector(selector);
    const input = (): HTMLInputElement => query('#folder-name') as HTMLInputElement;
    const submit = (): HTMLButtonElement => query('[data-testid="create-folder-submit"] button') as HTMLButtonElement;
    const error = (): string | null => query('[data-testid="create-folder-error"]')?.textContent.trim() ?? null;
    const escape = (): boolean => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));

    function type(value: string): void {
        input().value = value;
        input().dispatchEvent(new Event('input'));
        fixture.detectChanges();
    }

    function enter(): void {
        input().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    }

    afterEach(() => fixture?.destroy());

    it('starts empty and focused, with the parent shown beside the field rather than in it', () => {
        open();

        expect(input().value).toBe('');
        expect(document.activeElement).toBe(input());
        expect(query('[data-testid="create-folder-location"]')?.textContent).toContain('b/a/');
        expect(folders.location).toHaveBeenCalledWith(s3, 'a/');
        expect(folders.siblings).toHaveBeenCalledWith(s3, 'a/');
    });

    it('links its label to the field', () => {
        open();

        expect(query('label')?.getAttribute('for')).toBe('folder-name');
    });

    it('keeps Create off while empty, without complaining', () => {
        open();

        expect(submit().disabled).toBe(true);
        expect(error()).toBeNull();
    });

    it('creates in the parent with the typed name, then closes', async () => {
        open();
        type('photos');
        expect(submit().disabled).toBe(false);

        submit().click();
        await fixture.whenStable();

        expect(folders.createFolder).toHaveBeenCalledWith(s3, 'a/', 'photos');
        expect(ref.close).toHaveBeenCalled();
    });

    it('creates on Enter', async () => {
        open();
        type('photos');

        enter();
        await fixture.whenStable();

        expect(folders.createFolder).toHaveBeenCalledWith(s3, 'a/', 'photos');
    });

    it('does nothing on Enter while the name is refused', async () => {
        open();
        type('reports');

        enter();
        await fixture.whenStable();

        expect(folders.createFolder).not.toHaveBeenCalled();
    });

    it('says a folder already exists, offers to open it, and keeps Create off', () => {
        open();
        type('reports');

        expect(error()).toContain('A folder with this name already exists.');
        expect(submit().disabled).toBe(true);
        expect(input().getAttribute('aria-invalid')).toBe('true');
        expect(input().getAttribute('aria-describedby')).toBe('create-folder-error');

        query('[data-testid="create-folder-open"]')!.click();

        expect(ref.close).toHaveBeenCalled();
        expect(actions.openFolder).toHaveBeenCalledWith({ storageDescriptor: s3, folderId: 'a/reports/' });
    });

    it('refuses a file\'s name without offering to open it', () => {
        open();
        type('notes.txt');

        expect(error()).toBe('A file with this name already exists.');
        expect(query('[data-testid="create-folder-open"]')).toBeNull();
        expect(submit().disabled).toBe(true);
    });

    it('refuses a slash inline', () => {
        open();
        type('2026/q1');

        expect(error()).toBe('A name cannot contain /.');
        expect(submit().disabled).toBe(true);
    });

    it('asks for a name once one was typed and cleared', () => {
        open();
        type('x');
        type('');

        expect(error()).toBeNull();
        expect(submit().disabled).toBe(true);
    });

    it('checks clashes once the listing arrives', () => {
        const listing = new Subject<ExplorerItem[]>();
        open(listing);
        type('reports');
        expect(submit().disabled).toBe(false);

        listing.next([reports]);
        fixture.detectChanges();

        expect(submit().disabled).toBe(true);
    });

    it('holds an early Create until the listing answers, then refuses a clash', async () => {
        const listing = new Subject<ExplorerItem[]>();
        open(listing);
        type('reports');

        submit().click();
        expect(component.busy).toBe(true);
        listing.next([reports]);
        await fixture.whenStable();
        fixture.detectChanges();

        expect(folders.createFolder).not.toHaveBeenCalled();
        expect(component.busy).toBe(false);
        expect(error()).toContain('A folder with this name already exists.');
    });

    it('stays open on an Escape that ends an IME composition', () => {
        open();

        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', isComposing: true }));

        expect(ref.close).not.toHaveBeenCalled();
    });

    it('shows a failed create in the dialog and stays open, until the name changes', async () => {
        open();
        folders.createFolder.mockReturnValue(throwError(() => new HttpErrorResponse({
            status: 500, error: { message: 'Bucket is read-only' },
        })));
        type('photos');

        submit().click();
        await fixture.whenStable();
        fixture.detectChanges();

        expect(error()).toBe('The folder could not be created: Bucket is read-only');
        expect(ref.close).not.toHaveBeenCalled();
        expect(component.busy).toBe(false);

        type('photos2');
        expect(error()).toBeNull();
    });

    it('cancels', () => {
        open();

        (query('[data-testid="create-folder-cancel"] button') as HTMLButtonElement).click();

        expect(ref.close).toHaveBeenCalled();
    });

    it('closes on Escape, but not while creating', () => {
        open();
        folders.createFolder.mockReturnValue(new Subject<S3Object>());
        type('photos');
        void component.submit();

        escape();
        expect(ref.close).not.toHaveBeenCalled();
        expect(config.closable).toBe(false);

        component.busy = false;
        escape();
        expect(ref.close).toHaveBeenCalled();
    });
});
