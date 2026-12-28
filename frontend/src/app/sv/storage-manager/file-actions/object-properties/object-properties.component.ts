import { Component, ElementRef, HostListener, OnInit, ChangeDetectionStrategy, inject } from '@angular/core';
import { VersionHistoryService } from '../version-history/version-history.service';
import { historyOffered } from '../version-history/version-history-access';
import { ExplorerItem, parentOf } from '../../common/explorer-item';
import { getFileExtension } from '../../common/key-path';
import { effectiveCapabilities } from '../../connectors/capabilities';
import { ViewPropertiesEvent } from "./view-properties-event";
import { DynamicDialogConfig, DynamicDialogRef } from "primeng/dynamicdialog";
import { catchError, of, switchMap } from 'rxjs';
import { ObjectMetadata } from "../../service/dto/ObjectMetadata";
import { ConnectorRegistry } from "../../connectors/connector-registry.service";
import { AppMessagesService } from "../../../../service/app-messages.service";
import { canWrite as writeAllowed, denialReason, permissionAt } from "../../common/access-level";
import { decodeContentDisposition, isContentDisposition } from '../../common/content-disposition';
import { exactBytes, formatBytes } from '../../common/format-bytes';
import { compactDate, fullDate, toDate } from '../../common/compact-date';
import { baseName } from '../../common/file-types';
import { toRelativeKey } from '../../common/connection-scope';
import { describeLoadError, LoadProblem } from '../../common/load-problem';

/**
 * System fields the storage sets and nobody can change, compared with case and punctuation
 * dropped: the backend sends headers (`Content-Length`), the extension the SDK's names
 * (`ContentLength`) and WebDAV words (`Last modified`), and all three mean one field.
 * None of them is ever sent back on save.
 */
const NON_MODIFIABLE = new Set(['Date', 'Content-Length', 'Last-Modified', 'ETag', 'Size',
    'x-amz-checksum-crc32', 'x-amz-checksum-crc32c', 'x-amz-checksum-sha1', 'x-amz-checksum-sha256',
    'x-amz-version-id', 'x-amz-delete-marker', 'VersionId', 'DeleteMarker',
].map(fieldName));

/**
 * The system fields S3 lets a copy onto the object itself replace, which is how a save writes
 * them: the only ones offered an editor. Any other field is shown as it is and sent back
 * unchanged, so a save keeps what this dialog does not understand.
 */
const SETTABLE: readonly { header: string, sdk: string, hint: string }[] = [
    { header: 'Content-Type', sdk: 'ContentType', hint: 'e.g. application/json' },
    { header: 'Cache-Control', sdk: 'CacheControl', hint: 'e.g. max-age=3600' },
    { header: 'Content-Disposition', sdk: 'ContentDisposition', hint: 'e.g. attachment' },
    { header: 'Content-Encoding', sdk: 'ContentEncoding', hint: 'e.g. gzip' },
    { header: 'Content-Language', sdk: 'ContentLanguage', hint: 'e.g. en-US' },
    { header: 'Expires', sdk: 'Expires', hint: 'e.g. Fri, 01 Jan 2027 00:00:00 GMT' },
    { header: 'x-amz-website-redirect-location', sdk: 'WebsiteRedirectLocation', hint: 'e.g. /index.html' },
];
// Both spellings: the two agree once punctuation goes, except where the header has a prefix.
const SETTABLE_BY_NAME = new Map(SETTABLE.flatMap(field =>
    [[fieldName(field.header), field], [fieldName(field.sdk), field]] as const));
/** The SDK's spelling of a field, which is how the extension names every one of them. */
const SDK_NAMES = new Set(['ContentLength', 'LastModified', ...SETTABLE.map(field => field.sdk)]);

/** What the summary reads, by field, in every spelling a connector uses. */
const SIZE_FIELDS = new Set(['Content-Length', 'Size'].map(fieldName));
const DATE_FIELDS = new Set(['Last-Modified', 'Date', 'Updated'].map(fieldName));
const MODIFIED_FIELDS = new Set(['Last-Modified', 'Updated'].map(fieldName));
const TYPE_FIELDS = new Set(['Content-Type'].map(fieldName));
const STORAGE_CLASS_FIELDS = new Set(['StorageClass', 'x-amz-storage-class'].map(fieldName));
const VERSION_FIELDS = new Set(['VersionId', 'x-amz-version-id'].map(fieldName));
/**
 * Shown in the summary and nowhere else: the rows below would only repeat them. A storage class
 * still goes back on save, unchanged, or a copy onto the object would reset it.
 */
const SUMMARY_ONLY = new Set([...SIZE_FIELDS, ...MODIFIED_FIELDS, ...STORAGE_CLASS_FIELDS, ...VERSION_FIELDS]);

/** An HTTP token: what S3 accepts as the name of a user field. */
const FIELD_NAME = /^[A-Za-z0-9!#$%&'*+.^_`|~-]+$/;

function fieldName(header: string): string {
    return (header ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
}

/** One row as the dialog holds it. `value` is the text shown, or in the row's input. */
export interface PropertyRow {
    key: string;
    value: string;
    /** What the storage sent, sent back as is while `value` still reads as it was first shown. */
    stored?: unknown;
}

export interface PropertiesSummary {
    name: string;
    path: string;
    size?: string;
    sizeTitle?: string;
    /** As the storage sent it: the template shows it through `fileDate`, like every list. */
    modified?: Date | string;
    type?: string;
    storageClass?: string;
    /** The S3 version this is, where the bucket versions its files. */
    versionId?: string;
}

@Component({
    selector: 'app-object-properties',
    templateUrl: './object-properties.component.html',
    styleUrls: ['./object-properties.component.scss'],
    changeDetection: ChangeDetectionStrategy.Eager,
    standalone: false
})
export class ObjectPropertiesComponent implements OnInit {

    viewPropertiesEvent: ViewPropertiesEvent;

    metadata: PropertyRow[] = [];
    userMetadata: PropertyRow[] = [];
    summary: PropertiesSummary;
    showSpinner = false;
    /** Why the properties could not be read, shown in place of them. */
    loadProblem: LoadProblem | null = null;
    saving = false;
    loaded = false;
    /** Closing was asked for over unsaved changes: the footer asks what to do with them. */
    confirmingClose = false;
    /** The help under each heading, folded away behind its info button until asked for. */
    systemHelpOpen = false;
    userHelpOpen = false;
    /** The system field picked in "Add field", reset as soon as its row is added. */
    fieldToAdd: string | null = null;
    /** The payload as last loaded or saved: a change is a payload that differs from it. */
    private baseline = '';

    /** Absent where Properties opens outside the explorer's module, which offers no history there. */
    private readonly history = inject(VersionHistoryService, { optional: true });

    constructor(dynamicDialogConfig: DynamicDialogConfig, private storage: ConnectorRegistry,
                private appMessagesService: AppMessagesService, private ref: DynamicDialogRef,
                private host: ElementRef<HTMLElement>) {
        this.viewPropertiesEvent = dynamicDialogConfig.data.event;
        const { key, name, displayPath, storageDescriptor } = this.viewPropertiesEvent;
        this.summary = {
            name: name || baseName(key),
            // An id is not a path on every connector (GitHub's carries its surface and ref).
            path: displayPath || toRelativeKey(storageDescriptor, key),
        };
        this.storageEdits = this.connector().capabilities().editProperties;
    }

    ngOnInit(): void {
        this.load();
    }

    /** Also Try again. A failure shows in the dialog, where it was asked for, not as a toast. */
    load(): void {
        this.showSpinner = true;
        this.loadProblem = null;
        this.connector().getProperties(this.viewPropertiesEvent.storageDescriptor, this.viewPropertiesEvent.key).subscribe({
            next: (objectMetadata) => {
                this.processReceivedMetadata(objectMetadata);
                this.showSpinner = false;
            },
            error: (err) => {
                this.showSpinner = false;
                const problem = describeLoadError(err, this.viewPropertiesEvent.storageDescriptor);
                // The generic wording is about a folder; this is one object's properties.
                this.loadProblem = problem.cause === 'other'
                    ? { ...problem, title: 'Could not load the properties' } : problem;
            },
        })
    }

    /** The version id is shown where Version history is: the user's own connection. */
    get showsVersion(): boolean {
        return !!this.summary.versionId && historyOffered(this.viewPropertiesEvent.storageDescriptor);
    }

    /** Whether the summary's version links to the file's Version history. */
    get historyOffered(): boolean {
        const { storageDescriptor, key } = this.viewPropertiesEvent;
        const item = this.asItem();
        return !!this.summary.versionId && !!this.history && this.history.offered(storageDescriptor, item,
            effectiveCapabilities(this.connector().capabilities(), this.connector().itemCapabilities(item))) && !!key;
    }

    /** Closes Properties and opens the file's Version history in its place. */
    openHistory(): void {
        const { storageDescriptor } = this.viewPropertiesEvent;
        this.ref.close();
        this.history?.open(storageDescriptor, this.asItem());
    }

    private asItem(): ExplorerItem {
        const { key, name, displayPath } = this.viewPropertiesEvent;
        const fileName = name || baseName(key);
        return { id: key, parentId: parentOf(key), name: fileName, displayPath: displayPath ?? '', isFolder: false,
            extension: getFileExtension(fileName) };
    }

    private connector() {
        return this.storage.for(this.viewPropertiesEvent.storageDescriptor);
    }

    private processReceivedMetadata(objectMetadata: ObjectMetadata) {
        this.metadata = objectMetadata.metadata.map(item => toRow(item));
        this.userMetadata = objectMetadata.userMetadata.map(item => toRow(item));
        this.summary = { ...this.summary, ...summaryOf(objectMetadata.metadata) };
        this.loaded = true;
        this.baseline = JSON.stringify(this.payload());
    }

    private get level() {
        return permissionAt(this.viewPropertiesEvent?.permission, this.viewPropertiesEvent?.storageDescriptor?.permission);
    }

    get canWrite(): boolean {
        return writeAllowed(this.level);
    }

    /** Whether this storage can change properties at all, whatever the user's level. */
    readonly storageEdits: boolean;

    /** Whether the dialog offers editors: the storage can change properties and the user may. */
    get editing(): boolean {
        return this.loaded && this.storageEdits && this.canWrite;
    }

    /**
     * Why the properties cannot be changed here, shown where the editors would be. Expressed in
     * the gate's own predicate, so a level that withholds nothing — undefined included — has
     * nothing to explain and returns empty.
     */
    get denyReason(): string {
        return denialReason(this.level, { name: 'this object', verb: 'view', needs: ['write'] });
    }

    isModifiable(header: string): boolean {
        return SETTABLE_BY_NAME.has(fieldName(header));
    }

    /** A row that gets an input and a Remove button. */
    isEditable(row: PropertyRow): boolean {
        return this.editing && this.isModifiable(row.key);
    }

    /** The system rows under the summary: everything it does not already show. */
    get detailRows(): PropertyRow[] {
        return this.metadata.filter(row => !SUMMARY_ONLY.has(fieldName(row.key)));
    }

    /** What "Add field" still offers: the settable fields the object does not carry yet. */
    get addableFields(): { label: string, value: string }[] {
        const present = new Set(this.metadata.map(row => fieldName(row.key)));
        const sdk = this.metadata.some(row => SDK_NAMES.has(row.key));
        return SETTABLE
            .filter(field => !present.has(fieldName(field.header)))
            .map(field => ({ label: field.header, value: sdk ? field.sdk : field.header }));
    }

    hint(row: PropertyRow): string {
        return SETTABLE_BY_NAME.get(fieldName(row.key))?.hint ?? '';
    }

    /** A field name readers know: the header's spelling, whichever one the storage sent. */
    label(key: string): string {
        return SETTABLE_BY_NAME.get(fieldName(key))?.header ?? key;
    }

    /** What a read-only row shows: a size or a date in a reader's form, anything else as is. */
    displayValue(item: PropertyRow): string {
        switch (valueKind(item.key, item.stored)) {
            case 'size': return formatBytes(Number(item.stored));
            case 'date': return compactDate(item.stored as string) || item.value;
            default: return item.value;
        }
    }

    /** The exact value behind `displayValue`, when that is not what it shows. */
    valueTitle(item: PropertyRow): string | null {
        switch (valueKind(item.key, item.stored)) {
            case 'size': return exactBytes(Number(item.stored));
            case 'date': return fullDate(item.stored as string) || null;
            default: return null;
        }
    }

    addField(key: string | null): void {
        if (!key) { return; }
        this.metadata.push({ key, value: '' });
        // Cleared after this change detection pass, so the dropdown shows its placeholder again.
        setTimeout(() => this.fieldToAdd = null);
        this.focusSoon('properties-system-value', 'last');
    }

    addUserField(): void {
        this.userMetadata.push({ key: '', value: '' });
        this.focusSoon('properties-user-name', 'last');
    }

    deleteMetadata(row: PropertyRow) {
        this.metadata = this.metadata.filter(item => item !== row);
    }

    deleteUserMetadata(row: PropertyRow) {
        this.userMetadata = this.userMetadata.filter(item => item !== row);
    }

    /** What is wrong with a user field's name, or empty. A blank row is no field, so no error. */
    userNameError(row: PropertyRow): string {
        const name = row.key.trim();
        if (!name) {
            return row.value ? 'Give this value a name.' : '';
        }
        if (!FIELD_NAME.test(name)) {
            return 'A name can\'t contain spaces or characters such as : / @ ( ) , "';
        }
        const twins = this.userMetadata.filter(item => item.key.trim().toLowerCase() === name.toLowerCase());
        return twins.length > 1 && twins[0] !== row ? `"${name}" is already a field.` : '';
    }

    /** What is wrong with a system field's value, or empty: only a date field can be wrong. */
    systemValueError(row: PropertyRow): string {
        const value = row.value.trim();
        return fieldName(row.key) === 'expires' && value && !toDate(value)
            ? 'Enter a date, e.g. Fri, 01 Jan 2027 00:00:00 GMT.' : '';
    }

    get invalid(): boolean {
        return this.userMetadata.some(row => !!this.userNameError(row))
            || this.metadata.some(row => !!this.systemValueError(row));
    }

    get hasUnsavedChanges(): boolean {
        return this.loaded && JSON.stringify(this.payload()) !== this.baseline;
    }

    get canSave(): boolean {
        return this.editing && this.hasUnsavedChanges && !this.invalid && !this.saving;
    }

    /**
     * What a save sends: every system field but those the storage sets, and every named user
     * field. A system field left empty is dropped, which is how one is removed.
     */
    private payload(): ObjectMetadata {
        return {
            metadata: this.metadata
                .filter(item => !NON_MODIFIABLE.has(fieldName(item.key)))
                .filter(item => !(this.isModifiable(item.key) && item.value.trim() === ''))
                .map(item => ({ key: item.key, value: valueToPost(item) })),
            userMetadata: this.userMetadata
                .filter(item => item.key.trim() !== '')
                .map(item => ({ key: item.key.trim(), value: item.value })),
        };
    }

    save(after?: () => void) {
        if (!this.canSave) {
            return;
        }
        this.saving = true;
        const scope = this.viewPropertiesEvent.storageDescriptor;
        const key = this.viewPropertiesEvent.key;
        const sent = this.payload();
        this.connector().setProperties(scope, key, sent)
            .pipe(
                // Read back rather than trust the echo: the extension answers with what it was
                // sent, which leaves out every field the storage sets, the size and date among them.
                // The write already happened, so a failed read-back is still a save.
                switchMap(() => this.connector().getProperties(scope, key).pipe(catchError(() => of(null)))),
            )
            .subscribe({
                next: (objectMetadata) => {
                    this.saving = false;
                    if (objectMetadata) {
                        this.processReceivedMetadata(objectMetadata);
                    } else {
                        this.baseline = JSON.stringify(sent);
                    }
                    this.appMessagesService.showSuccess('Properties saved');
                    after?.();
                },
                error: (error) => {
                    this.saving = false;
                    this.appMessagesService.showError(error, 'Could not save the properties');
                }
            })
    }

    /** The close button and Esc: over unsaved changes, ask first. */
    requestClose(): void {
        if (this.saving) {
            return;
        }
        if (this.hasUnsavedChanges) {
            this.confirmingClose = true;
            this.focusSoon('properties-keep-editing', 'first');
            return;
        }
        this.ref.close();
    }

    keepEditing(): void {
        this.confirmingClose = false;
    }

    discard(): void {
        this.ref.close();
    }

    saveAndClose(): void {
        this.save(() => this.ref.close());
    }

    /**
     * On the document, not the host: after Save, focus falls to the body. This dialog is the
     * topmost one while it is open, so the Esc is its to take.
     */
    @HostListener('document:keydown.escape', ['$event'])
    onEscape(event: Event): void {
        // An open "Add a field" list closes on that Esc; nothing else should. Not defaultPrevented:
        // PrimeNG's Select prevents every Esc it sees, open or closed.
        if (document.querySelector('.p-select-overlay')) {
            return;
        }
        // Ours alone: the viewer window under this dialog closes on an Esc it sees.
        event.preventDefault();
        event.stopPropagation();
        if (this.saving) {
            return;
        }
        if (this.confirmingClose) {
            this.keepEditing();
        } else {
            this.requestClose();
        }
    }

    /** After the next render, which is when an element just added exists. */
    private focusSoon(testId: string, which: 'first' | 'last'): void {
        setTimeout(() => {
            const found = this.host.nativeElement.querySelectorAll<HTMLElement>(`[data-testid="${testId}"]`);
            found[which === 'first' ? 0 : found.length - 1]?.focus();
        });
    }
}

function toRow(item: { key: string, value: unknown }): PropertyRow {
    return { key: item.key, value: editText(item.key, item.value), stored: item.value };
}

/** A value as text to read or edit: a Content-Disposition decoded, a date as an HTTP date. */
function editText(key: string, value: unknown): string {
    if (value === null || value === undefined) {
        return '';
    }
    if (value instanceof Date) {
        return value.toUTCString();
    }
    if (isContentDisposition(key)) {
        return String(decodeContentDisposition(value));
    }
    return String(value);
}

/** Untouched, a value goes back exactly as the storage sent it: a Content-Disposition still
 *  encoded, a date still a Date. Edited, it goes as typed. */
function valueToPost(item: PropertyRow): unknown {
    const untouched = item.stored !== undefined && item.value === editText(item.key, item.stored);
    return untouched ? item.stored : item.value;
}

function summaryOf(metadata: { key: string, value: unknown }[]): Partial<PropertiesSummary> {
    const find = (names: Set<string>) =>
        metadata.find(item => names.has(fieldName(item.key)) && item.value !== '' && item.value != null)?.value;
    const size = find(SIZE_FIELDS);
    const modified = find(MODIFIED_FIELDS);
    const type = find(TYPE_FIELDS);
    const storageClass = find(STORAGE_CLASS_FIELDS);
    const versionId = find(VERSION_FIELDS);
    return {
        versionId: versionId ? String(versionId) : undefined,
        size: isByteCount(size) ? formatBytes(Number(size)) : undefined,
        sizeTitle: isByteCount(size) ? exactBytes(Number(size)) : undefined,
        modified: toDate(modified as string) ? modified as Date | string : undefined,
        type: type ? String(type) : undefined,
        storageClass: storageClass ? String(storageClass) : undefined,
    };
}

/** Whether a row holds a size or a date, so its text and its tooltip agree on which. */
function valueKind(key: string, value: unknown): 'size' | 'date' | null {
    const name = fieldName(key);
    if (SIZE_FIELDS.has(name) && isByteCount(value)) {
        return 'size';
    }
    return DATE_FIELDS.has(name) ? 'date' : null;
}

function isByteCount(value: unknown): boolean {
    return value !== null && value !== undefined && value !== ''
        && Number.isFinite(Number(value)) && Number(value) >= 0;
}
