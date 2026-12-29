import { ComponentFixture, TestBed } from '@angular/core/testing';
import { DatePipe } from '@angular/common';
import { NoopAnimationsModule } from '@angular/platform-browser/animations';
import { By } from '@angular/platform-browser';
import { Select } from 'primeng/select';
import { AccessLevel } from '../../service/dto/connection-share';
import { of } from 'rxjs';
import { ShareListComponent, ShareRow } from './share-list.component';
import { ConnectionShareService } from '../../connectors/s3/backend/connection-share.service';

const row = (over: Partial<ShareRow> = {}): ShareRow => ({
    shareId: 's1', connectionId: 'c1', recipientEmail: 'bob@acme.io', bucket: 'media',
    keyPrefix: 'reports/', permission: 'WRITE', createdAt: '2026-08-26T10:00:00Z',
    notifiedAt: null, notifyStatus: 'PENDING', acceptedAt: null, ...over,
});

describe('ShareListComponent', () => {
    let fixture: ComponentFixture<ShareListComponent>;
    let component: ShareListComponent;

    const rows = (): HTMLElement[] => Array.from(fixture.nativeElement.querySelectorAll('[data-testid="share-row"]'));
    const headers = (): string[] => Array.from(fixture.nativeElement.querySelectorAll('th') as NodeListOf<HTMLElement>)
        .map(th => th.textContent.trim());
    const box = (host: Element): HTMLElement => host.querySelector('.p-checkbox-input');
    const tickRow = (index: number): void => {
        box(fixture.nativeElement.querySelectorAll('[data-testid="share-row-select"]')[index]).click();
        fixture.detectChanges();
    };
    const selectAll = (): void => {
        box(fixture.nativeElement.querySelector('[data-testid="share-select-all"]')).click();
        fixture.detectChanges();
    };
    const ticked = (): boolean[] => Array.from(fixture.nativeElement.querySelectorAll('[data-testid="share-row-select"] input[type="checkbox"]') as NodeListOf<HTMLInputElement>)
        .map(input => input.checked);

    beforeEach(async () => {
        await TestBed.configureTestingModule({
            imports: [ShareListComponent, NoopAnimationsModule],
            providers: [{
                provide: ConnectionShareService,
                useValue: { uploads: vi.fn(() => of({ lastUploadAt: null, files: [] })) },
            }],
        }).compileComponents();

        fixture = TestBed.createComponent(ShareListComponent);
        component = fixture.componentInstance;
        component.shares = [
            row({ connectionName: 'Acme production' }),
            row({ shareId: 's2', recipientEmail: 'ann@acme.io', bucket: '', keyPrefix: '' }),
        ];
        fixture.detectChanges();
    });

    it('renders one row per share, with the scope each one covers', () => {
        expect(rows().length).toBe(2);
        expect(rows()[0].textContent).toContain('bob@acme.io');
        expect(rows()[0].textContent).toContain('s3://media/reports/');
        expect(rows()[1].textContent).toContain('Whole connection');
    });

    it('shows the connection only when the caller asks for it, and leads with it', () => {
        expect(headers()).toEqual(['Recipient', 'Access', 'Revoke']);
        expect(rows()[0].textContent).not.toContain('Acme production');

        component.showConnection = true;
        fixture.detectChanges();
        expect(headers()).toEqual(['Connection', 'Recipient', 'Access', 'Revoke']);
        expect(rows()[0].textContent).toContain('Acme production');
    });

    it('shows the granted date only when the caller asks for it', () => {
        expect(headers()).not.toContain('Granted');
        expect(rows()[0].textContent).not.toContain('2026');

        component.showGranted = true;
        fixture.detectChanges();
        expect(headers()).toContain('Granted');
        expect(rows()[0].textContent).toContain('2026');
    });

    it('emits the new level with the row it belongs to', () => {
        const seen: {
            share: ShareRow;
            permission: AccessLevel;
        }[] = [];
        component.changePermission.subscribe(e => seen.push(e));

        fixture.debugElement.queryAll(By.directive(Select))[1]
            .triggerEventHandler('onChange', { value: 'FULL' });

        expect(seen.length).toBe(1);
        expect(seen[0].permission).toBe('FULL');
        expect(seen[0].share.shareId).toBe('s2');
    });

    it('emits the row to revoke, and names the person for a screen reader', () => {
        const seen: ShareRow[] = [];
        component.revoke.subscribe(r => seen.push(r));

        const buttons = fixture.nativeElement.querySelectorAll('[data-testid="share-row-revoke"]');
        expect(buttons[0].getAttribute('aria-label')).toBe('Revoke access for bob@acme.io');
        buttons[0].click();

        expect(seen.map(s => s.shareId)).toEqual(['s1']);
    });

    it('leaves the recipient as plain text unless the caller asks for a control', () => {
        expect(fixture.nativeElement.querySelector('[data-testid="share-row-person"]')).toBeNull();
        expect(rows()[0].textContent).toContain('bob@acme.io');
    });

    it('emits the address of the person whose control was activated', () => {
        component.personSelectable = true;
        fixture.detectChanges();

        const seen: string[] = [];
        component.personClicked.subscribe(email => seen.push(email));
        const people = fixture.nativeElement
            .querySelectorAll('[data-testid="share-row-person"]') as NodeListOf<HTMLElement>;
        expect(people.length).toBe(2);
        people[1].click();

        expect(seen).toEqual(['ann@acme.io']);
    });

    it('makes the person a real control that says what activating it does', () => {
        component.personSelectable = true;
        fixture.detectChanges();

        const person: HTMLElement = fixture.nativeElement.querySelector('[data-testid="share-row-person"]');
        // A <button> is what carries focus and answers both Enter and Space for free.
        expect(person.tagName).toBe('BUTTON');
        expect(person.getAttribute('aria-label')).toBe('Show everything bob@acme.io can reach');
        expect(person.textContent).toContain('bob@acme.io');
    });

    it('marks the busy row and leaves every one of its controls unusable', () => {
        // FAILED on both, so the resend button renders and can be checked too.
        component.shares = [
            row({ notifyStatus: 'FAILED' }),
            row({ shareId: 's2', recipientEmail: 'ann@acme.io', notifyStatus: 'FAILED' }),
        ];
        fixture.detectChanges();
        component.busyShareIds = new Set(['s2']);
        fixture.detectChanges();

        expect(rows()[0].classList).not.toContain('share-row-busy');
        expect(rows()[1].classList).toContain('share-row-busy');

        const enabled = (testid: string): boolean[] => Array.from(fixture.nativeElement.querySelectorAll(`[data-testid="${testid}"]`) as NodeListOf<HTMLButtonElement>)
            .map(b => !b.disabled);
        expect(enabled('share-row-revoke')).toEqual([true, false]);
        expect(enabled('share-row-resend')).toEqual([true, false]);
        // The dropdown is the control most likely to fire a second request on a row already
        // waiting on one, and it is not a <button> — its disabled state is an input.
        expect(fixture.debugElement.queryAll(By.directive(Select)).map(d => (d.componentInstance as Select).$disabled()))
            .toEqual([false, true]);
    });

    it('refuses a level change on a busy row that was re-rendered under it', () => {
        const seen: {
            share: ShareRow;
            permission: AccessLevel;
        }[] = [];
        component.changePermission.subscribe(e => seen.push(e));

        component.busyShareIds = new Set(['s2']);
        // What a reload started by another row hands the table: the same grants as new objects.
        component.shares = [row(), row({ shareId: 's2', recipientEmail: 'ann@acme.io' })];
        fixture.detectChanges();

        fixture.debugElement.queryAll(By.directive(Select))[1]
            .triggerEventHandler('onChange', { value: 'FULL' });
        expect(seen).toEqual([]);
    });

    it('marks the row that was just granted', () => {
        component.highlightShareId = 's1';
        fixture.detectChanges();

        expect(rows()[0].classList).toContain('share-row-new');
        expect(rows()[1].classList).not.toContain('share-row-new');
    });

    it('reports when the person was told, and offers a resend until they accept', () => {
        component.shares = [
            row({ shareId: 's1', notifyStatus: 'SENT', notifiedAt: '2026-09-03T10:00:00Z' }),
            row({ shareId: 's2', notifyStatus: 'FAILED', notifiedAt: null }),
            row({ shareId: 's3', notifyStatus: 'PENDING', notifiedAt: null }),
            row({ shareId: 's4', notifyStatus: 'SKIPPED', notifiedAt: null }),
        ];
        fixture.detectChanges();
        const text = fixture.nativeElement.textContent;
        expect(text).toContain('Email failed');
        expect(text).toContain('Not notified yet');
        // SKIPPED is the pre-notification backfill: nobody was ever emailed about these.
        expect(text).toContain('Not announced');
        // The date is the only thing saying when — the word alone survives losing the binding.
        const notifiedOn = new DatePipe('en-US').transform('2026-09-03T10:00:00Z', 'mediumDate');
        expect(rows()[0].textContent.replace(/\s+/g, ' ')).toContain(`Notified ${notifiedOn}`);
        // Offered on every unaccepted invitation, emailed or not: SENT also covers someone who
        // declined by mistake, and the owner is never told which.
        expect(fixture.nativeElement.querySelectorAll('[data-testid="share-row-resend"]').length).toBe(4);
    });

    it('offers no resend once the person has accepted', () => {
        component.shares = [
            row({ shareId: 's1', notifyStatus: 'SENT', notifiedAt: '2026-09-03T10:00:00Z',
                acceptedAt: '2026-09-04T10:00:00Z' }),
            row({ shareId: 's2', notifyStatus: 'SENT', notifiedAt: '2026-09-03T10:00:00Z' }),
        ];
        fixture.detectChanges();

        expect(rows()[0].querySelector('[data-testid="share-row-resend"]')).toBeNull();
        expect(rows()[1].querySelector('[data-testid="share-row-resend"]')).toBeTruthy();
    });

    it('says why the invitation email cannot go, and disables Resend until it can', () => {
        component.shares = [
            row({ shareId: 's1', notifyStatus: 'SENT', notifiedAt: '2026-09-03T10:00:00Z',
                invitationResendAvailableAt: '2999-09-04T10:00:00Z' }),
            row({ shareId: 's2', notifyStatus: 'SENT', notifiedAt: '2026-09-03T10:00:00Z' }),
        ];
        fixture.detectChanges();

        const note = (i: number) => rows()[i].querySelector('[data-testid="share-row-email-limit"]')?.textContent ?? null;
        expect(note(0)).toContain('You can resend after');
        expect(note(0)).toContain('The share stays active.');
        expect(note(1)).toBeNull();
        const resend = (i: number) => rows()[i].querySelector('[data-testid="share-row-resend"]') as HTMLButtonElement;
        expect([resend(0).disabled, resend(1).disabled]).toEqual([true, false]);
    });

    it('lets Resend go again once the limit has lifted, even on a page left open', () => {
        component.shares = [
            row({ shareId: 's1', notifyStatus: 'SENT', notifiedAt: '2026-09-03T10:00:00Z',
                invitationResendAvailableAt: '2020-01-01T00:00:00Z' }),
        ];
        fixture.detectChanges();

        expect(rows()[0].querySelector('[data-testid="share-row-email-limit"]')).toBeNull();
        expect((rows()[0].querySelector('[data-testid="share-row-resend"]') as HTMLButtonElement).disabled).toBe(false);
    });

    it('offers no way to select a row unless the caller asks for one', () => {
        expect(fixture.nativeElement.querySelector('[data-testid="share-row-select"]')).toBeNull();
        expect(fixture.nativeElement.querySelector('[data-testid="share-select-all"]')).toBeNull();
        expect(headers()).toEqual(['Recipient', 'Access', 'Revoke']);
    });

    it('gives every row a checkbox and the header a select-all when selection is offered', () => {
        component.selectable = true;
        fixture.detectChanges();

        expect(fixture.nativeElement.querySelectorAll('[data-testid="share-row-select"]').length).toBe(2);
        expect(fixture.nativeElement.querySelector('[data-testid="share-select-all"]')).toBeTruthy();
        expect(headers()).toEqual(['', 'Recipient', 'Access', 'Revoke']);
    });

    it('emits the row whose checkbox was ticked', () => {
        component.selectable = true;
        fixture.detectChanges();
        const seen: ShareRow[][] = [];
        component.selectionChange.subscribe(rows => seen.push(rows));

        tickRow(1);

        expect(seen.length).toBe(1);
        expect(seen[0].map(r => r.shareId)).toEqual(['s2']);
    });

    it('emits every row on show when the select-all is ticked', () => {
        component.selectable = true;
        fixture.detectChanges();
        const seen: ShareRow[][] = [];
        component.selectionChange.subscribe(rows => seen.push(rows));

        selectAll();

        expect(seen.length).toBe(1);
        expect(seen[0].map(r => r.shareId)).toEqual(['s1', 's2']);
    });

    it('ticks the rows the caller says are selected', async () => {
        component.selectable = true;
        component.selection = [component.shares[1]];
        fixture.detectChanges();
        // ngModel hands a checkbox its value a microtask after the binding changes.
        await fixture.whenStable();
        fixture.detectChanges();

        expect(ticked()).toEqual([false, true]);
    });

    it('emits the row to resend', () => {
        component.shares = [row({ shareId: 's2', notifyStatus: 'FAILED' })];
        fixture.detectChanges();

        const seen: ShareRow[] = [];
        component.resend.subscribe(r => seen.push(r));
        fixture.nativeElement.querySelector('[data-testid="share-row-resend"]').click();

        expect(seen.map(s => s.shareId)).toEqual(['s2']);
    });

    it('tells the owner when someone accepted', () => {
        component.shares = [row({ shareId: 's1', acceptedAt: '2026-09-01T10:00:00Z' })];
        fixture.detectChanges();

        const acceptedOn = new DatePipe('en-US').transform('2026-09-01T10:00:00Z', 'mediumDate');
        expect(fixture.nativeElement.querySelector('[data-testid="share-row-accepted"]').textContent)
            .toContain(acceptedOn);
    });

    // The security property: declined, not-yet-looked-at and no-account must read identically —
    // as nothing at all — so this has to fail loudly if any of the three ever grows a tell.
    it('shows nothing distinguishable when nobody has accepted', () => {
        component.shares = [row({ shareId: 's1', acceptedAt: null })];
        fixture.detectChanges();

        expect(fixture.nativeElement.querySelector('[data-testid="share-row-accepted"]')).toBeNull();
        expect(rows()[0].textContent).not.toMatch(/accept/i);
    });
    describe('Upload only', () => {
        const uploadsLine = (index = 0): HTMLElement | null =>
            rows()[index].querySelector('[data-testid="share-row-uploads"]');

        it('shows when an Upload only person last sent a file', () => {
            // Midday, so two hours back is still today and the label says hours, not "yesterday".
            vi.useFakeTimers({ toFake: ['Date'] });
            try {
                vi.setSystemTime(new Date(2026, 5, 15, 12, 0));
                const twoHoursAgo = new Date(Date.now() - 2 * 3_600_000).toISOString();
                component.shares = [row({ permission: 'WRITE_ONLY', lastUploadAt: twoHoursAgo })];
                fixture.detectChanges();

                expect(uploadsLine()?.textContent.trim()).toBe('Last upload 2 hours ago');
            } finally {
                vi.useRealTimers();
            }
        });

        it('says so when nothing has arrived yet', () => {
            component.shares = [row({ permission: 'WRITE_ONLY', lastUploadAt: null })];
            fixture.detectChanges();

            expect(uploadsLine()?.textContent.trim()).toBe('No uploads yet');
        });

        it('shows nothing for a person who can see the folder, or on a server that does not report uploads', () => {
            component.shares = [
                row({ permission: 'WRITE', lastUploadAt: null }),
                row({ shareId: 's2', permission: 'READ', lastUploadAt: null }),
                row({ shareId: 's3', permission: 'WRITE_ONLY' }),
            ];
            fixture.detectChanges();

            expect(uploadsLine(0)).toBeNull();
            expect(uploadsLine(1)).toBeNull();
            expect(uploadsLine(2)).toBeNull();
        });
    });

    describe('history', () => {
        const historySelects = () => fixture.debugElement.queryAll(By.css('[data-testid="share-row-history"]'));

        it('offers no history control to rows from a backend that sends none', () => {
            expect(historySelects().length).toBe(0);
            expect(fixture.nativeElement.querySelector('[data-testid="share-row-history-badge"]')).toBeNull();
        });

        it('offers each row the history its level can hold, and emits a change', () => {
            component.shares = [row({ permission: 'FULL', history: 'SEE' }), row({ shareId: 's2', permission: 'READ', history: 'NONE' })];
            fixture.detectChanges();
            const selects = historySelects().map(debug => debug.componentInstance as Select);
            expect(selects.length).toBe(2);
            expect((selects[0].options as { value: string }[]).map(option => option.value)).toEqual(['NONE', 'SEE', 'PURGE']);
            expect((selects[1].options as { label: string }[]).map(option => option.label)).toEqual(['No history', 'See old versions']);

            const seen: unknown[] = [];
            component.changeHistory.subscribe(change => seen.push(change));
            historySelects()[0].triggerEventHandler('onChange', { value: 'PURGE' });
            expect(seen).toEqual([{ share: component.shares[0], history: 'PURGE' }]);
        });

        it('greys an Upload only row\'s history with the reason', () => {
            component.shares = [row({ permission: 'WRITE_ONLY', history: 'NONE' })];
            fixture.detectChanges();
            const select = historySelects()[0].componentInstance as Select;
            expect(select.$disabled()).toBe(true);
            expect(historySelects()[0].nativeElement.getAttribute('aria-label')).toContain('Upload only shows no files');
        });

        it('greys the history of a share added from a public link, which may hold none', () => {
            component.shares = [row({ permission: 'READ', history: 'NONE', publicLinkId: 'l1' })];
            fixture.detectChanges();
            const select = historySelects()[0].componentInstance as Select;
            expect(select.$disabled()).toBe(true);
            expect(historySelects()[0].nativeElement.getAttribute('aria-label')).toContain('Added from a public link');
        });

        it('wears the badge the page gave the row', () => {
            component.shares = [row({ history: 'SEE', historyBadge: { label: 'History', severity: 'info' } })];
            fixture.detectChanges();
            expect(fixture.nativeElement.querySelector('[data-testid="share-row-history-badge"]').textContent).toContain('History');
        });
    });
});
