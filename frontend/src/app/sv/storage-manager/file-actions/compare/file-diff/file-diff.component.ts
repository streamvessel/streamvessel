import {
    ChangeDetectionStrategy, ChangeDetectorRef, Component, ElementRef, NgZone, OnDestroy, OnInit, ViewEncapsulation, inject,
} from '@angular/core';
import { DynamicDialogConfig, DynamicDialogRef } from 'primeng/dynamicdialog';
import { Observable, Subscription, forkJoin, of } from 'rxjs';
import type { editor } from 'monaco-editor';
import { ConnectorRegistry } from '../../../connectors/connector-registry.service';
import { ColorSchemeService, monacoTheme } from '../../../../../service/color-scheme.service';
import { MonacoGlobal, monacoGlobal } from '../../../../../utils/monaco-global';
import { formatBytes } from '../../../common/format-bytes';
import { editorLanguage } from '../../text-editor/editor-language';
import { viewerPathLabel } from '../../file-viewer/viewer-request';
import { isTopmostWindow } from '../../file-viewer/viewer-dialogs';
import { ComparePair, CompareSide, swapped } from '../compare-side';
import { SideContent, readSide, shownAs } from '../compare-reader';
import { BytesNote, CompareView, VERDICT_TEXT, compareView, sideNote } from '../compare-verdict';

export interface FileDiffData {
    pair: ComparePair;
    /**
     * Shown inside the viewer's window (its History bar's Compare): the bar names the two sides and
     * swaps them, and Esc is the window's, so the diff draws no header of its own and leaves Esc alone.
     */
    embedded?: boolean;
    /** The layout it opens in: unified where it is narrow (Version history's Changes). */
    layout?: DiffLayout;
}

export type DiffLayout = 'split' | 'unified';

/** The class the compare window's size rules hang on (file-diff.component.scss). */
export const COMPARE_WINDOW_CLASS = 'sv-compare-window';

/** What ngx-monaco-diff-editor takes for each side. */
interface DiffModel {
    code: string;
    language: string;
}

/**
 * The two texts on screen. Their language is not kept here: it is asked of Monaco's registry when
 * the models are made, since before the wrapper has loaded Monaco a type only the registry knows
 * would resolve to plain text.
 */
interface DiffTexts {
    left: string;
    right: string;
}

/**
 * What the wrapper is handed for both sides, once and never again. Each new model it is given
 * rebuilds the editor from the options it started with, inside the Angular zone; the texts are set
 * on the editor here instead (`applyModels`), outside it. Empty, so Monaco answers its first diff
 * without starting a worker (an empty original is its fast path).
 */
const PLACEHOLDER: DiffModel = { code: '', language: 'plaintext' };

/**
 * How long Monaco may spend on one diff before it answers with the coarser one it has (and says
 * so: `quitEarly`, shown as "Diff is approximate"). Monaco's own default; named here because the
 * worker runs it on two files of up to 5 MiB each, and a longer wait would read as a hang.
 */
const DIFF_TIME_LIMIT_MS = 5000;

/** Lines of context kept around each change while unchanged stretches are collapsed. */
const DIFF_CONTEXT_LINES = 3;

/**
 * Below this width the side-by-side layout turns unified by itself (`useInlineViewWhenSpaceIsLimited`).
 * The layout switch hides at the same width (a container query in file-diff.component.scss).
 */
const SIDE_BY_SIDE_MIN_WIDTH = 900;

/** The decoration that repaints a changed hunk blue, after IntelliJ (file-diff.component.scss). */
const CHANGED_LINE = 'sv-diff-changed-line';
/** The stripe beside the difference stepped to. */
const CURRENT_CHANGE = 'sv-diff-current';
/** The solid bar beside each line of a change: `-changed`, `-added` or `-removed`. */
const BAR = 'sv-diff-bar';

type Side = 'original' | 'modified';

/**
 * The line a change starts on, on one side (the right by default): a side with no lines in the
 * change has Monaco place it after its start line.
 */
export function changeLine(change: editor.ILineChange, side: Side = 'modified'): number {
    const start = change[`${side}StartLineNumber`];
    return change[`${side}EndLineNumber`] === 0 ? start + 1 : start;
}

/** The change `line` (on the right) falls in, or -1. */
export function changeAt(changes: readonly editor.ILineChange[], line: number): number {
    return changes.findIndex(change => {
        const start = changeLine(change);
        const end = change.modifiedEndLineNumber === 0 ? start : change.modifiedEndLineNumber;
        return line >= start && line <= end;
    });
}

/** "Difference 2 of 4", or what stands in for it before a step and when there is none. */
export function positionText(changes: number, current: number, bytesNote: BytesNote = null): string {
    if (changes === 0) {
        return bytesNote === 'encoding' ? 'Text identical, encoding differs'
            : bytesNote === 'line-endings' ? 'Text identical, line endings differ' : 'No differences';
    }
    if (current < 0) { return changes === 1 ? '1 difference' : `${changes} differences`; }
    return `Difference ${current + 1} of ${changes}`;
}

/** Whether a change has lines on both sides: a changed hunk, blue, rather than an added or removed one. */
function isChanged(change: editor.ILineChange): boolean {
    return change.originalEndLineNumber > 0 && change.modifiedEndLineNumber > 0;
}

/**
 * The lines of a changed hunk, on one side, that the other side has nothing for: lines added (on
 * the right) or removed (on the left) whole inside a hunk that also changes a line. Monaco joins
 * them into the hunk, so they would be painted blue as if edited; they keep Monaco's own added or
 * removed tint instead. A line is whole when an inner change with an empty range on the other side
 * runs from its first column past its end. `maxColumn` is the side's `getLineMaxColumn`.
 */
export function wholeLinesOnOneSide(
    change: editor.ILineChange, side: Side, maxColumn: (line: number) => number,
): Set<number> {
    const lines = new Set<number>();
    const other = side === 'original' ? 'modified' : 'original';
    for (const inner of change.charChanges ?? []) {
        const otherEmpty = inner[`${other}StartLineNumber`] === inner[`${other}EndLineNumber`]
            && inner[`${other}StartColumn`] === inner[`${other}EndColumn`];
        if (!otherEmpty) { continue; }
        const startLine = inner[`${side}StartLineNumber`];
        const startColumn = inner[`${side}StartColumn`];
        const endLine = inner[`${side}EndLineNumber`];
        const endColumn = inner[`${side}EndColumn`];
        for (let line = startColumn === 1 ? startLine : startLine + 1; line <= endLine; line++) {
            const last = maxColumn(line);
            if (line < endLine || (last > 1 && endColumn >= last)) { lines.add(line); }
        }
    }
    return lines;
}

/** A side's notes are worth re-reading: one the browser refused, or one whose read failed. */
function readAgain(side: SideContent | null): boolean {
    return !side || side.kind === 'blocked' || side.kind === 'failed';
}

/**
 * Two files side by side in Monaco's diff editor, read-only, styled after IntelliJ's (D9 of the
 * bucket versioning design). Each side is read through its own connector, whole and under the
 * editor's guard, outside the Angular zone; Monaco runs the diff in its editor worker
 * (`service/monaco-workers/`), and the editor's models are set outside the zone too, so the
 * worker's replies cost no change detection pass. Two sides that are not both text show the card
 * instead, and a side the browser refused to read shows the CORS remedy.
 */
@Component({
    selector: 'app-file-diff',
    templateUrl: './file-diff.component.html',
    styleUrls: ['./file-diff.component.scss'],
    changeDetection: ChangeDetectionStrategy.Eager,
    encapsulation: ViewEncapsulation.None,
    standalone: false,
})
export class FileDiffComponent implements OnInit, OnDestroy {
    private readonly config = inject<DynamicDialogConfig<FileDiffData>>(DynamicDialogConfig);
    private readonly ref = inject(DynamicDialogRef);
    private readonly connectors = inject(ConnectorRegistry);
    private readonly zone = inject(NgZone);
    private readonly cdr = inject(ChangeDetectorRef);
    private readonly colorScheme = inject(ColorSchemeService);
    private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);

    pair: ComparePair = this.config.data.pair;
    readonly embedded = !!this.config.data.embedded;
    left: SideContent | null = null;
    right: SideContent | null = null;
    view: CompareView | null = null;
    loading = true;

    layout: DiffLayout = this.config.data.layout ?? 'split';
    /** Off: every difference shows, as a comparison should until asked otherwise. */
    ignoreWhitespace = false;
    /** On: long equal stretches fold to "n hidden lines", as IntelliJ opens. */
    collapseUnchanged = true;
    readonly layouts = [
        { label: 'Side by side', value: 'split' as DiffLayout },
        { label: 'Unified', value: 'unified' as DiffLayout },
    ];
    readonly approximateReason = 'The files differ too much to compare line by line in time, '
        + 'so some changes are shown as larger blocks.';

    /** The diff Monaco reported last; empty until it has. */
    changes: editor.ILineChange[] = [];
    /** The difference stepped to, or -1 before any step. */
    current = -1;
    /** Monaco has reported a diff for the current models and options. */
    diffReady = false;
    /** Monaco gave up early (`DIFF_TIME_LIMIT_MS`) and showed a coarser diff. */
    approximate = false;

    readonly placeholder = PLACEHOLDER;
    /**
     * Read by the wrapper when it makes the editor, and changed in place with every toolbar choice
     * besides `updateOptions`, so an editor made again (the card turning into a diff) keeps them.
     */
    readonly options: editor.IDiffEditorConstructionOptions & { theme: string } = {
        readOnly: true,
        originalEditable: false,
        renderSideBySide: this.layout === 'split',
        useInlineViewWhenSpaceIsLimited: true,
        renderSideBySideInlineBreakpoint: SIDE_BY_SIDE_MIN_WIDTH,
        ignoreTrimWhitespace: this.ignoreWhitespace,
        hideUnchangedRegions: { enabled: this.collapseUnchanged, contextLineCount: DIFF_CONTEXT_LINES },
        diffAlgorithm: 'advanced',
        // No revert arrows: a write to a live file needs its own confirmation, which this has not.
        renderMarginRevertIcon: false,
        renderOverviewRuler: true,
        enableSplitViewResizing: true,
        maxComputationTime: DIFF_TIME_LIMIT_MS,
        automaticLayout: true,
        minimap: { enabled: false },
        scrollBeyondLastLine: false,
        theme: monacoTheme(this.colorScheme.dark),
    };

    private diffEditor: editor.IStandaloneDiffEditor | undefined;
    private texts: DiffTexts | null = null;
    private models: editor.ITextModel[] = [];
    /** The lines of every change, painted once per diff (`paintLines`), one collection per side. */
    private lineDecorations: editor.IEditorDecorationsCollection[] = [];
    /** The difference stepped to, painted alone on each step (`paintCurrent`). */
    private currentDecorations: editor.IEditorDecorationsCollection[] = [];
    private reading: Subscription | undefined;
    private listeners: Array<{ dispose(): void }> = [];
    /** The first difference has been stepped to for the texts on screen. */
    private jumped = false;
    private readonly onDocumentKeydown = (event: KeyboardEvent) => this.onKeydown(event);

    ngOnInit(): void {
        this.read();
        // On the document and outside the zone, as the viewer's keys are: focus may be on the page
        // itself, and each key that is not one of these must not cost a change detection pass.
        this.zone.runOutsideAngular(() => document.addEventListener('keydown', this.onDocumentKeydown));
    }

    ngOnDestroy(): void {
        document.removeEventListener('keydown', this.onDocumentKeydown);
        this.reading?.unsubscribe();
        this.disposeListeners();
        [...this.lineDecorations, ...this.currentDecorations].forEach(collection => collection.clear());
        try {
            this.diffEditor?.setModel(null);
        } catch {
            // The wrapper disposed the editor first.
        }
        this.disposeModels();
    }

    // ── what the template reads ──────────────────────────────────────────────────

    get leftPath(): string { return this.pathOf(this.pair.left); }
    get rightPath(): string { return this.pathOf(this.pair.right); }

    get position(): string {
        if (!this.diffReady) { return 'Comparing…'; }
        return positionText(this.changes.length, this.current, this.view?.kind === 'diff' ? this.view.bytesNote : null);
    }

    get verdict(): string {
        return this.view?.kind === 'card' ? VERDICT_TEXT[this.view.verdict] : '';
    }

    noteOf(side: SideContent | null): string {
        return side ? sideNote(side) : '';
    }

    sizeOf(side: CompareSide): string {
        return side.item.size === undefined ? '' : formatBytes(side.item.size);
    }

    blockedOf(side: SideContent | null): SideContent & { kind: 'blocked' } | undefined {
        return side?.kind === 'blocked' ? side : undefined;
    }

    // ── actions ─────────────────────────────────────────────────────────────────

    close(): void {
        this.ref.close();
    }

    /** Only once both sides are read: a read still under way answers for the sides as they were. */
    swap(): void {
        if (this.loading || !this.view) { return; }
        this.pair = swapped(this.pair);
        [this.left, this.right] = [this.right, this.left];
        const view = this.view;
        const monaco = monacoGlobal();
        const diffEditor = this.diffEditor;
        if (view.kind !== 'diff' || !this.texts || this.models.length !== 2 || !monaco || !diffEditor) {
            this.show();
            return;
        }
        // The same two texts the other way round: the models change sides rather than being made
        // again, and both take the new right side's language.
        this.view = { ...view, left: view.right, right: view.left };
        const language = this.languageOf(this.pair.right, monaco);
        this.texts = { left: this.texts.right, right: this.texts.left };
        this.resetDiff();
        const [original, modified] = this.models;
        this.zone.runOutsideAngular(() => {
            this.models.forEach(model => monaco.editor.setModelLanguage(model, language));
            this.models = [modified, original];
            diffEditor.setModel({ original: modified, modified: original });
        });
        this.cdr.markForCheck();
    }

    /** Reads again the sides that failed or were refused, keeping what was read. */
    retry(): void {
        this.read(true);
    }

    next(): void { this.step(1); }

    previous(): void { this.step(-1); }

    setLayout(layout: DiffLayout): void {
        this.layout = layout;
        this.options.renderSideBySide = layout === 'split';
        this.diffEditor?.updateOptions({ renderSideBySide: this.options.renderSideBySide });
    }

    setIgnoreWhitespace(ignore: boolean): void {
        this.ignoreWhitespace = ignore;
        this.options.ignoreTrimWhitespace = ignore;
        this.diffReady = false;
        this.diffEditor?.updateOptions({ ignoreTrimWhitespace: ignore });
    }

    setCollapseUnchanged(collapse: boolean): void {
        this.collapseUnchanged = collapse;
        this.options.hideUnchangedRegions = { enabled: collapse, contextLineCount: DIFF_CONTEXT_LINES };
        this.diffEditor?.updateOptions({ hideUnchangedRegions: this.options.hideUnchangedRegions });
    }

    /** The wrapper's editor, once Monaco has loaded and made it (again, after a card). */
    onDiffEditorInit(diffEditor: editor.IStandaloneDiffEditor): void {
        this.disposeListeners();
        this.diffEditor = diffEditor;
        this.colorScheme.applyToMonaco();
        // Monaco's events arrive outside the zone and stay there: what they change on the page is
        // this window's alone, which `redraw` checks without a pass of the whole app.
        this.zone.runOutsideAngular(() => {
            this.listeners = [
                diffEditor.onDidUpdateDiff(() => {
                    this.diffUpdated();
                    this.redraw();
                }),
                diffEditor.getModifiedEditor().onDidChangeCursorPosition(position => {
                    const at = changeAt(this.changes, position.position.lineNumber);
                    if (at >= 0 && at !== this.current) {
                        this.current = at;
                        this.paintCurrent();
                        this.redraw();
                    }
                }),
            ];
        });
        const sides = [diffEditor.getOriginalEditor(), diffEditor.getModifiedEditor()];
        this.lineDecorations = sides.map(side => side.createDecorationsCollection());
        this.currentDecorations = sides.map(side => side.createDecorationsCollection());
        this.applyModels();
    }

    // ── internals ───────────────────────────────────────────────────────────────

    /**
     * Alt+F5 and Shift+Alt+F5 step through the differences, as VS Code binds them, and Esc closes the
     * window, while it is the topmost one. F7 stays Monaco's own: its accessible diff viewer, the
     * screen reader's way through the changes. A key Monaco took (Esc closing its find box) is
     * left alone.
     */
    private onKeydown(event: KeyboardEvent): void {
        const escape = event.key === 'Escape' && !this.embedded;
        const stepKey = event.key === 'F5' && event.altKey && !event.ctrlKey && !event.metaKey;
        // The key first: every other key typed while the window is open costs nothing more.
        if (!escape && !stepKey) { return; }
        if (event.defaultPrevented || !isTopmostWindow(this.host.nativeElement)) { return; }
        event.preventDefault();
        if (escape) {
            this.zone.run(() => this.close());
            return;
        }
        this.step(event.shiftKey ? -1 : 1);
        this.redraw();
    }

    /**
     * Draws this window after a change made outside the zone (Monaco's events, the document's keys),
     * checking it alone; inside the zone the pass that follows draws it.
     */
    private redraw(): void {
        if (NgZone.isInAngularZone()) {
            this.cdr.markForCheck();
        } else {
            this.cdr.detectChanges();
        }
    }

    private read(onlyFailed = false): void {
        this.reading?.unsubscribe();
        this.loading = true;
        this.view = null;
        const { left, right } = this.pair;
        const side = (content: SideContent | null, at: CompareSide): Observable<SideContent> =>
            !onlyFailed || readAgain(content) ? readSide(this.connectors.for(at.scope), at, this.zone) : of(content);
        const reads = [side(this.left, left), side(this.right, right)];
        this.left = this.right = null;
        this.reading = forkJoin(reads).subscribe(([leftContent, rightContent]) => {
            this.left = leftContent;
            this.right = rightContent;
            this.show();
        });
    }

    /** Decides what to show from what was read, and hands two texts to Monaco. */
    private show(): void {
        const { left, right } = this.pair;
        this.view = compareView(this.left, this.right, { left: this.storedSize(left), right: this.storedSize(right) });
        this.loading = false;
        this.resetDiff();
        if (this.view.kind === 'diff') {
            this.texts = { left: this.view.left, right: this.view.right };
            this.applyModels();
        } else {
            // The card or the remedy replaces the editor, which the wrapper disposes.
            this.texts = null;
            this.disposeListeners();
            this.diffEditor = undefined;
            this.disposeModels();
        }
        this.cdr.markForCheck();
    }

    /**
     * Puts the texts on the editor, outside the zone: Monaco starts its worker and computes the diff
     * from here, and the worker's replies land in the zone they were asked from.
     */
    private applyModels(): void {
        const monaco = monacoGlobal();
        const diffEditor = this.diffEditor;
        const texts = this.texts;
        if (!monaco || !diffEditor || !texts) { return; }
        // Asked here, where Monaco is loaded, so its registry answers the names the table lacks.
        const language = this.languageOf(this.pair.right, monaco);
        this.zone.runOutsideAngular(() => {
            const original = monaco.editor.createModel(texts.left, language);
            const modified = monaco.editor.createModel(texts.right, language);
            diffEditor.setModel({ original, modified });
            this.disposeModels();
            this.models = [original, modified];
        });
    }

    /**
     * One language for both sides: the right side's, the file the reader came for. A side shown
     * through `viewAs` (a lone `.gz`) is named by the file inside it, and Monaco's registry answers
     * the names the type table does not know, as in the editor. Asked only once Monaco is loaded.
     */
    private languageOf(side: CompareSide, monaco: MonacoGlobal): string {
        return editorLanguage(shownAs(this.connectors.for(side.scope), side).extension, side.item.name,
            monaco.languages.getLanguages());
    }

    /** A stored size the card may compare: none for a side shown decompressed through `viewAs`. */
    private storedSize(side: CompareSide): number | undefined {
        return shownAs(this.connectors.for(side.scope), side).storedSize;
    }

    private resetDiff(): void {
        this.changes = [];
        this.current = -1;
        this.diffReady = false;
        this.approximate = false;
        this.jumped = false;
    }

    private diffUpdated(): void {
        const diffEditor = this.diffEditor;
        if (!diffEditor || !this.texts) { return; }
        this.changes = diffEditor.getLineChanges() ?? [];
        // Not in Monaco's published types, but on its widget: whether the worker gave up early.
        const result = (diffEditor as unknown as { getDiffComputationResult?(): { quitEarly?: boolean } | null })
            .getDiffComputationResult?.();
        this.approximate = !!result?.quitEarly;
        this.diffReady = true;
        if (this.current >= this.changes.length) { this.current = -1; }
        // Once per pair of texts: a new option (Ignore whitespace) keeps the reader where they are.
        this.paintLines();
        if (!this.jumped && this.changes.length) {
            this.jumped = true;
            this.goTo(0);
        } else {
            this.paintCurrent();
        }
    }

    private step(delta: 1 | -1): void {
        const count = this.changes.length;
        if (!count) { return; }
        const from = this.current < 0 ? (delta > 0 ? -1 : 0) : this.current;
        this.goTo((from + delta + count) % count);
    }

    private goTo(index: number): void {
        const change = this.changes[index];
        const diffEditor = this.diffEditor;
        if (!change || !diffEditor) { return; }
        this.current = index;
        // Outside the zone: Monaco schedules its render frames from these calls.
        this.zone.runOutsideAngular(() => {
            this.paintCurrent();
            const modifiedEditor = diffEditor.getModifiedEditor();
            const lineCount = modifiedEditor.getModel()?.getLineCount() ?? 1;
            const line = Math.min(changeLine(change), lineCount);
            modifiedEditor.setPosition({ lineNumber: line, column: 1 });
            modifiedEditor.revealLineInCenter(line);
            diffEditor.getOriginalEditor().revealLineInCenter(Math.max(1, changeLine(change, 'original')));
        });
    }

    /**
     * Monaco paints a changed hunk as removed on the left and added on the right; IntelliJ paints it
     * blue on both. A whole-line decoration marks each line of a changed hunk that has a line
     * opposite it (`wholeLinesOnOneSide` leaves the rest green or red), and the stylesheet trades
     * Monaco's tint for the blue on those lines, side by side only (unified shows Monaco's own). Every
     * line of a change gets a solid bar of its colour beside it. Painted once per diff: a run of
     * lines of one kind is one decoration.
     */
    private paintLines(): void {
        const monaco = monacoGlobal();
        const diffEditor = this.diffEditor;
        if (!monaco || !diffEditor || this.lineDecorations.length !== 2) { return; }
        const models = { original: diffEditor.getOriginalEditor().getModel(), modified: diffEditor.getModifiedEditor().getModel() };
        const changed: editor.IModelDecorationOptions = {
            isWholeLine: true, className: CHANGED_LINE, marginClassName: CHANGED_LINE, linesDecorationsClassName: `${BAR}-changed`,
        };
        const sideRuns = (side: Side): editor.IModelDeltaDecoration[] => {
            const oneSided: editor.IModelDecorationOptions = {
                isWholeLine: true, linesDecorationsClassName: `${BAR}-${side === 'original' ? 'removed' : 'added'}`,
            };
            const model = models[side];
            const runs: editor.IModelDeltaDecoration[] = [];
            for (const change of this.changes) {
                const start = change[`${side}StartLineNumber`];
                const end = change[`${side}EndLineNumber`];
                if (end === 0) { continue; }
                const paired = isChanged(change);
                const whole = paired && model
                    ? wholeLinesOnOneSide(change, side, line => model.getLineMaxColumn(line)) : new Set<number>();
                let runStart = start;
                for (let line = start; line <= end; line++) {
                    const blue = paired && !whole.has(line);
                    const nextBlue = line < end && paired && !whole.has(line + 1);
                    if (line === end || nextBlue !== blue) {
                        runs.push({ range: new monaco.Range(runStart, 1, line, 1), options: blue ? changed : oneSided });
                        runStart = line + 1;
                    }
                }
            }
            return runs;
        };
        this.lineDecorations[0].set(sideRuns('original'));
        this.lineDecorations[1].set(sideRuns('modified'));
    }

    /** A wider bar in the primary colour beside the difference stepped to, on both sides. */
    private paintCurrent(): void {
        const monaco = monacoGlobal();
        const change = this.changes[this.current];
        if (!monaco || this.currentDecorations.length !== 2) { return; }
        const stripe = (side: Side): editor.IModelDeltaDecoration[] => !change || change[`${side}EndLineNumber`] === 0 ? [] : [{
            range: new monaco.Range(change[`${side}StartLineNumber`], 1, change[`${side}EndLineNumber`], 1),
            options: { isWholeLine: true, linesDecorationsClassName: CURRENT_CHANGE },
        }];
        this.currentDecorations[0].set(stripe('original'));
        this.currentDecorations[1].set(stripe('modified'));
    }

    private disposeListeners(): void {
        this.listeners.forEach(listener => listener.dispose());
        this.listeners = [];
    }

    private disposeModels(): void {
        this.models.forEach(model => model.dispose());
        this.models = [];
    }

    private pathOf(side: CompareSide): string {
        return viewerPathLabel(side.scope, side.item);
    }
}
