import type { MockedObject } from 'vitest';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { FormsModule } from '@angular/forms';
import { NoopAnimationsModule } from '@angular/platform-browser/animations';
import { ButtonModule } from 'primeng/button';
import { SelectButtonModule } from 'primeng/selectbutton';
import { DynamicDialogConfig, DynamicDialogRef } from 'primeng/dynamicdialog';
import { ConflictDialogComponent, PER_FILE_LIMIT } from './conflict-dialog.component';
import { ConflictQuestion } from './conflict-prompt.service';
import { Conflict } from './write-plan';
import { spyObj } from '../../../../../testing/spy-obj';

describe('ConflictDialogComponent', () => {
    let fixture: ComponentFixture<ConflictDialogComponent>;
    let ref: MockedObject<DynamicDialogRef>;
    let config: DynamicDialogConfig<ConflictQuestion>;

    function open(names: string[], total = names.length + 10, conflicts?: Conflict[], keepsVersions = false): HTMLElement {
        ref = spyObj<DynamicDialogRef<any>>('DynamicDialogRef', ['close']);
        const data: ConflictQuestion = {
            conflicts: conflicts ?? names.map(name => ({ key: `docs/${name}`, displayName: name })),
            total,
            destination: 'docs',
            keepsVersions,
        };
        TestBed.configureTestingModule({
            declarations: [ConflictDialogComponent],
            imports: [FormsModule, ButtonModule, SelectButtonModule, NoopAnimationsModule],
            providers: [
                { provide: DynamicDialogConfig, useValue: config = { data, header: 'These files already exist' } },
                { provide: DynamicDialogRef, useValue: ref },
            ],
        });
        fixture = TestBed.createComponent(ConflictDialogComponent);
        fixture.detectChanges();
        return fixture.nativeElement;
    }

    function click(el: HTMLElement, testId: string): void {
        const host = el.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
        (host.querySelector('button') ?? host).click();
        fixture.detectChanges();
    }

    const text = (el: HTMLElement, testId: string) => el.querySelector(`[data-testid="${testId}"]`).textContent.replace(/\s+/g, ' ').trim();
    /** An answer's title and what it does, as "title | detail". */
    const answer = (el: HTMLElement, testId: string) => ['.title', '.detail'].map(part => el.querySelector(`[data-testid="${testId}"] ${part}`).textContent.trim()).join(' | ');

    /** Clicks one option of a row's choice. */
    function pick(el: HTMLElement, name: string, option: string): void {
        const buttons = Array.from(el.querySelectorAll<HTMLElement>(`[data-testid="conflict-row-${name}"] .p-togglebutton`));
        buttons.find(button => button.textContent.trim() === option).click();
        fixture.detectChanges();
    }

    function answers(): Map<string, string> {
        return vi.mocked(ref.close).mock.lastCall[0];
    }

    it('names a lone conflict and says what each answer does to it', () => {
        const el = open(['notes.txt'], 1);

        expect(text(el, 'conflict-summary')).toBe('notes.txt already exists in docs.');
        expect(answer(el, 'conflict-skip')).toBe('Skip this file | The existing notes.txt stays as it is. The new one is left out.');
        expect(answer(el, 'conflict-keep-both')).toBe('Save a copy | The new file is saved as notes (1).txt. The existing notes.txt stays.');
        expect(answer(el, 'conflict-replace')).toBe('Replace the existing file | The existing notes.txt is overwritten with the new one.');
        expect(el.querySelector('[data-testid="conflict-each"]')).toBeNull();
    });

    it('says a replaced file is kept as a version on a bucket that keeps versions', () => {
        const el = open(['notes.txt'], 1, undefined, true);

        expect(answer(el, 'conflict-replace')).toBe('Replace the existing file | The new file replaces notes.txt. '
            + 'This bucket keeps versions, so the old one stays in its version history.');
    });

    // Enter must never be the key that overwrites a file.
    it('focuses Skip, the answer that writes over nothing', () => {
        const el = open(['a.txt', 'b.txt']);

        expect(document.activeElement).toBe(el.querySelector('[data-testid="conflict-skip"]'));
    });

    it('lists the first five names and how many more, and answers for all of them at once', () => {
        const names = ['1', '2', '3', '4', '5', '6', '7'].map(n => `${n}.txt`);
        const el = open(names, 40);

        expect(text(el, 'conflict-summary')).toBe('7 of 40 files already exist in docs:');
        const listed = Array.from(el.querySelectorAll('[data-testid="conflict-names"] li')).map(li => li.textContent.trim());
        expect(listed).toEqual(['1.txt', '2.txt', '3.txt', '4.txt', '5.txt', 'and 2 more']);
        expect(answer(el, 'conflict-skip')).toBe('Skip these 7 files | The existing files stay as they are. The new ones are left out.');
        expect(answer(el, 'conflict-keep-both'))
            .toBe('Save copies | The new files are saved with a number, like 1 (1).txt. The existing files stay.');
        expect(answer(el, 'conflict-replace')).toBe('Replace the 7 existing files | The existing files are overwritten with the new ones.');

        click(el, 'conflict-replace');

        expect(answers().size).toBe(7);
        expect([...answers().values()].every(choice => choice === 'replace')).toBe(true);
    });

    it('turns the list into a choice per file, every one starting on Skip', () => {
        const el = open(['a.txt', 'b.txt', 'c.txt']);
        click(el, 'conflict-each');

        expect(config.header).toBe('Choose for each file');
        expect(el.querySelectorAll('[data-testid^="conflict-row-"]').length).toBe(3);
        expect(el.querySelector('[data-testid="conflict-replace"]')).toBeNull();

        pick(el, 'a.txt', 'Save copy');
        pick(el, 'c.txt', 'Replace');
        click(el, 'conflict-continue');

        expect([...answers()]).toEqual([['docs/a.txt', 'keepBoth'], ['docs/b.txt', 'skip'], ['docs/c.txt', 'replace']]);
    });

    // The preflight knows what the folder holds; the dialog only shows what it was told.
    it('names the copy the preflight worked out, not one guessed from the name', () => {
        const el = open([], 1, [{ key: 'docs/notes.txt', displayName: 'notes.txt', copyName: 'notes (2).txt' }]);

        expect(answer(el, 'conflict-keep-both')).toBe('Save a copy | The new file is saved as notes (2).txt. The existing notes.txt stays.');
    });

    it('keeps the batch count, names each row\'s choice after its file, and focuses Continue', () => {
        const el = open(['a.txt', 'b.txt'], 9);
        click(el, 'conflict-each');

        expect(text(el, 'conflict-summary')).toBe('2 of 9 files already exist in docs. Choose what happens to each.');
        const group = el.querySelector('[data-testid="conflict-row-b.txt"] [aria-labelledby]');
        expect(el.querySelector('#' + group.getAttribute('aria-labelledby')).textContent).toBe('b.txt');
        // The link that was pressed is gone; focus must stay inside the dialog.
        expect(document.activeElement).toBe(el.querySelector('[data-testid="conflict-continue"] button'));
    });

    it('offers no rows past the limit, where drawing them would freeze the tab', () => {
        const el = open(Array.from({ length: PER_FILE_LIMIT + 1 }, (_, i) => `${i}.txt`));

        expect(el.querySelector('[data-testid="conflict-each"]')).toBeNull();
        expect(el.querySelector('[data-testid="conflict-replace"]')).not.toBeNull();
    });

    it('sets every row at once from "Set all to"', async () => {
        const el = open(['a.txt', 'b.txt']);
        click(el, 'conflict-each');

        click(el, 'conflict-set-all-replace');
        // A row's ngModel hands its select button the new value a microtask later, and the select
        // button's own ngModel hands each toggle its state a microtask after that. Until then a
        // click on Skip lands on the Skip the row still shows, and changes nothing.
        for (let pass = 0; pass < 2; pass++) {
            await fixture.whenStable();
            fixture.detectChanges();
        }
        pick(el, 'b.txt', 'Skip');
        click(el, 'conflict-continue');

        expect([...answers()]).toEqual([['docs/a.txt', 'replace'], ['docs/b.txt', 'skip']]);
    });

    it('closes with nothing on Cancel, which writes nothing', () => {
        const el = open(['a.txt', 'b.txt']);
        click(el, 'conflict-each');

        click(el, 'conflict-cancel');

        expect(ref.close).toHaveBeenCalledTimes(1);

        expect(ref.close).toHaveBeenCalledWith();
    });
});
