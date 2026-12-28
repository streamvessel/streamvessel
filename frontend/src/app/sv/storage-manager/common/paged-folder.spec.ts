import { EMPTY, Observable, Subject, of } from 'rxjs';
import { FolderPage } from '../connectors/connector';
import { ExplorerItem } from './explorer-item';
import { FolderPageStep, MAX_EMPTY_PAGES, pagedFolder } from './paged-folder';

function row(name: string): ExplorerItem {
    return { id: `f/${name}`, parentId: 'f/', name, displayPath: `f/${name}`, isFolder: false, extension: '' };
}

/** A folder of `pages`, each answered when the spec flushes it. */
class FakeFolder {
    readonly asked: (string | undefined)[] = [];
    private readonly pending: Subject<FolderPage>[] = [];
    private answered = 0;

    constructor(private readonly pages: FolderPage[]) { }

    fetch = (token?: string): Observable<FolderPage> => {
        this.asked.push(token);
        const answer = new Subject<FolderPage>();
        this.pending.push(answer);
        return answer;
    };

    /** Answers the oldest request still open. */
    flush(): void {
        const answer = this.pending.shift()!;
        answer.next(this.pages[this.answered++]);
        answer.complete();
    }

    get open(): number {
        return this.pending.length;
    }
}

describe('pagedFolder', () => {
    let more$: Subject<void>;
    let steps: FolderPageStep[];

    beforeEach(() => {
        more$ = new Subject<void>();
        steps = [];
    });

    it('shows the first page and holds the second back', () => {
        const folder = new FakeFolder([
            { rows: [row('a')], nextToken: 't1', folderPermission: 'READ' },
            { rows: [row('b')], nextToken: 't2' },
        ]);
        pagedFolder(folder.fetch, more$).subscribe(step => steps.push(step));

        folder.flush();
        expect(steps).toEqual([{ first: true, rows: [row('a')], folderPermission: 'READ', complete: false }]);
        expect(folder.asked).toEqual([undefined, 't1']);

        folder.flush();
        // Held, not shown: nothing new reaches the view until it asks.
        expect(steps.length).toBe(1);
    });

    it('shows the held page at once when asked, and fetches the next to hold in its place', () => {
        const folder = new FakeFolder([
            { rows: [row('a')], nextToken: 't1' },
            { rows: [row('b')], nextToken: 't2' },
            { rows: [row('c')] },
        ]);
        pagedFolder(folder.fetch, more$).subscribe(step => steps.push(step));
        folder.flush();
        folder.flush();

        more$.next();
        expect(steps[1]).toEqual({ first: false, rows: [row('b')], complete: false });
        expect(folder.asked).toEqual([undefined, 't1', 't2']);

        folder.flush();
        more$.next();
        expect(steps[steps.length - 1]).toEqual({ first: false, rows: [row('c')], complete: true });
        expect(folder.asked.length).toBe(3);
    });

    it('serves an ask that outran the held page as soon as it lands', () => {
        const folder = new FakeFolder([
            { rows: [row('a')], nextToken: 't1' },
            { rows: [row('b')] },
        ]);
        pagedFolder(folder.fetch, more$).subscribe(step => steps.push(step));
        folder.flush();

        more$.next();
        expect(steps.length).toBe(1);
        folder.flush();
        expect(steps[1]).toEqual({ first: false, rows: [row('b')], complete: true });
    });

    it('reports a single page as complete and asks for nothing more', () => {
        pagedFolder(() => of<FolderPage>({ rows: [row('a')] }), more$).subscribe(step => steps.push(step));
        more$.next();

        expect(steps).toEqual([{ first: true, rows: [row('a')], folderPermission: undefined, complete: true }]);
    });

    it('stops after a run of empty pages, and walks on only when asked again', () => {
        let asked = 0;
        const empty = (): Observable<FolderPage> => {
            asked++;
            return of({ rows: [], nextToken: `t${asked}` });
        };
        pagedFolder(empty, more$).subscribe(step => steps.push(step));

        expect(asked).toBe(1 + MAX_EMPTY_PAGES);
        expect(steps.map(step => step.complete)).toEqual([false]);

        more$.next();
        expect(asked).toBe(1 + 2 * MAX_EMPTY_PAGES);
    });

    it('serves one ask after the empty-page stop with the first rows it finds', () => {
        let asked = 0;
        const folder = (): Observable<FolderPage> => {
            const at = asked++;
            if (at === 0) {
                return of({ rows: [row('a')], nextToken: 't' });
            }
            if (at <= MAX_EMPTY_PAGES) {
                return of({ rows: [], nextToken: 't' });
            }
            return of({ rows: [row('b')] });
        };
        pagedFolder(folder, more$).subscribe(step => steps.push(step));
        expect(asked).toBe(1 + MAX_EMPTY_PAGES);

        more$.next();
        expect(steps[steps.length - 1]).toEqual({ first: false, rows: [row('b')], complete: true });
    });

    it('ends the folder when its last page comes back empty', () => {
        const folder = new FakeFolder([{ rows: [row('a')], nextToken: 't1' }, { rows: [] }]);
        pagedFolder(folder.fetch, more$).subscribe(step => steps.push(step));
        folder.flush();
        folder.flush();

        expect(steps[steps.length - 1]).toEqual({ first: false, rows: [], complete: true });
    });

    // Otherwise the listing runs forever, and the pane's mask stays up.
    it('fails when the first page ends without an answer', () => {
        let failed: unknown = null;
        pagedFolder(() => EMPTY, more$).subscribe({ next: step => steps.push(step), error: err => failed = err });

        expect(steps).toEqual([]);
        expect(failed).toEqual(expect.any(Error));
    });

    // The next page is fetched ahead, so it can still name a row that has since left.
    it('keeps a row removed after its page was fetched ahead out of that page', () => {
        const removed$ = new Subject<string>();
        const folder = new FakeFolder([
            { rows: [row('a')], nextToken: 't1' },
            { rows: [row('b'), row('c')], nextToken: 't2' },
            { rows: [row('d')] },
        ]);
        pagedFolder(folder.fetch, more$, removed$).subscribe(step => steps.push(step));
        folder.flush();
        folder.flush();

        removed$.next(row('b').id);
        more$.next();

        expect(steps[1].rows).toEqual([row('c')]);
    });

    it('keeps a removed row out of a page still on its way', () => {
        const removed$ = new Subject<string>();
        const folder = new FakeFolder([{ rows: [row('a')], nextToken: 't1' }, { rows: [row('b'), row('c')] }]);
        pagedFolder(folder.fetch, more$, removed$).subscribe(step => steps.push(step));
        folder.flush();

        removed$.next(row('c').id);
        folder.flush();
        more$.next();

        expect(steps[1].rows).toEqual([row('b')]);
    });

    // The file list applies held removals while the first page is shown, before anything is
    // fetched ahead.
    it('keeps out a row removed while the first page is being shown', () => {
        const removed$ = new Subject<string>();
        const folder = new FakeFolder([{ rows: [row('a')], nextToken: 't1' }, { rows: [row('b'), row('c')] }]);
        pagedFolder(folder.fetch, more$, removed$).subscribe(step => {
            steps.push(step);
            if (step.first) {
                removed$.next(row('b').id);
            }
        });
        folder.flush();
        folder.flush();
        more$.next();

        expect(steps[1].rows).toEqual([row('c')]);
    });

    it('ends the folder when removals empty the last page it held', () => {
        const removed$ = new Subject<string>();
        const folder = new FakeFolder([{ rows: [row('a')], nextToken: 't1' }, { rows: [row('b')] }]);
        pagedFolder(folder.fetch, more$, removed$).subscribe(step => steps.push(step));
        folder.flush();
        folder.flush();

        removed$.next(row('b').id);

        expect(steps.at(-1)).toEqual({ first: false, rows: [], complete: true });
    });

    it('walks on past a fetched page that removals emptied when asked for more', () => {
        const removed$ = new Subject<string>();
        const folder = new FakeFolder([
            { rows: [row('a')], nextToken: 't1' }, { rows: [row('b')], nextToken: 't2' }, { rows: [row('c')] },
        ]);
        pagedFolder(folder.fetch, more$, removed$).subscribe(step => steps.push(step));
        folder.flush();
        removed$.next(row('b').id);
        more$.next();
        folder.flush();
        folder.flush();

        expect(steps.flatMap(step => step.rows)).toEqual([row('a'), row('c')]);
    });

    it('cancels the page in flight on unsubscribe', () => {
        const folder = new FakeFolder([{ rows: [row('a')], nextToken: 't1' }, { rows: [row('b')] }]);
        const subscription = pagedFolder(folder.fetch, more$).subscribe(step => steps.push(step));
        folder.flush();

        subscription.unsubscribe();
        folder.flush();
        more$.next();
        expect(steps.length).toBe(1);
    });
});
