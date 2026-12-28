import { Component, HostListener, NgZone, OnDestroy, ViewChild, inject, ChangeDetectionStrategy } from '@angular/core';
import { DynamicDialogConfig, DynamicDialogRef } from "primeng/dynamicdialog";
import { editor } from "monaco-editor";
import { ConfirmationService } from "primeng/api";
import { ObjectViewEvent } from "../file-viewer/ObjectViewEvent";
import IStandaloneEditorConstructionOptions = editor.IStandaloneEditorConstructionOptions;
import ICodeEditor = editor.IStandaloneCodeEditor;
import { ConnectorRegistry } from "../../connectors/connector-registry.service";
import { EMPTY, finalize, from, map, Observable, of, Subscription, switchMap } from "rxjs";
import { AppMessagesService, summarizeError } from "../../../../service/app-messages.service";
import { FolderDeletions } from "../delete-object/folder-deletions.service";
import { storageRef } from "../../common/connection-scope";
import { AnalyticsService } from '../../../../service/analytics.service';
import { canEditShown, editDenial } from '../file-viewer/viewer-request';
import { LeaveGuard, ViewerHost, ViewerSave, ViewState } from '../file-viewer/viewer-host';
import { FileDownloaderService } from '../file-downloader/file-downloader.service';
import { decodeHead, readHead } from '../../common/read-head';
import { getFileNameFromPath } from '../../common/key-path';
import { formatBytes } from '../../common/format-bytes';
import { looksBinary, looksBinaryText, SNIFF_BYTES } from '../../common/content-sniff';
import { KeyValueStorage } from '../../../../service/runtime/key-value-storage';
import { LayoutService } from '../../../../layout/service/app.layout.service';
import { ColorSchemeService, monacoTheme } from '../../../../service/color-scheme.service';
import { MonacoGlobal, monacoGlobal } from '../../../../utils/monaco-global';
import { canFormat, editorLanguage, PLAIN_TEXT, tableFormatOf, wrapsByDefault } from './editor-language';
import { formatXml, xmlErrorLine, xmlParseError, XmlFormatResult } from './xml-format';
import { TextEditorChanges } from './text-editor-changes.service';
import { desktopApp } from '../../../../service/target';
import { decodeText, DecodedText, encodeText, encodingLabel } from '../../common/text-encoding';
import { failureStatus, WriteConflict } from '../../service/dto/stored-file';
import { asBlobPart } from '../../common/read-to-blob';
import { MarkdownPreviewComponent } from './markdown-preview/markdown-preview.component';
import { TableFormat } from './csv-table/delimited-text';
import { browserReadBlocked } from '../../common/cors-remedy/browser-read-blocked';
import { TEXT_GUARD_BYTES } from './text-guard';

/** How much of a file over the guard is read, from its start, when the user asks to see it. */
export const PARTIAL_READ_BYTES = 1024 * 1024;

interface TextEditorData {
    event: ObjectViewEvent
}

/** What a read produced. A partial head carries no encoding: it is shown, never saved. */
interface LoadedText {
    text: string;
    encoding?: Omit<DecodedText, 'text'>;
    etag?: string;
    /** Tested on the bytes: once Windows-1252 has decoded them no character is invalid, and
     *  `looksBinaryText` would see only the NULs. */
    binary?: boolean;
}

/** The user's own wrap choice, per Monaco language: `{ markdown: false, json: true }`. */
export const WRAP_PREFERENCE_KEY = 'text_editor_wrap';

/** Markdown can show rendered and XML formatted; every file can show as source. */
export type EditorMode = 'preview' | 'formatted' | 'table' | 'source';

/** What the user answered "Discard changes to …?" with. */
export type DiscardChoice = 'keep' | 'discard' | 'save';

const xmlFormatterIn = new WeakSet<MonacoGlobal>();

/** Monaco ships no XML formatter. */
function registerXmlFormatter(monaco: MonacoGlobal): void {
    if (xmlFormatterIn.has(monaco)) {
        return;
    }
    xmlFormatterIn.add(monaco);
    monaco.languages.registerDocumentFormattingEditProvider('xml', {
        provideDocumentFormattingEdits: (model, options) => {
            const result = formatXml(model.getValue(), indentOf(options));
            return 'text' in result ? [{ range: model.getFullModelRange(), text: result.text }] : [];
        },
    });
}

function indentOf(options: { insertSpaces: boolean; tabSize: number }): string {
    return options.insertSpaces ? ' '.repeat(options.tabSize) : '\t';
}

function notWellFormed(error: string): string {
    return `This file isn't well-formed XML: ${error}`;
}

const XML_ERROR_MARKER = 'sv-xml-error';

@Component({
    selector: 'app-text-editor',
    templateUrl: './text-editor.component.html',
    styleUrls: ['./text-editor.component.scss'],
    providers: [ConfirmationService],
    changeDetection: ChangeDetectionStrategy.Eager,
    standalone: false
})
export class TextEditorComponent implements LeaveGuard, ViewerSave, ViewState, OnDestroy {
    content: string;
    /** The file is over TEXT_GUARD_BYTES and the user has not yet said what to do with it. */
    awaitingSizeChoice = false;
    /** Only the first PARTIAL_READ_BYTES are shown, so nothing may be saved over the file. */
    partial = false;
    readonly partialSize = formatBytes(PARTIAL_READ_BYTES);
    isEditorReadOnly: boolean = true;
    isContentSavingNow: boolean = false;
    /** Why the last read failed, shown in place of the file's controls. Nothing can be saved
     *  then: there is no file content to save, or none that is current. */
    loadFailed: string | null = null;
    /** The last save was refused because the file changed since it was read. */
    conflict = false;
    /** The last save went through and nothing was typed since. */
    saved = false;
    editorOptions: IStandaloneEditorConstructionOptions = {
        automaticLayout: true,
        minimap: { enabled: false },
        lineNumbersMinChars: 3,
        scrollBeyondLastLine: false,
        scrollbar: {
            horizontal: 'auto',
            vertical: 'auto',
            horizontalHasArrows: false,
            verticalHasArrows: false,
            useShadows: false
        }
    };
    fileViewEvent: ObjectViewEvent;
    /** The Monaco language shown; the type table's, or Monaco's own once the editor is up. */
    language: string;
    /** 'preview' applies to Markdown, 'formatted' to XML, 'table' to CSV and TSV. */
    mode: EditorMode = 'source';
    formattedOptions: IStandaloneEditorConstructionOptions;
    /** Why the Formatted view could not be shown, shown above the raw text. */
    formatFailure: { reason: string; line?: number } | null = null;
    /** The last `content` formatted, with what indent, and what came of it. */
    private formatted: { from: string; indent: string; result: XmlFormatResult } | undefined;
    /** Why the preview failed, shown above the source. */
    previewFailure: string | null = null;
    /** Preview scroll position, kept while in Source or restored by Back. */
    previewScroll = 0;
    /**
     * The text the preview renders. Updated when Preview is shown, not on every keystroke in
     * Source; if it did not change, the preview keeps its render and images.
     */
    previewText: string | undefined;
    /** Set for CSV and TSV files only. */
    readonly tableFormat: TableFormat | undefined;
    /** Taken when Table is shown, as `previewText` is. */
    tableText: string | undefined;

    @ViewChild(MarkdownPreviewComponent) private preview: MarkdownPreviewComponent | undefined;

    private editor: ICodeEditor;
    private formattedEditor: ICodeEditor | undefined;
    /** The Formatted view indents by two spaces here, whatever the file uses. */
    private readonly phone: boolean;
    /** A read has succeeded: there is a file on screen that a save would replace. */
    private loaded = false;
    /**
     * What the editor holds when nothing has been changed. The text as read until Monaco takes
     * it: the wrapper sets its value in a `setTimeout` after the read, and Monaco keeps its own,
     * line-ending-normalised copy, so comparing against the text as read would report a change
     * nobody made. The same string as `content` whenever nothing has changed, so the
     * comparison costs nothing then.
     */
    private baseline: string;
    /** How the file was decoded, so a save writes it back the same way. */
    private encoding: Omit<DecodedText, 'text'> | undefined;
    /** The revision read, sent as If-Match on save. */
    private etag: string | undefined;
    /** The viewer window this editor is shown in. It owns the spinner and the error state. */
    private readonly host = inject(ViewerHost);
    private readonly colorScheme = inject(ColorSchemeService);
    private loading: Subscription;
    /** The start of a file of unknown size that turned out to be over the guard, kept so opening
     *  its first part reads nothing again. */
    private head: Blob;
    private readonly preferences = inject(KeyValueStorage);
    private readonly changes = inject(TextEditorChanges);
    private readonly deletions = inject(FolderDeletions);
    /** The wrap choice the user made for this language, once it is read; undefined is none. */
    private wrapChoice: boolean | undefined;
    /** The user pressed Wrap on this file, which a stored choice read later must not undo. */
    private wrapToggled = false;
    /** Answers the open "Discard changes?" prompt. */
    private answerDiscard: ((choice: DiscardChoice) => void) | null = null;
    /** Ctrl/Cmd+S, bound to this editor alone and dropped with it. */
    private saveKey: { dispose(): void } | undefined;

    constructor(private dynamicDialogConfig: DynamicDialogConfig<TextEditorData>,
                private storage: ConnectorRegistry,
                private confirmationService: ConfirmationService,
                private appMessagesService: AppMessagesService,
                private analyticsService: AnalyticsService,
                private downloader: FileDownloaderService,
                private dialogRef: DynamicDialogRef,
                private zone: NgZone,
                layout: LayoutService) {
        this.fileViewEvent = this.dynamicDialogConfig.data.event;
        this.awaitingSizeChoice = this.fileViewEvent.size > TEXT_GUARD_BYTES;
        this.isEditorReadOnly = !dynamicDialogConfig.data.event.edit || !this.canAllowEdit;
        this.language = editorLanguage(this.fileViewEvent.extension, this.fileViewEvent.name);
        this.editorOptions.language = this.language;
        this.tableFormat = tableFormatOf(this.fileViewEvent.extension, this.fileViewEvent.name);
        // Markdown opens in Preview, XML Formatted and CSV as a table, unless the user chose Edit.
        this.mode = this.fileViewEvent.edit ? 'source' : this.isMarkdown ? 'preview' : this.isXml ? 'formatted'
            : this.tableFormat ? 'table' : 'source';
        this.editorOptions.readOnly = this.isEditorReadOnly;
        // `vs-light` is no Monaco theme: it fell back to `vs` and ignored the dark scheme.
        this.editorOptions.theme = monacoTheme(this.colorScheme.dark);
        this.formattedOptions = { ...this.editorOptions, language: 'xml', readOnly: true };
        if (this.isXml) {
            // Monaco draws markers in an editable editor only; a broken file opens read-only.
            this.editorOptions.renderValidationDecorations = 'on';
        }
        this.phone = layout.isPhone;
        void this.readWrapChoice();
        // Over the guard nothing is read until the user says so; the window's spinner stays down.
        if (this.awaitingSizeChoice) {
            return;
        }
        this.loadContent();
    }

    /** Closing the window, or moving to another file, cancels a read still under way. */
    ngOnDestroy(): void {
        this.loading?.unsubscribe();
        this.saveKey?.dispose();
    }

    get fileName(): string {
        return this.fileViewEvent.name ?? getFileNameFromPath(this.fileViewEvent.key);
    }

    get fileSize(): string {
        const size = this.fileViewEvent.size;
        return size === undefined ? `more than ${formatBytes(TEXT_GUARD_BYTES)}` : formatBytes(size);
    }

    /** Never editable: saving would replace the whole file with its first part. */
    openPartial(): void {
        this.awaitingSizeChoice = false;
        this.partial = true;
        this.isEditorReadOnly = true;
        this.editorOptions = { ...this.editorOptions, readOnly: true };
        this.loadContent();
    }

    downloadInstead(): void {
        this.downloader.download({
            storageDescriptor: this.fileViewEvent.storageDescriptor,
            key: this.fileViewEvent.key,
            name: this.fileName,
            size: this.fileViewEvent.size,
        });
        this.dialogRef.close();
    }

    onEditorInit(editor: ICodeEditor) {
        this.editor = editor;
        this.colorScheme.applyToMonaco();
        // The wrapper reads the options when it creates the editor, and an in-place change after that
        // reaches Monaco only through updateOptions, so the current values are applied here.
        editor.updateOptions({ wordWrap: this.editorOptions.wordWrap, readOnly: this.editorOptions.readOnly });
        if (this.loaded) {
            // The read won the race: the wrapper set Monaco's value before any listener was there,
            // so no flush will say what Monaco made of it.
            this.baseline = this.content = editor.getValue();
        }
        editor.onDidChangeModelContent(event => {
            if (event.isFlush) {
                // A whole new value, which only the wrapper sets: what was read, as Monaco holds it.
                // The wrapper's own listener, added before this one, has already put it in `content`.
                this.baseline = this.content;
                this.markBrokenLine();
                if (this.formatting && !this.phone && this.formatted?.indent !== this.indentUnit()) {
                    // Formatted before Monaco had the text to detect its indent from.
                    this.zone.run(() => this.showFormatted());
                }
            } else {
                this.saved = false;
                if (this.formatFailure) {
                    // The text the failure was about is gone, and so is the reason to hold Format back.
                    this.zone.run(() => this.clearFormatFailure());
                }
            }
        });
        const monaco = monacoGlobal();
        if (!monaco) {
            return;
        }
        // The table knows the common names; Monaco's registry answers the rest (`.proto`, `.pl`).
        if (this.language === PLAIN_TEXT) {
            this.language = editorLanguage(this.fileViewEvent.extension, this.fileViewEvent.name,
                monaco.languages.getLanguages());
            if (this.language !== PLAIN_TEXT) {
                // The wrap choice is kept per language, and this is a different one.
                void this.readWrapChoice();
            }
            if (this.isXml) {
                editor.updateOptions({ renderValidationDecorations: 'on' });
            }
        }
        const model = editor.getModel();
        if (model && model.getLanguageId() !== this.language) {
            monaco.editor.setModelLanguage(model, this.language);
        }
        if (this.isXml) {
            registerXmlFormatter(monaco);
            this.markBrokenLine();
        }
        // Monaco answers the key before the browser does, so Ctrl+S never opens "Save page as".
        // An action, not `addCommand`: that binds the key in every Monaco editor on the page
        // (the log viewer's SQL console too) and is never removed, so a closed editor saved on it.
        this.saveKey = editor.addAction({
            id: 'sv.text-editor.save',
            label: 'Save',
            keybindings: [monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS],
            run: () => this.zone.run(() => this.saveShortcut()),
        });
    }

    get isMarkdown(): boolean {
        return this.language === 'markdown';
    }

    /** The rendered file is shown and Monaco is hidden. */
    get previewing(): boolean {
        return this.isMarkdown && this.mode === 'preview';
    }

    showPreview(): void {
        // After a failure, retry only if the text is unchanged. Changed text reaches the preview
        // as a new input and renders by itself; retrying here would render the old text first.
        const retry = this.previewFailure !== null && this.previewText === this.content;
        this.previewFailure = null;
        this.mode = 'preview';
        this.previewText = this.content;
        if (retry) {
            void this.preview?.render();
        }
        // After it is visible again; a hidden element cannot be scrolled.
        setTimeout(() => this.preview?.restoreScroll(this.previewScroll));
    }

    /** Shows the source, with the reason the preview failed. */
    previewFailed(reason: string): void {
        this.previewFailure = reason;
        this.mode = 'source';
    }

    get tableShown(): boolean {
        return this.mode === 'table';
    }

    /** Unsaved edits included. */
    showTable(): void {
        this.mode = 'table';
        this.tableText = this.content;
    }

    get isXml(): boolean {
        return this.language === 'xml';
    }

    get formatting(): boolean {
        return this.mode === 'formatted';
    }

    get sourceShown(): boolean {
        return this.mode === 'source';
    }

    get formattedText(): string | undefined {
        const result = this.formatted?.result;
        return result && 'text' in result ? result.text : undefined;
    }

    /** Formats the text as it is now, unsaved edits included; what cannot be formatted stays raw. */
    showFormatted(): void {
        if (this.content === undefined) {
            this.mode = 'formatted';
            return;
        }
        if (this.partial) {
            this.formatFailure = { reason: `Only the first ${this.partialSize} of this file is shown, so it can't be formatted.` };
            this.mode = 'source';
            return;
        }
        const indent = this.phone ? '  ' : this.indentUnit();
        if (this.formatted?.from !== this.content || this.formatted.indent !== indent) {
            this.formatted = { from: this.content, indent, result: formatXml(this.content, indent) };
            const text = this.formattedText;
            if (text !== undefined) {
                // The raw file's one long line says nothing about the lines formatting makes of it.
                this.setFormattedWrap(this.wrapDefault(text));
            }
        }
        const result = this.formatted.result;
        if ('error' in result) {
            this.showBroken(result.error);
            return;
        }
        this.clearFormatFailure();
        this.mode = 'formatted';
    }

    /** Formatted and Format can do nothing for the text on screen until it is edited. */
    get formatBlocked(): boolean {
        return this.isXml && (this.partial || this.formatFailure !== null);
    }

    /** Raw, with the reason in the banner and the line the parser named marked. */
    private showBroken(error: string): void {
        this.formatFailure = { reason: notWellFormed(error), line: xmlErrorLine(error) };
        this.mode = 'source';
        this.markBrokenLine();
    }

    private clearFormatFailure(): void {
        if (this.formatFailure) {
            this.formatFailure = null;
            this.markBrokenLine();
        }
    }

    /** Puts the editor's caret on the line the parser named. */
    goToBrokenLine(): void {
        const line = this.formatFailure?.line;
        if (!this.editor || line === undefined) {
            return;
        }
        this.showSource();
        this.editor.setPosition({ lineNumber: line, column: 1 });
        this.editor.revealLineInCenter(line);
    }

    /**
     * Underlines the line the parser named, or clears the mark. Called again when the editor
     * starts and when the wrapper sets its value, since the text may not be in Monaco yet.
     */
    private markBrokenLine(): void {
        const monaco = monacoGlobal();
        if (!this.isXml || !monaco?.editor?.setModelMarkers) {
            return;
        }
        const model = this.editor?.getModel();
        if (!model) {
            return;
        }
        const line = this.formatFailure?.line;
        const markers = line !== undefined && line <= model.getLineCount() ? [{
            severity: monaco.MarkerSeverity.Error,
            message: this.formatFailure.reason,
            startLineNumber: line,
            startColumn: 1,
            endLineNumber: line,
            endColumn: model.getLineMaxColumn(line),
        }] : [];
        monaco.editor.setModelMarkers(model, XML_ERROR_MARKER, markers);
    }

    onFormattedEditorInit(editor: ICodeEditor): void {
        this.formattedEditor = editor;
        this.colorScheme.applyToMonaco();
        editor.updateOptions({ wordWrap: this.formattedOptions.wordWrap });
        // Removed with the formatted text when a later format fails.
        editor.onDidDispose(() => {
            if (this.formattedEditor === editor) {
                this.formattedEditor = undefined;
            }
        });
    }

    /** As Monaco detected it in the file. */
    private indentUnit(): string {
        const options = this.editor?.getModel()?.getOptions();
        return options ? indentOf(options) : '    ';
    }

    /** The preview scroll position, for Back to restore. */
    viewState(): number | undefined {
        return this.previewing ? this.preview?.scrollTop : undefined;
    }

    restoreViewState(state: unknown): void {
        this.previewScroll = typeof state === 'number' ? state : 0;
    }

    /** Monaco was hidden, not destroyed, so its undo history and cursor are kept. */
    showSource(): void {
        if (this.previewing && this.preview) {
            this.previewScroll = this.preview.scrollTop;
        }
        this.mode = 'source';
        // After it is visible again; a hidden editor cannot take focus.
        setTimeout(() => this.editor?.focus());
    }

    /** Opens a linked file in the window, which asks about unsaved changes first, as Next does. */
    openLinked(id: string): void {
        this.host.openLinked(id);
    }

    /**
     * Ctrl/Cmd+S passed on by the viewer window (`ViewerSave`) when Monaco did not take it. Monaco
     * only sees the key while focused, so in Preview this saves, and the browser's "Save page as"
     * never opens.
     */
    onSaveKey(): boolean {
        if (this.sourceShown) {
            return false;
        }
        this.saveShortcut();
        return true;
    }

    /** Only where Monaco has a formatter: elsewhere the action does nothing at all. */
    get canFormat(): boolean {
        return canFormat(this.language);
    }

    /** Read-only, the format shows until Allow edit, which keeps it as an unsaved change. */
    beautify() {
        if (!this.editor || !this.canFormat) {
            return;
        }
        const value = this.editor.getValue();
        const xmlError = this.isXml && value.trim() !== '' ? xmlParseError(value) : null;
        if (xmlError) {
            this.showBroken(xmlError);
            return;
        }
        if (this.isEditorReadOnly) {
            this.editor.updateOptions({ readOnly: false })
        }
        void this.editor.getAction('editor.action.formatDocument').run().finally(() => {
            if (this.isEditorReadOnly) {
                this.editor.updateOptions({ readOnly: true })
            }
        });
    }

    /** Wrap in the view shown. */
    get wrap(): boolean {
        return (this.formatting ? this.formattedOptions : this.editorOptions).wordWrap === 'on';
    }

    /** The choice is the user's, so it holds in both views. */
    toggleWrap(): void {
        const wrap = !this.wrap;
        this.setWrap(wrap);
        this.setFormattedWrap(wrap);
        this.wrapChoice = wrap;
        this.wrapToggled = true;
        void this.saveWrapChoice(wrap);
    }

    copy(): void {
        const text = (this.formatting ? this.formattedText : this.editor?.getValue()) ?? this.content ?? '';
        navigator.clipboard.writeText(text).then(
            () => this.appMessagesService.showSuccess('Copied to the clipboard'),
            () => this.appMessagesService.showWarn("Couldn't copy to the clipboard"));
    }

    download(): void {
        this.downloader.download({
            storageDescriptor: this.fileViewEvent.storageDescriptor,
            key: this.fileViewEvent.key,
            name: this.fileName,
            size: this.fileViewEvent.size,
        });
    }

    /** Editable, with text that differs from what was loaded or last saved. */
    get hasUnsavedChanges(): boolean {
        return !this.isEditorReadOnly && this.content !== this.baseline;
    }

    /** The encoding the file was read in, for the status line; empty for a partial head. */
    get encodingName(): string {
        return this.encoding ? encodingLabel(this.encoding.encoding, this.encoding.bom) : '';
    }

    /** Shown over a 0-byte file, until the user types into it. */
    get isEmpty(): boolean {
        return this.content === '' && !this.awaitingSizeChoice;
    }

    @HostListener('window:beforeunload', ['$event'])
    onBeforeUnload(event: BeforeUnloadEvent): void {
        // Electron cancels an unload held this way without a word, which would leave the
        // desktop window refusing to close or to restart for an update.
        if (this.hasUnsavedChanges && !desktopApp()) {
            event.preventDefault();
            event.returnValue = '';
        }
    }

    /** One of the prompt's three buttons. */
    answer(choice: DiscardChoice): void {
        const answer = this.answerDiscard;
        this.answerDiscard = null;
        this.confirmationService.close();
        answer?.(choice);
    }

    get canAllowEdit(): boolean {
        if (this.partial || this.awaitingSizeChoice || this.loadFailed) { return false; }
        return canEditShown(this.fileViewEvent);
    }

    /** A place read-only by what it is says so on the window's chip, so only a partial read,
     *  which the reader can do something about, raises the banner there. */
    get showsDenyBanner(): boolean {
        return this.partial || !this.fileViewEvent?.readOnlyPlace;
    }

    /** Why the editor cannot be unlocked; empty when the level withholds nothing. */
    get denyReason(): string {
        if (this.partial) {
            return `Showing only the first ${this.partialSize} of ${this.fileSize}, so it can't be edited here.`
                + ' Download the file to see all of it.';
        }
        return editDenial(this.fileViewEvent);
    }

    allowEdit() {
        if (!this.canAllowEdit) {
            return;
        }
        // What a read-only Format did stays, now as a change to save or discard, never dropped.
        // Monaco may not exist yet (Preview shows first); its options apply when it starts.
        this.editorOptions.readOnly = false;
        this.editor?.updateOptions({ readOnly: false });
        this.isEditorReadOnly = false;
        // Edit in Source.
        if (!this.sourceShown) {
            this.showSource();
        }
    }

    /** `after` hears whether the text was written. `overwrite` drops the condition: the user saw
     *  the conflict and chose their own text. */
    save(after?: (saved: boolean) => void, overwrite = false) {
        if (!this.canAllowEdit || !this.loaded || !this.encoding || this.isContentSavingNow) {
            after?.(false);
            return;
        }
        const refusal = this.deletions.refusalInto(storageRef(this.fileViewEvent.storageDescriptor), this.fileViewEvent.key);
        if (refusal) {
            this.appMessagesService.showInfo(refusal);
            after?.(false);
            return;
        }
        const saved = this.content;
        let body: Blob;
        try {
            // In the encoding the file was read in, BOM and all, so an unedited byte stays that byte.
            body = new Blob([asBlobPart(encodeText(saved, this.encoding.encoding, this.encoding.bom))]);
        } catch (error) {
            // A character the file's encoding has no byte for: nothing is written.
            this.appMessagesService.showError(error, 'Save file failed');
            after?.(false);
            return;
        }
        const { storageDescriptor, key, extension, parentId } = this.fileViewEvent;
        this.isContentSavingNow = true;
        this.saved = false;
        this.conflict = false;
        this.host.setLoading(true);
        this.storage.for(storageDescriptor)
            .writeFile(storageDescriptor, key, body, extension, overwrite ? undefined : this.etag)
            // Whatever the outcome: the edits stay in the editor, and the spinner must not stay over them.
            .pipe(finalize(() => {
                this.isContentSavingNow = false;
                this.host.setLoading(false);
            }))
            .subscribe({
                next: written => {
                    this.analyticsService.trackTextFileSaved(storageDescriptor.connector);
                    // Where the write reports no revision, later saves from here go unconditional.
                    this.etag = written?.etag;
                    this.baseline = saved;
                    // The bytes sent, where the write reports no size: the file is exactly those.
                    const item = this.fileViewEvent.item;
                    this.changes.saved(storageDescriptor, key, parentId, item && {
                        ...item, size: written?.size ?? body.size,
                        lastModified: written?.lastModified ?? new Date().toISOString(),
                    });
                    // Typed while the write was in flight: those keystrokes are not saved, so stay.
                    this.saved = this.content === saved;
                    after?.(this.saved);
                },
                error: error => {
                    after?.(false);
                    if (error instanceof WriteConflict) {
                        this.conflict = true;
                        return;
                    }
                    this.appMessagesService.showError(error, 'Save file failed');
                },
            });
    }

    /** The conflict's Reload: the banner already said the edits here go. */
    reloadTheirs() {
        this.conflict = false;
        this.loadContent();
    }

    /** The conflict's Overwrite. */
    overwrite() {
        this.save(undefined, true);
    }

    private saveShortcut(): void {
        if (this.hasUnsavedChanges && !this.isContentSavingNow) {
            this.save();
        }
    }

    reload() {
        if (!this.hasUnsavedChanges) {
            this.loadContent();
            return;
        }
        void this.askToDiscard().then(choice => {
            if (choice === 'discard') {
                this.loadContent();
            } else if (choice === 'save') {
                this.save(saved => { if (saved) { this.loadContent(); } });
            }
        });
    }

    loadContent() {
        this.host.setLoading(true);
        this.loading?.unsubscribe();
        this.loading = this.read().subscribe({
            next: loaded => {
                this.loadFailed = null;
                this.conflict = false;
                this.saved = false;
                this.encoding = loaded.encoding;
                this.etag = loaded.etag;
                if (this.fileViewEvent.checkLoaded && (loaded.binary ?? looksBinaryText(loaded.text))) {
                    this.lock("This file isn't text, so it can't be edited here");
                } else if (loaded.encoding && !loaded.encoding.lossless) {
                    this.lock(`This file isn't valid ${this.encodingName} text, so saving it here would change it`);
                }
                this.loaded = true;
                this.content = loaded.text;
                if (this.previewing) {
                    this.previewText = loaded.text;
                }
                if (this.tableShown) {
                    this.tableText = loaded.text;
                }
                // Formatted was shown, or asked for and refused: try it on what was read.
                if (this.mode === 'formatted' || this.formatFailure) {
                    this.showFormatted();
                }
                this.baseline = loaded.text;
                this.host.setLoading(false);
                this.applyWrapDefault(loaded.text);
            },
            error: error => {
                // Never an empty file: Save would then recreate one that was deleted meanwhile.
                const reason = failureStatus(error) === 404
                    ? 'This file no longer exists'
                    : summarizeError(error, 'Failed to load content');
                this.loadFailed = reason;
                this.lock();
                if (!this.loaded) {
                    // Nothing was ever shown: the window's error state, which offers Download.
                    const blocked = browserReadBlocked(error);
                    if (blocked) {
                        this.host.fail(reason, { blocked });
                    } else {
                        this.host.fail(reason);
                    }
                } else {
                    // A reload: what is on screen stays, read-only, under the reason.
                    this.host.setLoading(false);
                }
            },
        });
    }

    private applyWrapDefault(content: string): void {
        this.setWrap(this.wrapDefault(content));
        const text = this.formattedText;
        if (text !== undefined) {
            this.setFormattedWrap(this.wrapDefault(text));
        }
    }

    private wrapDefault(text: string): boolean {
        return this.wrapChoice ?? wrapsByDefault(this.fileViewEvent.extension, this.fileName, text);
    }

    // Both mutate, not replace, the options: a new options object makes the wrapper rebuild the editor.
    private setWrap(wrap: boolean): void {
        this.editorOptions.wordWrap = wrap ? 'on' : 'off';
        this.editor?.updateOptions({ wordWrap: this.editorOptions.wordWrap });
    }

    private setFormattedWrap(wrap: boolean): void {
        this.formattedOptions.wordWrap = wrap ? 'on' : 'off';
        this.formattedEditor?.updateOptions({ wordWrap: this.formattedOptions.wordWrap });
    }

    /** Applies the choice stored for the current language, or the file's default where none is. */
    private async readWrapChoice(): Promise<void> {
        const language = this.language;
        let choice: unknown;
        try {
            choice = (await this.preferences.get<Record<string, boolean>>(WRAP_PREFERENCE_KEY))?.[language];
        } catch {
            // No stored choice: the file's own default stands.
        }
        // A read for a language since replaced, or one the user has already overruled, says nothing.
        if (language !== this.language || this.wrapToggled) {
            return;
        }
        this.wrapChoice = typeof choice === 'boolean' ? choice : undefined;
        if (this.content !== undefined) {
            this.zone.run(() => this.applyWrapDefault(this.content));
        }
    }

    private async saveWrapChoice(wrap: boolean): Promise<void> {
        try {
            const stored = await this.preferences.get<Record<string, boolean>>(WRAP_PREFERENCE_KEY);
            const choices = stored && typeof stored === 'object' ? stored : {};
            await this.preferences.set(WRAP_PREFERENCE_KEY, { ...choices, [this.language]: wrap });
        } catch {
            // Kept for this file only.
        }
    }

    /** Whatever the event asked for, a file locked here is shown and never saved: one that
     *  loaded as binary (the window cannot always read its head first — no ranged read, a web
     *  bucket without CORS), one whose bytes did not decode, one whose read failed. */
    private lock(reason?: string) {
        if (reason) {
            this.fileViewEvent = { ...this.fileViewEvent, readOnlyReason: this.fileViewEvent.readOnlyReason ?? reason };
        }
        this.isEditorReadOnly = true;
        // Mutated, not replaced: a new options object makes the wrapper rebuild the editor.
        this.editorOptions.readOnly = true;
        this.editor?.updateOptions({ readOnly: true });
    }

    /** A partial read is a ranged one, so on web it goes to the bucket rather than through the
     *  backend. */
    private read(): Observable<LoadedText> {
        const { storageDescriptor, key, size } = this.fileViewEvent;
        const connector = this.storage.for(storageDescriptor);
        if (this.partial) {
            const head$ = this.head
                ? of(this.head.slice(0, PARTIAL_READ_BYTES))
                : readHead(connector, storageDescriptor, key, PARTIAL_READ_BYTES, this.zone);
            return head$.pipe(switchMap(head => from(decodeHead(head))), map(text => ({ text })));
        }
        if (size !== undefined) {
            return connector.readFile(storageDescriptor, key).pipe(
                map(({ bytes, etag }) => ({ ...decoded(bytes), etag })));
        }
        // No size to go by — a .gz shown decompressed is far larger than the object — so read
        // no more than the guard allows, and ask if there was more.
        return readHead(connector, storageDescriptor, key, TEXT_GUARD_BYTES + 1, this.zone).pipe(
            switchMap(head => {
                if (head.size <= TEXT_GUARD_BYTES) {
                    return from(head.arrayBuffer()).pipe(map(buffer => decoded(new Uint8Array(buffer))));
                }
                this.head = head;
                this.awaitingSizeChoice = true;
                this.isEditorReadOnly = true;
                this.host.setLoading(false);
                return EMPTY;
            }));
    }

    /** Asked before the window closes or moves to another file; unsaved changes need a yes. */
    canLeave(): Promise<boolean> {
        // By content, not by Monaco's change events: formatting a read-only file or typing a
        // change and undoing it leaves nothing to lose.
        if (!this.hasUnsavedChanges) {
            return Promise.resolve(true);
        }
        return this.askToDiscard().then(choice => {
            if (choice !== 'save') {
                return choice === 'discard';
            }
            // Leaves once the text is written; a failed save keeps the edits and the window.
            return new Promise<boolean>(resolve => this.save(resolve));
        });
    }

    /** "Discard changes to <name>?", answered Keep editing (focused, and on Esc or ×), Discard or Save. */
    private askToDiscard(): Promise<DiscardChoice> {
        return new Promise(resolve => {
            this.answerDiscard = resolve;
            this.confirmationService.confirm({
                header: `Discard changes to ${this.fileName}?`,
                message: 'Your changes have not been saved.',
                // The footer's Keep editing carries the accept class, which is what this focuses.
                defaultFocus: 'accept',
                reject: () => this.answer('keep'),
            });
        });
    }
}

function decoded(bytes: Uint8Array): LoadedText {
    const { text, ...encoding } = decodeText(bytes);
    return { text, encoding, binary: looksBinary(bytes.subarray(0, SNIFF_BYTES)) };
}
