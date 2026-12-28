import type { MockedObject } from 'vitest';
import { TestBed, ComponentFixture, fakeAsync, flush } from '@angular/core/testing';
import { NO_ERRORS_SCHEMA } from '@angular/core';
import { throwError, of, Subject } from 'rxjs';
import { DynamicDialogConfig, DynamicDialogRef } from 'primeng/dynamicdialog';
import { MessageService } from 'primeng/api';
import { ObjectPropertiesComponent } from './object-properties.component';
import { ConnectorRegistry } from '../../connectors/connector-registry.service';
import { Connector } from '../../connectors/connector';
import { FAKE_CAPABILITIES, fakeConnector } from '../../connectors/testing/fake-connector';
import { AppMessagesService } from '../../../../service/app-messages.service';
import { fakeRegistry } from '../../connectors/testing/fake-registry';
import { ObjectMetadata } from '../../service/dto/ObjectMetadata';
import { TooltipModule } from 'primeng/tooltip';
import { DenyTooltipComponent } from '../../../common/components/deny-tooltip/deny-tooltip.component';
import { ButtonModule } from 'primeng/button';
import { InputTextModule } from 'primeng/inputtext';
import { FormsModule } from '@angular/forms';
import { FileDatePipe } from '../../common/file-date.pipe';
import { compactDate } from '../../common/compact-date';
import { SelectModule } from 'primeng/select';
import { NoopAnimationsModule } from '@angular/platform-browser/animations';
import { spyObj } from '../../../../../testing/spy-obj';

describe('ObjectPropertiesComponent', () => {
    let component: ObjectPropertiesComponent;
    let fixture: ComponentFixture<ObjectPropertiesComponent>;
    let connector: MockedObject<Connector>;
    let messageServiceSpy: MockedObject<MessageService>;
    let ref: MockedObject<DynamicDialogRef>;
    let el: HTMLElement;

    const storageDescriptor = { connectionId: 'c1', rootId: 'my-bucket' } as any;

    function configure(metadata: ObjectMetadata | 'error', event: any = { key: 'test.txt', storageDescriptor }, capabilities = FAKE_CAPABILITIES) {
        connector = fakeConnector();
        connector.capabilities.mockReturnValue(capabilities);
        connector.getProperties.mockReturnValue(metadata === 'error' ? throwError(() => ({ name: 'HostNameError' })) : of(metadata));
        connector.setProperties.mockImplementation((_s, _k, sent: ObjectMetadata) => of(sent));
        messageServiceSpy = spyObj<MessageService>('MessageService', ['add']);
        ref = spyObj<DynamicDialogRef<any>>('DynamicDialogRef', ['close']);

        TestBed.configureTestingModule({
            // The deny wrapper is real: it is what carries the reason for a greyed control,
            // and a stub would let an empty one pass.
            declarations: [ObjectPropertiesComponent, DenyTooltipComponent, FileDatePipe],
            imports: [TooltipModule, ButtonModule, InputTextModule, FormsModule, SelectModule, NoopAnimationsModule],
            schemas: [NO_ERRORS_SCHEMA],
            providers: [
                { provide: ConnectorRegistry, useValue: fakeRegistry(connector) },
                { provide: MessageService, useValue: messageServiceSpy },
                { provide: DynamicDialogRef, useValue: ref },
                AppMessagesService,
                { provide: DynamicDialogConfig, useValue: { data: { event } } },
            ],
        });

        fixture = TestBed.createComponent(ObjectPropertiesComponent);
        component = fixture.componentInstance;
        el = fixture.nativeElement;
    }

    const byTestId = (id: string) => el.querySelector<HTMLElement>(`[data-testid="${id}"]`);
    const allByTestId = (id: string) => Array.from(el.querySelectorAll<HTMLElement>(`[data-testid="${id}"]`));
    const text = (id: string) => byTestId(id)?.textContent?.trim();
    const sent = (): ObjectMetadata => vi.mocked(connector.setProperties).mock.lastCall[2];

    function type(input: HTMLInputElement, value: string) {
        input.value = value;
        input.dispatchEvent(new Event('input'));
        fixture.detectChanges();
    }

    // A load failure stays where it was asked for, in words, with a way to try again.
    it('shows a failed load in the dialog, not as a toast, and tries again', () => {
        configure('error');
        fixture.detectChanges();

        expect(component.showSpinner).toBe(false);
        expect(messageServiceSpy.add).not.toHaveBeenCalled();
        expect(text('properties-load-error')).toContain('Could not reach the storage');
        expect(byTestId('properties-save')).toBeNull();

        connector.getProperties.mockReturnValue(of({ metadata: [], userMetadata: [] }));
        byTestId('properties-retry')!.click();
        fixture.detectChanges();

        expect(byTestId('properties-load-error')).toBeNull();
        expect(byTestId('properties-save')).not.toBeNull();
    });

    // What a reader asks first — what is this, where, how big, how old — comes first.
    describe('summary', () => {
        const modified = new Date(2026, 9, 20, 18, 9, 7);

        beforeEach(() => {
            // What the extension's HeadObject hands over: the SDK's names, a number and a Date.
            configure({
                metadata: [
                    { key: 'ContentLength', value: 1140000 },
                    { key: 'LastModified', value: modified },
                    { key: 'ETag', value: '"abc"' },
                    { key: 'ContentType', value: 'application/pdf' },
                    { key: 'StorageClass', value: 'STANDARD_IA' },
                ],
                userMetadata: [],
            }, {
                key: 'team/reports/q3.pdf',
                storageDescriptor: { connectionId: 'c1', rootId: 'b1', rootPrefix: 'team/' },
            });
            fixture.detectChanges();
        });

        it('names the file and gives its path relative to the connection', () => {
            expect(text('properties-name')).toBe('q3.pdf');
            expect(text('properties-path')).toBe('reports/q3.pdf');
        });

        it('shows the size readably, with the bytes in a tooltip', () => {
            expect(text('properties-size')).toBe('1.14 MB');
            expect(byTestId('properties-size').title).toBe(`${(1140000).toLocaleString()} bytes`);
        });

        it('shows the date to the minute, with the whole date in a tooltip', () => {
            // The app's one date form (fileDate): this year's to the minute, without the year.
            expect(text('properties-modified')).toBe(compactDate(modified));
            expect(text('properties-modified')).not.toContain(':07');
            expect(byTestId('properties-modified').title).toContain(':07');
        });

        it('shows the type and the storage class', () => {
            expect(text('properties-type')).toBe('application/pdf');
            expect(text('properties-storage-class')).toBe('STANDARD_IA');
        });

        it('does not repeat the size, date or storage class in the rows below', () => {
            expect(byTestId('properties-row-ContentLength')).toBeNull();
            expect(byTestId('properties-row-LastModified')).toBeNull();
            expect(byTestId('properties-row-StorageClass')).toBeNull();
            expect(byTestId('properties-row-ETag')).not.toBeNull();
        });

        it('sends the storage class back unchanged, and never the size or the date', () => {
            type(allByTestId('properties-system-value')[0] as HTMLInputElement, 'application/x-pdf');
            component.save();

            expect(sent().metadata).toEqual([
                { key: 'ContentType', value: 'application/x-pdf' },
                { key: 'StorageClass', value: 'STANDARD_IA' },
            ]);
        });
    });

    describe('which fields can change', () => {
        beforeEach(() => {
            configure({
                metadata: [
                    { key: 'Content-Length', value: '12' },
                    { key: 'ETag', value: '"abc"' },
                    { key: 'Content-Type', value: 'text/plain' },
                    { key: 'Cache-Control', value: 'no-cache' },
                    { key: 'x-amz-server-side-encryption', value: 'AES256' },
                ],
                userMetadata: [{ key: 'size', value: 'large' }],
            });
            fixture.detectChanges();
        });

        it('offers an input and a Remove only on the fields S3 lets a save replace', () => {
            expect(byTestId('properties-row-ETag').querySelector('input, button')).toBeNull();
            expect(byTestId('properties-row-x-amz-server-side-encryption').querySelector('input, button')).toBeNull();
            expect(byTestId('properties-row-Content-Type').querySelector('input')).not.toBeNull();
            expect(byTestId('properties-row-Cache-Control').querySelector('input')).not.toBeNull();
            ['Content-Length', 'content-length', 'Last modified', 'ETag', 'StorageClass', 'VersionId']
                .forEach(key => expect(component.isModifiable(key), key).toBe(false));
            ['ContentType', 'Cache-Control', 'Content-Disposition', 'ContentEncoding', 'Content-Language', 'Expires',
                'x-amz-website-redirect-location', 'WebsiteRedirectLocation']
                .forEach(key => expect(component.isModifiable(key), key).toBe(true));
        });

        it('keeps every user field editable, whatever its name', async () => {
            await fixture.whenStable();
            expect((byTestId('properties-user-name') as HTMLInputElement).value).toBe('size');
        });

        it('gives every icon button a name and a tooltip', () => {
            const icons = Array.from(el.querySelectorAll<HTMLButtonElement>('button'))
                .filter(button => !button.textContent!.trim());
            expect(icons.length).toBeGreaterThan(3);
            icons.forEach(button => expect(button.getAttribute('aria-label'), button.outerHTML).toBeTruthy());
            expect(allByTestId('properties-remove').map(b => b.getAttribute('aria-label')))
                .toEqual(['Remove Content-Type', 'Remove Cache-Control', 'Remove size']);
        });

        it('sends a field nobody can edit here back as it came', () => {
            component.deleteMetadata(component.metadata.find(row => row.key === 'Cache-Control')!);
            component.save();

            expect(sent().metadata).toEqual([
                { key: 'Content-Type', value: 'text/plain' },
                { key: 'x-amz-server-side-encryption', value: 'AES256' },
            ]);
        });

        it('offers only the settable fields the object lacks, in the storage\'s spelling', () => {
            expect(component.addableFields.map(f => f.value))
                .toEqual(['Content-Disposition', 'Content-Encoding', 'Content-Language', 'Expires',
                'x-amz-website-redirect-location']);
        });

        it('drops a system field left empty, which is how one is removed', () => {
            component.addField('Content-Language');
            expect(component.hasUnsavedChanges, 'an empty new field is no change').toBe(false);

            component.metadata.find(row => row.key === 'Cache-Control')!.value = ' ';
            component.save();

            expect(sent().metadata.map(m => m.key)).toEqual(['Content-Type', 'x-amz-server-side-encryption']);
        });
    });

    it('adds fields in the SDK\'s spelling on the extension', () => {
        configure({ metadata: [{ key: 'ContentLength', value: 1 }, { key: 'ContentType', value: 'a/b' }], userMetadata: [] });
        fixture.detectChanges();
        expect(component.addableFields[0]).toEqual({ label: 'Cache-Control', value: 'CacheControl' });
    });

    // One Save, and nothing lost without a word.
    describe('saving and unsaved changes', () => {
        beforeEach(() => {
            configure({ metadata: [{ key: 'Content-Type', value: 'text/plain' }], userMetadata: [{ key: 'a', value: '1' }] });
            fixture.detectChanges();
        });

        const save = () => byTestId('properties-save') as HTMLButtonElement;

        it('has nothing to save until something changes', () => {
            expect(save().disabled).toBe(true);
            expect(text('properties-status')).toBe('');

            type(byTestId('properties-user-value') as HTMLInputElement, '2');

            expect(save().disabled).toBe(false);
            expect(text('properties-status')).toBe('Unsaved changes');
        });

        it('counts a removed row as a change, and saves it with the one Save', () => {
            (byTestId('properties-remove') as HTMLButtonElement).click();
            fixture.detectChanges();
            (allByTestId('properties-remove').pop() as HTMLButtonElement).click();
            fixture.detectChanges();

            expect(connector.setProperties).not.toHaveBeenCalled();
            expect(text('properties-status')).toBe('Unsaved changes');

            save().click();

            expect(sent()).toEqual({ metadata: [], userMetadata: [] });
        });

        it('reads the object back after saving, rather than trusting the echo', () => {
            type(byTestId('properties-user-value') as HTMLInputElement, '2');
            connector.getProperties.mockReturnValue(of({
                metadata: [{ key: 'Content-Type', value: 'text/plain' }, { key: 'Content-Length', value: '9' }],
                userMetadata: [{ key: 'a', value: '2' }],
            }));

            save().click();
            fixture.detectChanges();

            expect(connector.getProperties).toHaveBeenCalledTimes(2);
            expect(text('properties-size')).toBe('9 B');
            expect(component.hasUnsavedChanges).toBe(false);
            expect(messageServiceSpy.add).toHaveBeenCalledWith(expect.objectContaining({ severity: 'success' }));
        });

        it('keeps the changes when the save fails', () => {
            type(byTestId('properties-user-value') as HTMLInputElement, '2');
            connector.setProperties.mockReturnValue(throwError(() => new Error('nope')));

            save().click();
            fixture.detectChanges();

            expect(component.hasUnsavedChanges).toBe(true);
            expect(component.saving).toBe(false);
        });

        it('locks the editors and every way out while a save is in flight', () => {
            type(byTestId('properties-user-value') as HTMLInputElement, '2');
            const pending = new Subject<ObjectMetadata>();
            connector.setProperties.mockReturnValue(pending);

            save().click();
            fixture.detectChanges();

            expect((el.querySelector('fieldset') as HTMLFieldSetElement).disabled).toBe(true);
            expect((byTestId('properties-close') as HTMLButtonElement).disabled).toBe(true);
            component.requestClose();
            el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
            fixture.detectChanges();
            expect(byTestId('properties-discard-prompt')).toBeNull();
            expect(ref.close).not.toHaveBeenCalled();

            pending.next({ metadata: [], userMetadata: [] });
            fixture.detectChanges();
            expect(component.saving).toBe(false);
        });

        it('closes at once when nothing changed', () => {
            byTestId('properties-close')!.click();
            expect(ref.close).toHaveBeenCalled();
        });

        it('asks before closing over unsaved changes, from the button and from Esc', fakeAsync(() => {
            type(byTestId('properties-user-value') as HTMLInputElement, '2');

            byTestId('properties-close')!.click();
            fixture.detectChanges();
            flush();
            expect(ref.close).not.toHaveBeenCalled();
            expect(byTestId('properties-discard-prompt')).not.toBeNull();
            expect(document.activeElement).toBe(byTestId('properties-keep-editing'));

            byTestId('properties-keep-editing')!.click();
            fixture.detectChanges();
            expect(byTestId('properties-discard-prompt')).toBeNull();

            el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
            fixture.detectChanges();
            flush();
            expect(byTestId('properties-discard-prompt')).not.toBeNull();

            byTestId('properties-discard')!.click();
            expect(ref.close).toHaveBeenCalled();
            expect(connector.setProperties).not.toHaveBeenCalled();
        }));

        it('saves and then closes from the prompt', fakeAsync(() => {
            type(byTestId('properties-user-value') as HTMLInputElement, '2');
            component.requestClose();
            fixture.detectChanges();
            flush();

            byTestId('properties-save-close')!.click();

            expect(sent().userMetadata).toEqual([{ key: 'a', value: '2' }]);
            expect(ref.close).toHaveBeenCalled();
        }));

        it('refuses a nameless value, a bad name and a repeated one', () => {
            component.addUserField();
            fixture.detectChanges();
            const names = allByTestId('properties-user-name') as HTMLInputElement[];
            const values = allByTestId('properties-user-value') as HTMLInputElement[];

            type(values[1], 'x');
            expect(component.userNameError(component.userMetadata[1])).toBe('Give this value a name.');
            type(names[1], 'has space');
            expect(component.userNameError(component.userMetadata[1])).toContain('spaces');
            type(names[1], 'A');
            expect(component.userNameError(component.userMetadata[1])).toBe('"A" is already a field.');
            expect(save().disabled).toBe(true);
            expect(names[1].getAttribute('aria-invalid')).toBe('true');

            type(names[1], 'b');
            expect(save().disabled).toBe(false);
        });

        it('ignores a blank row added and left empty', () => {
            component.addUserField();
            fixture.detectChanges();
            expect(component.hasUnsavedChanges).toBe(false);
        });
    });

    it('refuses an Expires that is not a date', () => {
        configure({ metadata: [{ key: 'Expires', value: 'Fri, 01 Jan 2027 00:00:00 GMT' }], userMetadata: [] });
        fixture.detectChanges();

        type(byTestId('properties-system-value') as HTMLInputElement, 'next week');

        expect(text('properties-row-Expires')).toContain('Enter a date');
        expect((byTestId('properties-save') as HTMLButtonElement).disabled).toBe(true);
    });

    it('counts a save whose read-back fails as saved: the write already happened', () => {
        configure({ metadata: [], userMetadata: [{ key: 'a', value: '1' }] });
        fixture.detectChanges();
        component.userMetadata[0].value = '2';
        connector.getProperties.mockReturnValue(throwError(() => new Error('HEAD refused')));

        component.save();

        expect(component.hasUnsavedChanges).toBe(false);
        expect(messageServiceSpy.add).toHaveBeenCalledWith(expect.objectContaining({ severity: 'success' }));
    });

    it('shows the name and path the view gave it, not the connector id', () => {
        configure({ metadata: [], userMetadata: [] }, {
            key: 'code/feature%2Fx/src/app.ts', storageDescriptor,
            name: 'app.ts', displayPath: 'src/app.ts',
        });
        fixture.detectChanges();

        expect(text('properties-name')).toBe('app.ts');
        expect(text('properties-path')).toBe('src/app.ts');
    });

    it('closes on Esc from anywhere, but leaves an open field list its own Esc', () => {
        configure({ metadata: [], userMetadata: [] });
        fixture.detectChanges();
        const panel = document.body.appendChild(Object.assign(document.createElement('div'), { className: 'p-select-overlay' }));

        document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        expect(ref.close).not.toHaveBeenCalled();

        panel.remove();
        document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        expect(ref.close).toHaveBeenCalled();
    });

    describe('values the storage sent in a form of its own', () => {
        const STORED = 'attachment; filename="__.mp4"; filename*=UTF-8\'\'%E6%97%A5%E6%9C%AC.mp4';
        const SHOWN = 'attachment; filename="日本.mp4"';

        it('shows a Content-Disposition decoded and sends it back encoded while untouched', () => {
            configure({ metadata: [
                    { key: 'Content-Disposition', value: STORED }, { key: 'Cache-Control', value: 'x' }
                ], userMetadata: [] });
            fixture.detectChanges();
            expect(component.metadata[0].value).toBe(SHOWN);

            component.metadata[1].value = 'y';
            component.save();

            expect(sent().metadata[0]).toEqual({ key: 'Content-Disposition', value: STORED });
        });

        it('sends what the user typed once a Content-Disposition is edited', () => {
            configure({ metadata: [{ key: 'Content-Disposition', value: STORED }], userMetadata: [] });
            fixture.detectChanges();

            component.metadata[0].value = 'attachment; filename="新しい.mp4"';
            component.save();

            expect(sent().metadata).toEqual([{ key: 'Content-Disposition', value: 'attachment; filename="新しい.mp4"' }]);
        });

        it('leaves a Content-Type carrying the same text alone', () => {
            const contentType = 'video/mp4; filename*=UTF-8\'\'%E6%97%A5.mp4';
            configure({ metadata: [{ key: 'Content-Type', value: contentType }], userMetadata: [] });
            fixture.detectChanges();
            expect(component.metadata[0].value).toBe(contentType);
        });

        // An untouched Expires goes back as the Date it came as; an edited one as typed, which
        // the extension turns back into a Date for its SDK (S3LocalService.saveMetadataAsync).
        it('sends an untouched Expires back as it came, and an edited one as typed', () => {
            const expires = new Date(Date.UTC(2027, 0, 1));
            configure({ metadata: [{ key: 'Expires', value: expires }], userMetadata: [{ key: 'a', value: '1' }] });
            fixture.detectChanges();
            expect(component.metadata[0].value).toBe('Fri, 01 Jan 2027 00:00:00 GMT');

            component.userMetadata[0].value = '2';
            component.save();
            expect(sent().metadata[0].value).toBe(expires);

            component.metadata[0].value = 'Sat, 02 Jan 2027 00:00:00 GMT';
            component.save();
            expect(sent().metadata[0].value).toBe('Sat, 02 Jan 2027 00:00:00 GMT');
        });
    });

    describe('access level', () => {
        const at = (permission?: string) => configure({ metadata: [{ key: 'Content-Type', value: 'a/b' }], userMetadata: [{ key: 'a', value: '1' }] }, { storageDescriptor: { connectionId: 'c1', rootId: 'b1', permission }, key: 'a.txt' });

        it('shows values without editors at read access, and greys Save with the reason', () => {
            at('READ');
            fixture.detectChanges();

            expect(el.querySelector('input')).toBeNull();
            expect(byTestId('properties-remove')).toBeNull();
            expect(text('properties-read-only')).toBe('You have read only access to this object');
            const save = byTestId('properties-save') as HTMLButtonElement;
            expect(save.disabled).toBe(true);
            expect(save.closest('[data-testid="deny-tooltip"]')!.getAttribute('data-deny'))
                .toBe('You have read only access to this object');
        });

        it('edits at write access, and with no level at all', () => {
            for (const level of ['WRITE', undefined]) {
                TestBed.resetTestingModule();
                at(level);
                fixture.detectChanges();
                expect(component.editing, String(level)).toBe(true);
                expect(byTestId('properties-read-only')).toBeNull();
            }
        });

        it('refuses editing on a READ object inside a FULL connection', () => {
            configure({ metadata: [], userMetadata: [] }, { storageDescriptor: { permission: 'FULL' }, key: 'invoices/a.txt', permission: 'READ' });
            expect(component.canWrite).toBe(false);
        });

        it('spells out a browse-only level rather than calling it access', () => {
            at('NONE');
            expect(component.denyReason).toBe('You can view this object but not change it');
        });

        it('carries a reason exactly when writing is refused', () => {
            for (const level of [undefined, 'READ', 'WRITE', 'FULL', 'NONE']) {
                TestBed.resetTestingModule();
                at(level);
                expect(!!component.denyReason, String(level)).toBe(!component.canWrite);
            }
        });
    });

    // WebDAV and GitHub describe a file; nothing there can change it.
    it('is a read-only view where the storage cannot change properties', () => {
        configure({ metadata: [{ key: 'Size', value: 5 }, { key: 'Last modified', value: 'Tue, 20 Oct 2026 10:00:00 GMT' },
                { key: 'Content type', value: 'text/plain' }, { key: 'ETag', value: 'e' }], userMetadata: [] }, undefined, { ...FAKE_CAPABILITIES, editProperties: false });
        fixture.detectChanges();

        expect(el.querySelector('input')).toBeNull();
        expect(byTestId('properties-save')).toBeNull();
        expect(byTestId('properties-add-user')).toBeNull();
        expect(text('properties-read-only')).toContain("doesn't let these properties be changed");
        expect(text('properties-size')).toBe('5 B');
        expect(text('properties-type')).toBe('text/plain');
        expect(text('properties-row-Content type')).toContain('text/plain');
        expect(text('properties-cancel')).toBe('Close');
    });

    it('folds the help away until its info button is pressed, and keeps it provider-neutral', () => {
        configure({ metadata: [{ key: 'Content-Type', value: 'a/b' }], userMetadata: [] });
        fixture.detectChanges();
        expect(byTestId('properties-system-help')).toBeNull();
        expect(byTestId('properties-user-help')).toBeNull();

        byTestId('properties-system-help-toggle')!.click();
        byTestId('properties-user-help-toggle')!.click();
        fixture.detectChanges();

        const help = text('properties-system-help')! + text('properties-user-help');
        expect(help).not.toMatch(/\bth[yу]\b/);
        expect(help).not.toContain('Amazon');
        expect(help).toContain('x-amz-meta-');
        expect(byTestId('properties-system-help-toggle')!.getAttribute('aria-expanded')).toBe('true');
    });
});
