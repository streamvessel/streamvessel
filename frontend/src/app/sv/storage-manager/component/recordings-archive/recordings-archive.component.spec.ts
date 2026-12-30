import type { MockedObject } from 'vitest';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { Component, Input, NO_ERRORS_SCHEMA } from '@angular/core';
import { ArchiveScope, COMPANY_RECORDINGS, CompanyRecordings } from '../../../../extension-points/company-recordings';
import { FormsModule } from '@angular/forms';
import { SelectModule } from 'primeng/select';
import { CheckboxModule } from 'primeng/checkbox';
import { RadioButtonModule } from 'primeng/radiobutton';
import { InputTextModule } from 'primeng/inputtext';
import { ButtonModule } from 'primeng/button';
import { ToggleSwitchModule } from 'primeng/toggleswitch';
import { TagModule } from 'primeng/tag';
import { NoopAnimationsModule } from '@angular/platform-browser/animations';
import { DynamicDialogConfig, DynamicDialogRef } from 'primeng/dynamicdialog';
import { of, Subject, throwError } from 'rxjs';
import { RecordingsArchiveComponent, RecordingsArchiveData, archiveDestinations } from './recordings-archive.component';
import { ZoomApiService } from '../../connectors/zoom/zoom-api.service';
import { ArchiveRule } from '../../connectors/recordings/recordings-api';
import { ConnectorRegistry } from '../../connectors/connector-registry.service';
import { AppMessagesService } from '../../../../service/app-messages.service';
import { Connection, ZoomConnection } from '../../service/dto/connection';
import { ConnectionScope } from '../../common/connection-scope';
import { fakeConnector } from '../../connectors/testing/fake-connector';
import { WebexApiService } from '../../connectors/webex/webex-api.service';
import { spyObj } from '../../../../../testing/spy-obj';

const ZOOM = { connectionId: 'z1', connectionName: 'Team Zoom', connector: 'zoom', type: 'cloud',
    account: 'a@acme.io', grantKind: 'personal', grantStatus: 'active' } as ZoomConnection;
const BUCKETS = { connectionId: 'k1', connectionName: 'Archive', type: 'cloud', owned: true } as Connection;
const MORE = { connectionId: 'k3', connectionName: 'More', type: 'cloud', owned: true } as Connection;
const AZURE = { connectionId: 'a1', connectionName: 'Blobs', connector: 'azure', type: 'cloud', owned: true } as Connection;
const SHARED = { connectionId: 'k2', connectionName: 'Shared', type: 'cloud', owned: false } as Connection;
const DEVICE = { connectionId: 'd1', connectionName: 'Laptop', type: 'local' } as Connection;

const RULE: ArchiveRule = {
    destinationConnectionId: 'k1', destinationBucket: 'meetings', destinationPrefix: 'zoom/',
    kinds: ['VIDEO', 'TRANSCRIPT'], userIds: null, afterCopy: 'TRASH', trashAfterDays: 3,
    intervalHours: 6, archiveFrom: '2026-09-01', enabled: true,
    lastRunAt: '2026-10-30T10:00:00Z', lastRunStatus: 'PARTIAL', copied: 12, trashed: 4, failed: 1,
    recentFailures: [{ name: 'Speaker view.mp4', error: 'size mismatch', at: '2026-10-30T10:01:00Z' }],
};

@Component({
    selector: 'app-scope-picker-stub',
    template: `<b data-testid="scope-picker">{{ scope.everyone ? 'everyone' : 'some' }}</b>`,
})
class ScopePickerStub {
    @Input() scope: ArchiveScope;
}

describe('RecordingsArchiveComponent', () => {
    let fixture: ComponentFixture<RecordingsArchiveComponent>;
    let component: RecordingsArchiveComponent;
    let api: MockedObject<ZoomApiService>;
    let messages: MockedObject<AppMessagesService>;
    let s3: ReturnType<typeof fakeConnector>;
    let asked: ConnectionScope[];

    function render(rule: ArchiveRule | null, connections: Connection[] = [ZOOM, BUCKETS, SHARED, DEVICE], connection: Connection = ZOOM,
            companyRecordings: Partial<CompanyRecordings> | null = { loadArchiveScope: async () => ScopePickerStub }) {
        api = spyObj<ZoomApiService>('ZoomApiService', ['archive', 'saveArchive', 'runArchive', 'deleteArchive', 'allUsers']);
        api.archive.mockReturnValue(of(rule));
        api.allUsers.mockReturnValue(of([]));
        messages = spyObj<AppMessagesService>('AppMessagesService', ['showSuccess']);
        asked = [];
        s3 = fakeConnector();
        s3.listRoots.mockReturnValue(of(['meetings', 'other']));
        const data = { connection, connections } as RecordingsArchiveData;
        TestBed.configureTestingModule({
            imports: [FormsModule, NoopAnimationsModule, SelectModule, CheckboxModule, RadioButtonModule, InputTextModule, ButtonModule,
                ToggleSwitchModule, TagModule],
            declarations: [RecordingsArchiveComponent],
            schemas: [NO_ERRORS_SCHEMA],
            providers: [
                { provide: ZoomApiService, useValue: api },
                { provide: WebexApiService, useValue: api },
                { provide: ConnectorRegistry, useValue: { for: (scope: ConnectionScope) => { asked.push(scope); return s3; } } },
                { provide: AppMessagesService, useValue: messages },
                { provide: DynamicDialogRef, useValue: spyObj<DynamicDialogRef>('DynamicDialogRef', ['close']) },
                { provide: DynamicDialogConfig, useValue: { data, header: 'Automatic archive' } },
                { provide: COMPANY_RECORDINGS, useValue: companyRecordings },
            ],
        });
        fixture = TestBed.createComponent(RecordingsArchiveComponent);
        component = fixture.componentInstance;
        fixture.detectChanges();
    }

    const el = (testId: string): HTMLElement | null => fixture.nativeElement.querySelector(`[data-testid="${testId}"]`);

    it('writes only to S3 and Azure connections on the account that the user owns', () => {
        const others = [{ ...AZURE, connectionId: 'a2', owned: false }, { ...AZURE, connectionId: 'a3', type: 'local' }] as Connection[];
        expect(archiveDestinations([ZOOM, BUCKETS, AZURE, SHARED, DEVICE, ...others]).map(c => c.connectionId)).toEqual(['k1', 'a1']);
    });

    it('lists an Azure connection\'s containers through Azure, and calls them containers', () => {
        render(null, [ZOOM, AZURE]);

        expect(component.destinationConnectionId).toBe('a1');
        expect(asked.at(-1)).toEqual({ connectionId: 'a1', rootId: '', connector: 'azure' });
        const form = fixture.nativeElement.textContent;
        expect(form).toContain('Folder in the container');
        expect(form).not.toMatch(/bucket/i);

        component.setAfterCopy('DELETE');
        fixture.detectChanges();
        const confirm = el('recordings-archive-confirm-delete').textContent;
        expect(confirm).toContain('Your container');
        expect(confirm).not.toMatch(/bucket/i);
    });

    it('keeps saying bucket for S3', () => {
        render(null);
        expect(asked.at(-1).connector).toBe('s3');
        expect(fixture.nativeElement.textContent).toContain('Folder in the bucket');
    });

    it('starts a new rule on the one destination, its buckets listed, every kind but timelines and other', () => {
        render(null);

        expect(component.destinationConnectionId).toBe('k1');
        expect(component.buckets).toEqual(['meetings', 'other']);
        expect(component.kinds).toEqual(['VIDEO', 'AUDIO', 'TRANSCRIPT', 'CHAT', 'CAPTIONS']);
        expect(el('recordings-archive-status')).toBeNull();
        expect(el('recordings-archive-run')).toBeNull();
    });

    it('shows a saved rule and how its runs went', () => {
        render(RULE);

        expect(component.destinationBucket).toBe('meetings');
        expect(component.afterCopy).toBe('TRASH');
        expect(el('recordings-archive-counts').getAttribute('aria-label')).toContain('12 copied');
        expect(el('recordings-archive-failures').textContent).toContain('size mismatch');
    });

    it('lists the buckets again on the next edit after a failed listing', () => {
        render(RULE);
        s3.listRoots.mockReturnValue(throwError(() => new Error('offline')));
        component.edit();
        expect(component.bucketsError).toBeTruthy();
        component.cancelEdit();

        s3.listRoots.mockReturnValue(of(['meetings', 'other']));
        component.edit();

        expect(component.buckets).toEqual(['meetings', 'other']);
        expect(component.bucketsError).toBe('');
    });

    it('names users by email in the summary, or counts them until they are read', () => {
        const company = { ...ZOOM, grantKind: 'company' } as ZoomConnection;
        render({ ...RULE, userIds: ['u1', 'u2'] }, [company, BUCKETS], company);
        component.scope.users = [];
        expect(component.usersSummary).toBe('2 chosen users');

        component.scope.users = [{ id: 'u1', email: 'a@acme.io' }, { id: 'u2', email: 'b@acme.io' }] as never;
        expect(component.usersSummary).toBe('a@acme.io, b@acme.io');
    });

    it('draws the contributed choice of users on a company connection only', async () => {
        render(null);
        await fixture.whenStable();
        fixture.detectChanges();
        expect(el('scope-picker')).toBeNull();

        TestBed.resetTestingModule();
        const company = { ...ZOOM, grantKind: 'company' } as ZoomConnection;
        render(null, [company, BUCKETS], company);
        await fixture.whenStable();
        fixture.detectChanges();
        expect(el('scope-picker').textContent).toBe('everyone');
    });

    it('keeps a saved rule\'s users in a build without the choice of them', () => {
        const company = { ...ZOOM, grantKind: 'company' } as ZoomConnection;
        render({ ...RULE, userIds: ['u1'] }, [company, BUCKETS], company, null);
        api.saveArchive.mockReturnValue(of(RULE));
        component.edit();
        component.save();

        expect(api.saveArchive.mock.lastCall[1].userIds).toEqual(['u1']);
    });

    it('says the trash without a delay it does not know', () => {
        render({ ...RULE, trashAfterDays: null as unknown as number });

        expect(component.afterCopySummary).toBe('Moved to the Zoom trash');
    });

    it('opens a saved rule on its summary, and the form only to edit it', () => {
        render(RULE);

        expect(el('recordings-archive-summary').textContent).toContain('meetings/zoom/');
        expect(el('recordings-archive-summary').textContent).toContain('Moved to the Zoom trash, 3 days later');
        expect(el('recordings-archive-save')).toBeNull();

        el('recordings-archive-edit').click();
        fixture.detectChanges();

        expect(el('recordings-archive-summary')).toBeNull();
        expect(el('recordings-archive-save')).not.toBeNull();
        expect(el('recordings-archive-run')).toBeNull();
    });

    it('goes back to the summary after a save', () => {
        render(null);
        component.destinationBucket = 'meetings';
        fixture.detectChanges();
        expect(el('recordings-archive-save').textContent).toContain('Start archiving');
        api.saveArchive.mockReturnValue(of(RULE));

        component.save();
        fixture.detectChanges();

        expect(component.viewing).toBe(true);
        expect(el('recordings-archive-status')).not.toBeNull();
        expect(messages.showSuccess).toHaveBeenCalledWith('Automatic archive started');

        component.edit();
        component.save();
        expect(component.viewing).toBe(true);
        expect(messages.showSuccess).toHaveBeenCalledWith('Automatic archive saved');
    });

    it('drops unsaved edits on Cancel', () => {
        render(RULE);
        component.edit();
        component.destinationPrefix = 'elsewhere/';
        component.intervalHours = 1;

        component.cancelEdit();

        expect(component.viewing).toBe(true);
        expect(component.destinationPrefix).toBe('zoom/');
        expect(component.intervalHours).toBe(6);
    });

    it('pauses from the summary at once, keeping every other setting', () => {
        render(RULE);
        api.saveArchive.mockImplementation((_id, settings) => of({ ...RULE, ...settings } as ArchiveRule));

        component.setEnabled(false);

        expect(api.saveArchive).toHaveBeenCalledTimes(1);

        expect(api.saveArchive).toHaveBeenCalledWith('z1', expect.objectContaining({
            enabled: false, destinationBucket: 'meetings', afterCopy: 'TRASH', intervalHours: 6,
        }));
        expect(component.rule.enabled).toBe(false);
        expect(component.viewing).toBe(true);
    });

    it('puts the switch back on screen when a pause fails', async () => {
        render(RULE);
        const answer = new Subject<ArchiveRule>();
        api.saveArchive.mockReturnValue(answer);
        const input = () => el('recordings-archive-enabled').querySelector('input') as HTMLInputElement;
        await fixture.whenStable();
        fixture.detectChanges();
        expect(input().checked).toBe(true);

        input().click();
        fixture.detectChanges();
        expect(input().checked, 'moved by the click').toBe(false);

        answer.error({ error: { message: 'Nope' } });
        fixture.detectChanges();
        await fixture.whenStable();
        fixture.detectChanges();

        expect(input().checked).toBe(true);
        expect(el('recordings-archive-error').textContent).toContain('Nope');
    });

    it('drops the bucket when the destination changes, and keeps an unlisted saved one only for the saved rule', () => {
        render({ ...RULE, destinationBucket: 'gone' }, [ZOOM, BUCKETS, MORE]);
        component.edit();
        expect(component.buckets).toEqual(['gone', 'meetings', 'other']);

        component.pickDestination('k3');

        expect(component.destinationBucket).toBe('');
        expect(component.buckets).toEqual(['meetings', 'other']);
        expect(component.canSave).toBe(false);
    });

    it('lists the buckets only when the form opens, and not again for the same destination', () => {
        render(RULE, [ZOOM, BUCKETS, MORE]);
        expect(s3.listRoots).not.toHaveBeenCalled();

        component.edit();
        expect(s3.listRoots).toHaveBeenCalledTimes(1);
        api.saveArchive.mockReturnValue(of(RULE));
        component.save();
        component.edit();
        expect(s3.listRoots).toHaveBeenCalledTimes(1);

        component.pickDestination('k3');
        expect(s3.listRoots).toHaveBeenCalledTimes(2);
        component.cancelEdit();
        component.edit();
        expect(s3.listRoots, 'listed for k3, the rule is on k1').toHaveBeenCalledTimes(3);
    });

    it('saves what the form holds, with no user list on a personal connection', () => {
        render(null);
        component.destinationBucket = 'meetings';
        api.saveArchive.mockReturnValue(of(RULE));

        component.save();

        expect(api.saveArchive).toHaveBeenCalledTimes(1);

        expect(api.saveArchive).toHaveBeenCalledWith('z1', expect.objectContaining({
            destinationConnectionId: 'k1', destinationBucket: 'meetings', userIds: null,
            afterCopy: 'KEEP', intervalHours: 24, enabled: true,
        }));
        expect(component.rule).toBe(RULE);
        expect(messages.showSuccess).toHaveBeenCalled();
    });

    it('will not save without a bucket or with no kind chosen', () => {
        render(null);
        expect(component.canSave).toBe(false);

        component.destinationBucket = 'meetings';
        for (const kind of [...component.kinds]) {
            component.toggleKind(kind, false);
        }
        expect(component.canSave).toBe(false);
        component.toggleKind('CHAT', true);
        expect(component.canSave).toBe(true);
    });

    it('will not move to the trash after an emptied or out-of-range number of days', () => {
        render(null);
        component.destinationBucket = 'meetings';
        component.afterCopy = 'TRASH';

        for (const days of [null, -1, 31, 2.5]) {
            component.trashAfterDays = days as number;
            expect(component.canSave, String(days)).toBe(false);
        }
        component.trashAfterDays = 0;
        expect(component.canSave).toBe(true);
        // Keeping recordings in Zoom does not read the field at all.
        component.afterCopy = 'KEEP';
        component.trashAfterDays = null as unknown as number;
        expect(component.canSave).toBe(true);
    });

    it('checks a saved rule now', () => {
        render(RULE);
        api.runArchive.mockReturnValue(of(undefined));

        component.runNow();

        expect(api.runArchive).toHaveBeenCalledTimes(1);

        expect(api.runArchive).toHaveBeenCalledWith('z1');
    });

    it('stops archiving only once confirmed, saying what stays', () => {
        render(RULE);
        api.deleteArchive.mockReturnValue(of(undefined));

        component.askStop();
        fixture.detectChanges();
        expect(api.deleteArchive).not.toHaveBeenCalled();
        expect(el('recordings-archive-confirm-stop').textContent).toContain('Files already copied stay in your bucket');

        component.stop();

        expect(api.deleteArchive).toHaveBeenCalledTimes(1);

        expect(api.deleteArchive).toHaveBeenCalledWith('z1');
        expect(component.rule).toBeNull();
        expect(component.confirming).toBeNull();
        expect(component.buckets, 'the form opens to set one up again').toEqual(['meetings', 'other']);
        expect(component.afterCopy).toBe('KEEP');
    });

    it('takes permanent delete only after "I understand" is ticked and confirmed', () => {
        render(RULE);

        component.setAfterCopy('DELETE');
        fixture.detectChanges();
        expect(component.afterCopy).toBe('TRASH');
        expect(el('recordings-archive-confirm-delete').textContent).toContain('cannot be restored');

        component.confirmDelete();
        expect(component.afterCopy, 'not yet understood').toBe('TRASH');

        component.understood = true;
        component.confirmDelete();
        expect(component.afterCopy).toBe('DELETE');
        expect(component.confirming).toBeNull();

        api.saveArchive.mockReturnValue(of({ ...RULE, afterCopy: 'DELETE' }));
        component.save();
        expect(vi.mocked(api.saveArchive).mock.lastCall[1].afterCopy).toBe('DELETE');
    });

    it('titles the dialog with the question while it asks, and puts the title back after', () => {
        render(RULE);
        const config = TestBed.inject(DynamicDialogConfig);

        component.setAfterCopy('DELETE');
        expect(config.header).toBe('Delete recordings from Zoom permanently?');
        component.cancelConfirm();
        expect(config.header).toBe('Automatic archive');

        component.askStop();
        expect(config.header).toBe(`Remove the automation for ${component.connection.connectionName}?`);
        component.cancelConfirm();
        expect(config.header).toBe('Automatic archive');
    });

    it('asks again each time, and Cancel keeps the earlier choice', () => {
        render(RULE);
        component.setAfterCopy('DELETE');
        component.understood = true;
        component.cancelConfirm();

        expect(component.afterCopy).toBe('TRASH');
        component.setAfterCopy('DELETE');
        expect(component.understood).toBe(false);
    });

    it('keeps a saved delay outside the usual ones choosable', () => {
        render({ ...RULE, trashAfterDays: 14 });
        component.trashAfterDays = 7;

        expect(component.trashDelays.map(d => d.value)).toEqual([0, 1, 7, 14, 30]);
    });

    it('copies every Webex kind once permanent delete is confirmed', () => {
        const webex = { ...ZOOM, connectionId: 'w1', connector: 'webex' } as unknown as Connection;
        render(null, [webex, BUCKETS], webex);
        component.toggleKind('AUDIO', false);

        component.setAfterCopy('DELETE');
        component.understood = true;
        component.confirmDelete();

        expect(component.kindsLocked).toBe(true);
        expect(component.kinds).toEqual(['VIDEO', 'AUDIO', 'TRANSCRIPT']);
    });

    it('does not carry a failed save onto the stop confirmation', () => {
        render(RULE);
        api.saveArchive.mockReturnValue(throwError(() => ({ error: { message: 'Choose at least one kind' } })));
        component.save();

        component.askStop();
        fixture.detectChanges();

        expect(el('recordings-archive-error')).toBeNull();
    });

    it('leaves the deleted count out when the backend sends none', () => {
        render(RULE);

        expect(component.counts).toBe('12 copied, 4 moved to the Zoom trash, 1 failed');
    });

    it('says how the last check went and what it moved, in words', () => {
        render({ ...RULE, lastRunStatus: 'OK', trashed: 3, deleted: 2 });

        expect(el('recordings-archive-status').textContent).toContain('everything copied');
        expect(el('recordings-archive-counts').getAttribute('aria-label'))
            .toBe('So far 12 copied, 3 moved to the Zoom trash, 2 deleted from Zoom, 1 failed');
    });

    it('says why a save failed', () => {
        render(null);
        component.destinationBucket = 'meetings';
        api.saveArchive.mockReturnValue(throwError(() => ({ error: { message: 'Not an owned S3 connection' } })));

        component.save();
        fixture.detectChanges();

        expect(el('recordings-archive-error').textContent).toContain('Not an owned S3 connection');
    });

    it('offers Webex\'s kinds, prefix and recycle bin on a Webex connection', () => {
        const webex = { ...ZOOM, connectionId: 'w1', connector: 'webex' } as unknown as Connection;
        render(null, [webex, BUCKETS], webex);

        expect(component.kindOptions.map(o => o.kind)).toEqual(['VIDEO', 'AUDIO', 'TRANSCRIPT']);
        expect(component.kinds).toEqual(['VIDEO', 'AUDIO', 'TRANSCRIPT']);
        expect(component.destinationPrefix).toBe('webex/');
        expect(fixture.nativeElement.textContent).toContain('Move it to the Webex recycle bin');
        expect(api.archive).toHaveBeenCalledWith('w1');
    });

    it('copies every kind while a Webex recording is to go to the recycle bin, which moves it whole', () => {
        const webex = { ...ZOOM, connectionId: 'w1', connector: 'webex' } as unknown as Connection;
        render(null, [webex, BUCKETS], webex);
        component.destinationBucket = 'meetings';
        component.toggleKind('AUDIO', false);
        expect(component.kinds).toEqual(['VIDEO', 'TRANSCRIPT']);

        component.setAfterCopy('TRASH');
        fixture.detectChanges();

        expect(component.kindsLocked).toBe(true);
        expect(component.kinds).toEqual(['VIDEO', 'AUDIO', 'TRANSCRIPT']);
        expect(el('recordings-archive-kinds-locked').textContent).toContain('Webex removes a whole recording at once');
        component.toggleKind('AUDIO', false);
        expect(component.kinds).toEqual(['VIDEO', 'AUDIO', 'TRANSCRIPT']);

        api.saveArchive.mockImplementation((_id, settings) => of({ ...settings, afterCopy: 'TRASH' } as ArchiveRule));
        component.save();
        expect(vi.mocked(api.saveArchive).mock.lastCall[1].kinds).toEqual(['VIDEO', 'AUDIO', 'TRANSCRIPT']);

        component.setAfterCopy('KEEP');
        component.toggleKind('AUDIO', false);
        expect(component.kinds).toEqual(['VIDEO', 'TRANSCRIPT']);
    });

    it('leaves Zoom\'s kinds free with the trash chosen, since Zoom trashes file by file', () => {
        render(null);
        component.setAfterCopy('TRASH');
        component.toggleKind('CHAT', false);

        expect(component.kindsLocked).toBe(false);
        expect(component.kinds).not.toContain('CHAT');
    });
});
