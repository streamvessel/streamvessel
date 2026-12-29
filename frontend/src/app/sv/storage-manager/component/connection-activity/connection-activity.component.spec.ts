import { NO_ERRORS_SCHEMA } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { HttpErrorResponse } from '@angular/common/http';
import { DynamicDialogConfig } from 'primeng/dynamicdialog';
import { TableModule } from 'primeng/table';
import { Subject, of, throwError } from 'rxjs';
import { MockedObject } from 'vitest';
import { spyObj } from '../../../../../testing/spy-obj';
import { ConnectionActivityService } from '../../connectors/s3/backend/connection-activity.service';
import { ConnectionActivityEntry, ConnectionActivityPage } from '../../service/dto/connection-activity';
import { ConnectionActivityComponent } from './connection-activity.component';

const entry = (id: number, over: Partial<ConnectionActivityEntry> = {}): ConnectionActivityEntry => ({
    id, at: new Date(Date.now() - id * 60_000).toISOString(), action: 'UNDELETE', outcome: 'COMPLETED',
    actorKind: 'OWNER', channel: 'WEB', bucket: 'acme', key: `docs/file-${id}.txt`, ...over,
});

describe('ConnectionActivityComponent', () => {

    let fixture: ComponentFixture<ConnectionActivityComponent>;
    let api: MockedObject<ConnectionActivityService>;

    const create = () => {
        fixture = TestBed.createComponent(ConnectionActivityComponent);
        fixture.detectChanges();
    };
    const all = (testId: string) =>
        Array.from(fixture.nativeElement.querySelectorAll(`[data-testid="${testId}"]`) as NodeListOf<HTMLElement>);
    const one = (testId: string) => fixture.nativeElement.querySelector(`[data-testid="${testId}"]`) as HTMLElement | null;
    const text = (testId: string) => all(testId).map(element => element.textContent!.replace(/\s+/g, ' ').trim());

    beforeEach(() => {
        api = spyObj<ConnectionActivityService>('ConnectionActivityService', ['page']);
        TestBed.configureTestingModule({
            declarations: [ConnectionActivityComponent],
            imports: [TableModule],
            schemas: [NO_ERRORS_SCHEMA],
            providers: [
                { provide: ConnectionActivityService, useValue: api },
                { provide: DynamicDialogConfig, useValue: { data: { connectionId: 'c1', connectionName: 'Acme' } } },
            ],
        });
    });

    it('lists the newest page of the connection, worded per row', () => {
        api.page.mockReturnValue(of({
            entries: [
                entry(1, { action: 'RESTORE', versionId: '3HL4kqtJlcpXroDTDmJ', channel: 'MCP', tokenName: 'Claude' }),
                entry(2, { action: 'PURGE', outcome: 'ATTEMPTED', actorKind: 'RECIPIENT', actorName: 'Rita', actorEmail: 'r@x.com' }),
                entry(3, { outcome: 'FAILED', actorKind: 'RECIPIENT' }),
            ],
            nextBefore: null,
        }));
        create();

        expect(api.page).toHaveBeenCalledWith('c1');
        expect(text('connection-activity-what')).toEqual([
            'Restored file-1.txt to version 3HL4kqtJ…',
            'Deleted a version of file-2.txt for good',
            'Brought back file-3.txt',
        ]);
        const who = all('connection-activity-who').map(cell => Array.from(cell.children)
            .map(part => part.textContent!.trim()).join(' '));
        expect(who).toEqual(['You through Claude', 'Rita r@x.com', 'A removed account']);
        expect(all('connection-activity-outcome').map(tag => (tag as unknown as { value: string }).value))
            .toEqual(['Outcome unknown', 'Failed']);
        expect(one('connection-activity-end')).not.toBeNull();
        expect(one('connection-activity-more')).toBeNull();
    });

    it('reads on from the last page\'s nextBefore until it is null', () => {
        api.page.mockReturnValueOnce(of({ entries: [entry(1), entry(2)], nextBefore: 2 }));
        create();
        expect(text('connection-activity-count')).toEqual(['2 entries so far']);

        const second = new Subject<ConnectionActivityPage>();
        api.page.mockReturnValueOnce(second);
        one('connection-activity-more')!.click();
        // A second press while the page is on its way asks nothing more.
        fixture.componentInstance.loadMore();
        expect(api.page).toHaveBeenCalledTimes(2);
        expect(api.page).toHaveBeenLastCalledWith('c1', 2);

        second.next({ entries: [entry(3)], nextBefore: null });
        fixture.detectChanges();

        expect(all('connection-activity-row').length).toBe(3);
        expect(text('connection-activity-count')).toEqual(['3 entries']);
        expect(one('connection-activity-more')).toBeNull();
        expect(one('connection-activity-end')).not.toBeNull();
    });

    it('offers Try again when a later page fails, and stops reading on by itself', () => {
        api.page.mockReturnValueOnce(of({ entries: [entry(1)], nextBefore: 1 }));
        create();
        api.page.mockReturnValueOnce(throwError(() => new HttpErrorResponse({ status: 500 })));
        fixture.componentInstance.loadMore();
        fixture.detectChanges();

        expect(one('connection-activity-more-failed')).not.toBeNull();
        fixture.componentInstance.nearEnd();
        expect(api.page).toHaveBeenCalledTimes(2);
        expect(all('connection-activity-row').length).toBe(1);
    });

    it('says the activity is not available on a 404, as an older backend or a non-owner answers', () => {
        api.page.mockReturnValue(throwError(() => new HttpErrorResponse({ status: 404 })));
        create();

        expect(one('connection-activity-unavailable')).not.toBeNull();
        expect(one('connection-activity-error')).toBeNull();
        expect(one('connection-activity-retry')).toBeNull();
        expect(api.page).toHaveBeenCalledTimes(1);
    });

    it('offers Try again on any other failure', () => {
        api.page.mockReturnValueOnce(throwError(() => new HttpErrorResponse({ status: 502 })));
        create();
        expect(one('connection-activity-error')).not.toBeNull();

        api.page.mockReturnValueOnce(of({ entries: [], nextBefore: null }));
        one('connection-activity-retry')!.click();
        fixture.detectChanges();

        expect(one('connection-activity-empty')).not.toBeNull();
    });

    it('heads each day once', () => {
        const day = (iso: string, id: number) => entry(id, { at: iso });
        api.page.mockReturnValue(of({
            entries: [day('2026-12-20T15:00:00', 1), day('2026-12-20T09:00:00', 2), day('2026-12-18T09:00:00', 3)],
            nextBefore: null,
        }));
        create();

        expect(all('connection-activity-day').length).toBe(2);
    });
});
