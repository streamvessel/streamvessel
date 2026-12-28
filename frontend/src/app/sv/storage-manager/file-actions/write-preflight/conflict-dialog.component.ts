import { AfterViewInit, ChangeDetectorRef, Component, ElementRef, QueryList, ViewChild, ViewChildren, ChangeDetectionStrategy } from '@angular/core';
import { DynamicDialogConfig, DynamicDialogRef } from 'primeng/dynamicdialog';
import { baseName } from '../../common/file-types';
import { ConflictQuestion } from './conflict-prompt.service';
import { keepBothName } from './keep-both-name';
import { Conflict, ConflictChoice } from './write-plan';

/** How many names the summary lists before "and N more". */
export const LISTED_NAMES = 5;
/** The most conflicts "Choose for each file" draws a row for. */
export const PER_FILE_LIMIT = 200;

/**
 * Skip / Save copies / Replace, one answer for every conflict, each saying in a sentence what
 * happens to which file. "Choose for each file" turns the same list into rows that each take their
 * own answer, all starting on Skip, the answer that writes nothing over anything. Skip is first and
 * has the focus for the same reason: Enter should never be what loses data.
 */
@Component({
    selector: 'app-conflict-dialog',
    templateUrl: './conflict-dialog.component.html',
    styles: [`
        .conflict-names { margin: 0 0 1rem; padding-left: 1.25rem; }
        .conflict-names li { overflow-wrap: anywhere; }
        /* Each answer says what happens to which file, so it is a block, not a one-word button. */
        .answers { display: flex; flex-direction: column; gap: .5rem; margin-bottom: 1rem; }
        .answer { display: flex; flex-direction: column; align-items: flex-start; gap: .2rem; width: 100%;
                  padding: .65rem .9rem; text-align: left; cursor: pointer; font: inherit;
                  color: var(--text-color); background: var(--p-content-background);
                  border: 1px solid var(--surface-border); border-radius: 6px; }
        .answer:hover { border-color: var(--primary-color); background: var(--p-highlight-background); }
        .answer:focus-visible { outline: 2px solid var(--primary-color); outline-offset: 2px; }
        .answer .title { font-weight: 600; color: var(--primary-color); overflow-wrap: anywhere; }
        .answer .detail { font-size: .875rem; color: var(--text-color-secondary); }
        .answer.danger .title { color: var(--p-danger-color); }
        .answer.danger:hover { border-color: var(--p-danger-mark-color); background: var(--p-danger-background); }
        .key { margin: 0 0 .75rem; padding-left: 1.25rem; font-size: .875rem; }
        .set-all { display: flex; align-items: center; gap: .75rem; font-size: .875rem; margin-bottom: .5rem; }
        .set-all ::ng-deep .p-button { padding: 0; }
        .conflict-rows { max-height: min(40vh, 20rem); overflow-y: auto; margin-bottom: 1rem;
                         border-top: 1px solid var(--surface-border); }
        .conflict-row { display: flex; align-items: center; justify-content: space-between; gap: .75rem;
                        padding: .4rem 0; border-bottom: 1px solid var(--surface-border); }
        .conflict-row .name { overflow-wrap: anywhere; min-width: 0; }
        .conflict-row ::ng-deep .p-button { padding: .3rem .6rem; font-size: .8125rem; }
        .conflict-actions { display: flex; flex-wrap: wrap; gap: .5rem; justify-content: flex-end; align-items: center; }
        .conflict-actions .cancel { margin-left: auto; }
        @media (max-width: 480px) {
            .conflict-row { flex-direction: column; align-items: flex-start; gap: .3rem; }
        }
    `],
    changeDetection: ChangeDetectionStrategy.Eager,
    standalone: false,
})
export class ConflictDialogComponent implements AfterViewInit {

    @ViewChildren('answerButton') private answerButtons: QueryList<ElementRef<HTMLElement>>;
    @ViewChild('continueButton', { read: ElementRef }) private continueButton?: ElementRef<HTMLElement>;

    readonly options: { label: string; value: ConflictChoice }[] = [
        { label: 'Skip', value: 'skip' },
        { label: 'Save copy', value: 'keepBoth' },
        { label: 'Replace', value: 'replace' },
    ];
    readonly conflicts: readonly Conflict[];
    readonly total: number | null;
    readonly destination: string;
    /** The three answers for the whole batch, Skip first: it is the one with the focus. */
    readonly answers: readonly Answer[];
    /** Rows for every conflict past this would freeze the tab; one answer for all still works. */
    readonly canChooseEach: boolean;
    /** What Replace does, in the key above the per-file rows. */
    readonly replaceKey: string;
    /** A choice on every row, after "Choose for each file". */
    perFile = false;
    readonly choices = new Map<string, ConflictChoice>();

    constructor(private config: DynamicDialogConfig<ConflictQuestion>, private ref: DynamicDialogRef,
                private changes: ChangeDetectorRef) {
        this.conflicts = config.data.conflicts;
        this.total = config.data.total;
        this.destination = config.data.destination;
        this.answers = answersFor(this.conflicts.length, this.conflicts[0].displayName, this.copyName, !!config.data.keepsVersions);
        this.replaceKey = config.data.keepsVersions
            ? 'the existing file is replaced, and kept in the bucket\'s version history.'
            : 'the existing file is overwritten.';
        this.canChooseEach = this.conflicts.length > 1 && this.conflicts.length <= PER_FILE_LIMIT;
    }

    get single(): boolean {
        return this.conflicts.length === 1;
    }

    get listed(): readonly Conflict[] {
        return this.conflicts.slice(0, LISTED_NAMES);
    }

    get unlisted(): number {
        return Math.max(0, this.conflicts.length - LISTED_NAMES);
    }

    /** What Save as copy calls the first file, as the preflight worked it out from the folder. */
    get copyName(): string {
        const first = this.conflicts[0];
        return first.copyName ?? keepBothName(baseName(first.displayName), new Set([baseName(first.displayName)]));
    }

    ngAfterViewInit(): void {
        this.answerButtons.first?.nativeElement.focus();
    }

    chooseEach(): void {
        this.setAll('skip');
        this.perFile = true;
        this.config.header = 'Choose for each file';
        // The link that was pressed is gone with the view: focus stays in the dialog, on Continue.
        this.changes.detectChanges();
        const host = this.continueButton?.nativeElement;
        (host?.querySelector('button') ?? host)?.focus();
    }

    setAll(choice: ConflictChoice): void {
        this.conflicts.forEach(conflict => this.choices.set(conflict.key, choice));
    }

    chooseForAll(choice: ConflictChoice): void {
        this.setAll(choice);
        this.finish();
    }

    finish(): void {
        this.ref.close(new Map(this.choices));
    }

    cancel(): void {
        this.ref.close();
    }
}

interface Answer {
    choice: ConflictChoice;
    testId: string;
    title: string;
    detail: string;
}

/** Each answer says what happens to which file, for one conflict or for `count` of them. */
function answersFor(count: number, name: string, copy: string, keepsVersions: boolean): readonly Answer[] {
    const one = count === 1;
    return [
        {
            choice: 'skip', testId: 'conflict-skip',
            title: one ? 'Skip this file' : `Skip these ${count} files`,
            detail: one ? `The existing ${name} stays as it is. The new one is left out.`
                : 'The existing files stay as they are. The new ones are left out.',
        },
        {
            choice: 'keepBoth', testId: 'conflict-keep-both',
            title: one ? 'Save a copy' : 'Save copies',
            detail: one ? `The new file is saved as ${copy}. The existing ${name} stays.`
                : `The new files are saved with a number, like ${copy}. The existing files stay.`,
        },
        {
            choice: 'replace', testId: 'conflict-replace',
            title: one ? 'Replace the existing file' : `Replace the ${count} existing files`,
            detail: keepsVersions
                ? one ? `The new file replaces ${name}. This bucket keeps versions, so the old one stays in its version history.`
                    : 'The new files replace the existing ones. This bucket keeps versions, so the old ones stay in its version history.'
                : one ? `The existing ${name} is overwritten with the new one.`
                    : 'The existing files are overwritten with the new ones.',
        },
    ];
}
