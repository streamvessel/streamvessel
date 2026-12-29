import { ServerFeatures } from '../../../../service/server-config/server-features.service';
import type { MockedObject } from 'vitest';
import { provideRouter } from '@angular/router';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { NO_ERRORS_SCHEMA } from '@angular/core';
import { By } from '@angular/platform-browser';
import { Observable, of, Subject, throwError } from 'rxjs';
import { map } from 'rxjs/operators';
import { DynamicDialogConfig, DynamicDialogRef } from 'primeng/dynamicdialog';
import { ConfirmationService } from 'primeng/api';
import { ManageAccessComponent } from './manage-access.component';
import { ConnectionShareService } from '../../connectors/s3/backend/connection-share.service';
import { DynamicS3ConnectionService } from '../../service/dynamic-s3-connection.service';
import { AccountService } from '../../../common/service/account.service';
import { ConnectionShare } from '../../service/dto/connection-share';
import { spyObj } from '../../../../../testing/spy-obj';

const share = (over: Partial<ConnectionShare> = {}): ConnectionShare => ({
    shareId: 's1', connectionId: 'c1', recipientEmail: 'bob@acme.io',
    bucket: 'media', keyPrefix: 'reports/', permission: 'WRITE', createdAt: '2026-08-26T10:00:00',
    notifiedAt: null, notifyStatus: 'PENDING', acceptedAt: null, ...over,
});

/** A TestBed of its own: ngOnInit reads config.data and both lookups once, so anything that
 *  changes what they answer has to be in place before the component is built. */
const buildDialog = async (over: {
    data?: unknown;
    account?: Observable<unknown>;
    connectionService?: unknown;
    connections?: Observable<unknown>;
    accountFailed?: boolean;
    list?: Observable<ConnectionShare[]>;
    embedded?: boolean;
    assistant?: boolean;
} = {}) => {
    TestBed.resetTestingModule();
    const shareService = spyObj<ConnectionShareService>('ConnectionShareService', ['list', 'grant', 'updatePermission', 'revoke', 'notify', 'servesHistory']);
    shareService.list.mockReturnValue(over.list ?? of([]));
    shareService.grant.mockReturnValue(of(share()));
    shareService.updatePermission.mockReturnValue(of(share({ permission: 'FULL' })));
    shareService.revoke.mockReturnValue(of(void 0));
    shareService.notify.mockReturnValue(of(void 0));

    const spiedConnections: MockedObject<DynamicS3ConnectionService> = spyObj<DynamicS3ConnectionService>('DynamicS3ConnectionService', ['getConnection', 'listConnections', 'getBuckets']);
    spiedConnections.getConnection.mockReturnValue(of({ connectionId: 'c1', connectionName: 'Acme production' } as any));
    spiedConnections.listConnections.mockReturnValue(((over.connections ?? of([])) as Observable<any>)
        .pipe(map(connections => ({ connections, accountFailed: over.accountFailed ?? false }))));
    spiedConnections.getBuckets.mockReturnValue(of(['media']));
    const connectionService = (over.connectionService ?? spiedConnections) as MockedObject<DynamicS3ConnectionService>;

    // ConfirmDialog's constructor subscribes to requireConfirmation$
    // (primeng-confirmdialog.mjs:301), so a bare confirm-only spy throws on first
    // detectChanges(). The component provides its own ConfirmationService, so this has to
    // go in via overrideComponent — a TestBed provider would be shadowed.
    const confirmation = spyObj<ConfirmationService>('ConfirmationService', ['confirm'], { requireConfirmation$: new Subject() });
    const config = { data: over.data ?? { connectionId: 'c1' } } as DynamicDialogConfig;

    await TestBed.configureTestingModule({
        imports: [ManageAccessComponent],
        providers: [
            provideRouter([]),
            { provide: ConnectionShareService, useValue: shareService },
            { provide: DynamicDialogRef, useValue: { close: vi.fn() } },
            { provide: DynamicDialogConfig, useValue: config },
            { provide: DynamicS3ConnectionService, useValue: connectionService },
            { provide: AccountService, useValue: {
                    getAccountData: () => over.account ?? of({ email: 'me@acme.io' }),
                } },
            { provide: ServerFeatures, useValue: { shown: (feature: string) => feature === 'assistant' && !!over.assistant, servesShareHistory: () => false } },
        ],
        schemas: [NO_ERRORS_SCHEMA],
    })
        .overrideComponent(ManageAccessComponent, { set: { providers: [{ provide: ConfirmationService, useValue: confirmation }] } })
        .compileComponents();

    const fixture = TestBed.createComponent(ManageAccessComponent);
    fixture.componentInstance.embedded = over.embedded ?? false;
    const invited: number[] = [];
    fixture.componentInstance.invitedChange.subscribe(count => invited.push(count));
    fixture.detectChanges();
    return { fixture, component: fixture.componentInstance, shareService, confirmation, connectionService, config, invited };
};

describe('ManageAccessComponent', () => {
    let fixture: ComponentFixture<ManageAccessComponent>;
    let component: ManageAccessComponent;
    let shares: MockedObject<ConnectionShareService>;
    let confirmation: MockedObject<ConfirmationService>;
    let connectionService: MockedObject<DynamicS3ConnectionService>;
    let config: DynamicDialogConfig;

    /** Every banner here is a <small>/<p> the owner reads instead of the outcome they expected,
     *  so the flag alone is not what needs asserting. */
    const rendered = (testid: string): string => (fixture.nativeElement.querySelector(`[data-testid="${testid}"]`)?.textContent ?? '').trim();

    beforeEach(async () => {
        ({ fixture, component, shareService: shares, confirmation, connectionService, config } =
            await buildDialog({ list: of([share()]) }));
    });

    // A recipient's AI service can read what is shared, and the owner is told so.
    it('tells the owner that recipients may use the assistant, where it is offered', async () => {
        const offered = (await buildDialog({ assistant: true })).fixture.nativeElement as HTMLElement;
        expect(offered.querySelector('[data-testid="share-assistant-note"]').textContent).toContain('reach their own AI service');
        const notOffered = (await buildDialog()).fixture.nativeElement as HTMLElement;
        expect(notOffered.querySelector('[data-testid="share-assistant-note"]')).toBeNull();
    });

    // NO_ERRORS_SCHEMA renders an unknown <app-share-list> as an empty element, so nothing else
    // here would notice the dialog dropping it from its imports.
    it('renders the grants through the list component', () => {
        expect(fixture.nativeElement.querySelectorAll('[data-testid="share-row"]').length).toBe(1);
        expect(fixture.nativeElement.querySelector('[data-testid="share-row"]').textContent)
            .toContain('bob@acme.io');
    });

    // The row state and the row controls are wired through six separate bindings on
    // <app-share-list>; each one can be dropped without any other test noticing.
    it('passes the busy and just-granted rows down to the list', () => {
        component.busyShareIds.add('s1');
        fixture.detectChanges();
        expect(fixture.nativeElement.querySelector('[data-testid="share-row"]').classList)
            .toContain('share-row-busy');

        component.busyShareIds.clear();
        component.highlightShareId = 's1';
        fixture.detectChanges();
        expect(fixture.nativeElement.querySelector('[data-testid="share-row"]').classList)
            .toContain('share-row-new');
    });

    it('runs the rendered row controls against the share service', () => {
        fixture.nativeElement.querySelector('[data-testid="share-row-revoke"]').click();
        vi.mocked(confirmation.confirm).mock.lastCall[0].accept();
        expect(shares.revoke).toHaveBeenCalledWith('s1');

        fixture.debugElement.query(By.css('[data-testid="share-row-permission"]'))
            .triggerEventHandler('onChange', { value: 'FULL' });
        expect(shares.updatePermission).toHaveBeenCalledWith('s1', 'FULL', undefined);

        component.shares = [share({ notifyStatus: 'FAILED' })];
        fixture.detectChanges();
        fixture.nativeElement.querySelector('[data-testid="share-row-resend"]').click();
        expect(shares.notify).toHaveBeenCalledWith('s1');
    });

    it('puts the connection name in the dialog header once it arrives', () => {
        expect(config.header).toBe('Share “Acme production”');
    });

    it('rejects your own address, because the server 400 carries no message to relay', () => {
        component.form.patchValue({ recipientEmail: 'ME@acme.io', permission: 'READ' });
        expect(component.form.controls.recipientEmail.errors).toEqual({ selfShare: true });
    });

    // `bkt`, not `b`: BUCKET_NAME_RE (validators.ts:103) demands at least three characters, so a
    // one-letter bucket would fail on the bucket name instead of the length.
    it('refuses a prefix longer than the column will store', () => {
        component.scopeMode = 'folder';
        component.bucket = 'bkt';
        component.prefix = 'x'.repeat(1024);
        component.form.patchValue({ recipientEmail: 'new@acme.io', permission: 'READ' });
        component.submit();
        expect(component.scopeError).toContain('too long');
        expect(shares.grant).not.toHaveBeenCalled();
    });

    it('offers the connection buckets and builds a path from the choice', () => {
        component.scopeMode = 'bucket';
        component.bucket = 'media';
        expect(component.pathValue).toBe('media');

        component.scopeMode = 'folder';
        component.prefix = 'reports/';
        expect(component.pathValue).toBe('media/reports/');

        component.scopeMode = 'connection';
        expect(component.pathValue).toBe('');
    });

    it('falls back to a typed bucket when the connection cannot list them', () => {
        connectionService.getBuckets.mockReturnValue(throwError(() => ({ status: 403 })));
        component.loadBuckets();
        expect(component.bucketsUnavailable).toBe(true);
    });

    it('refuses to grant when the bucket is empty or only whitespace', () => {
        component.scopeMode = 'bucket';
        component.bucket = '';
        component.form.patchValue({ recipientEmail: 'new@acme.io', permission: 'READ' });
        component.submit();
        fixture.detectChanges();
        expect(shares.grant).not.toHaveBeenCalled();
        // Without the rendered message the click is a silent refusal.
        expect(rendered('share-scope-error')).toContain('Choose a bucket');

        component.bucketsUnavailable = true;
        component.bucket = '   ';
        component.submit();
        expect(shares.grant).not.toHaveBeenCalled();
        expect(component.scopeError).toContain('Choose a bucket');
    });

    it('refuses a typed bucket that contains a slash', () => {
        component.scopeMode = 'folder';
        component.bucketsUnavailable = true;
        component.bucket = '/';
        component.prefix = 'photos/';
        component.form.patchValue({ recipientEmail: 'new@acme.io', permission: 'READ' });
        component.submit();
        expect(shares.grant).not.toHaveBeenCalled();
        expect(component.scopeError).toContain('slash');
    });

    // The backend checks the bucket only as @Size(max=255), so nothing downstream refuses this.
    it('refuses a bucket name the backend would store verbatim', () => {
        component.scopeMode = 'bucket';
        component.bucketsUnavailable = true;
        component.bucket = 'MEDIA..x';
        component.form.patchValue({ recipientEmail: 'new@acme.io', permission: 'READ' });
        component.submit();
        fixture.detectChanges();
        expect(shares.grant).not.toHaveBeenCalled();
        expect(rendered('share-scope-error')).toContain('not a valid bucket path');
    });

    it('refuses a folder prefix with a trailing space', () => {
        component.scopeMode = 'folder';
        component.bucket = 'media';
        component.prefix = 'reports/ ';
        component.form.patchValue({ recipientEmail: 'new@acme.io', permission: 'READ' });
        component.submit();
        // parseBucketPath would drop the space, granting reports/ rather than the folder inside it.
        expect(shares.grant).not.toHaveBeenCalled();
        expect(component.scopeError).toContain('space at the end');
    });

    it('refuses a folder prefix that is only slashes or only whitespace', () => {
        component.scopeMode = 'folder';
        component.bucket = 'media';
        component.form.patchValue({ recipientEmail: 'new@acme.io', permission: 'READ' });

        component.prefix = '/';
        component.submit();
        expect(shares.grant).not.toHaveBeenCalled();
        expect(component.scopeError).toContain('folder');

        component.prefix = '   ';
        component.submit();
        expect(shares.grant).not.toHaveBeenCalled();
        expect(component.scopeError).toContain('folder');

        // Refused for the same reason as '/', which it means: accepting it would grant a folder
        // named ' ' that nobody would ever notice and shares never expire.
        component.prefix = ' /';
        component.submit();
        expect(shares.grant).not.toHaveBeenCalled();
        expect(component.scopeError).toContain('folder');
    });

    it('rejects a malformed address', () => {
        component.form.patchValue({ recipientEmail: 'not-an-email' });
        expect(component.form.controls.recipientEmail.errors?.['email']).toBe(true);
    });

    it('grants a whole-connection share with no bucket at all', () => {
        component.form.patchValue({ recipientEmail: 'new@acme.io', permission: 'READ' });
        component.submit();
        expect(shares.grant).toHaveBeenCalledWith({ connectionId: 'c1', recipientEmail: 'new@acme.io', permission: 'READ' });
    });

    it('confirms before an add silently changes an existing grant', () => {
        // The seeded share is bob@acme.io, WRITE, media/reports/
        component.scopeMode = 'folder';
        component.bucket = 'media';
        component.prefix = 'reports/';
        component.form.patchValue({ recipientEmail: 'BOB@ACME.IO', permission: 'READ' });
        component.submit();

        expect(shares.grant).not.toHaveBeenCalled();
        const confirm = vi.mocked(confirmation.confirm).mock.lastCall[0];
        expect(confirm.message).toContain('Read and write');
        expect(confirm.message).toContain('Read only');

        confirm.accept();
        expect(shares.grant).toHaveBeenCalled();
    });

    it('confirms an upsert when the typed folder carries a leading slash', () => {
        component.scopeMode = 'folder';
        component.bucket = 'media';
        component.prefix = '/reports/';
        component.form.patchValue({ recipientEmail: 'bob@acme.io', permission: 'READ' });
        component.submit();

        expect(shares.grant).not.toHaveBeenCalled();
        expect(confirmation.confirm).toHaveBeenCalled();

        vi.mocked(confirmation.confirm).mock.lastCall[0].accept();
        // The wire payload has to agree with the key that was matched, or the server upserts a
        // different row from the one the confirm named.
        expect(shares.grant).toHaveBeenCalledWith({
            connectionId: 'c1', recipientEmail: 'bob@acme.io',
            bucket: 'media', keyPrefix: 'reports/', permission: 'READ',
        });
    });

    it('sends the folder prefix exactly as the server will store it', () => {
        const wire = (prefix: string) => {
            shares.grant.mockClear();
            component.scopeMode = 'folder';
            component.bucket = 'media';
            component.prefix = prefix;
            component.form.patchValue({ recipientEmail: 'new@acme.io', permission: 'READ' });
            component.submit();
            return vi.mocked(shares.grant).mock.lastCall[0];
        };
        // The server's strip is anchored at index 0, so a leading space hides the slash from it.
        // Trimming here would expose the slash, the server would strip it to nothing, and "one
        // folder" would become the whole bucket.
        expect(wire(' /photos')?.keyPrefix).toBe(' /photos');
        // An S3 key may legitimately begin with a space, so ` reports/` is a different folder
        // from `reports/` and must not be quietly turned into it.
        expect(wire(' reports/')?.keyPrefix).toBe(' reports/');
        expect(wire('/reports/')?.keyPrefix).toBe('reports/');
    });

    it('does nothing when the grant is identical', () => {
        component.scopeMode = 'folder';
        component.bucket = 'media';
        component.prefix = 'reports/';
        component.form.patchValue({ recipientEmail: 'bob@acme.io', permission: 'WRITE' });
        component.submit();
        fixture.detectChanges();
        expect(shares.grant).not.toHaveBeenCalled();
        expect(confirmation.confirm).not.toHaveBeenCalled();
        expect(component.alreadyHasAccess).toBe(true);
        // Unrendered, this is a click that does nothing and says nothing.
        expect(rendered('share-already')).toContain('already have exactly this access');
    });

    it('grants without a confirm when the scope is new', () => {
        component.scopeMode = 'folder';
        component.bucket = 'media';
        component.prefix = 'other/';
        component.form.patchValue({ recipientEmail: 'bob@acme.io', permission: 'READ' });
        component.submit();
        expect(confirmation.confirm).not.toHaveBeenCalled();
        expect(shares.grant).toHaveBeenCalled();
    });

    it('leaves the email field pristine after a successful share, so it is not painted invalid', () => {
        // patchValue does NOT mark a control dirty — only typing or markAsDirty() does, and the
        // bug needs dirty set. Setting the value alone makes this test pass against the broken
        // code and the mutation check never goes red.
        component.form.controls.recipientEmail.setValue('new@acme.io');
        component.form.controls.recipientEmail.markAsDirty();
        component.form.controls.recipientEmail.markAsTouched();
        component.form.patchValue({ permission: 'READ' });
        component.submit();
        expect(component.form.controls.recipientEmail.value).toBe('');
        expect(component.form.controls.recipientEmail.dirty).toBe(false);
        expect(component.form.controls.recipientEmail.touched).toBe(false);
    });

    it('reports a missing email instead of swallowing the click', () => {
        component.form.patchValue({ recipientEmail: '', permission: 'READ' });
        component.submit();
        expect(shares.grant).not.toHaveBeenCalled();
        expect(component.form.controls.recipientEmail.touched).toBe(true);
        expect(component.form.controls.recipientEmail.errors?.['required']).toBe(true);
    });

    it('keeps Share usable when the account lookup returns no email', async () => {
        // An account with no email address is answered, not refused — the lookup succeeded and
        // there is simply nothing to compare a self-share against.
        const dialog = await buildDialog({ account: of({}) });
        expect(dialog.component.identityReady).toBe(true);

        dialog.component.form.patchValue({ recipientEmail: 'new@acme.io', permission: 'READ' });
        dialog.component.submit();
        expect(dialog.shareService.grant).toHaveBeenCalled();
    });

    it('keeps the list rendered while a row is changing', () => {
        const pending = new Subject<any>();
        shares.updatePermission.mockReturnValue(pending);
        component.changePermission(share(), 'FULL');

        expect(component.busyShareIds.has('s1')).toBe(true);
        expect(component.loading).toBe(false);
        expect(component.shares.length).toBe(1);

        pending.next(share({ permission: 'FULL' }));
        pending.complete();
        expect(component.busyShareIds.has('s1')).toBe(false);
    });

    it('keeps every in-flight row busy, not just the last one started', () => {
        const slow = new Subject<any>();
        shares.updatePermission.mockReturnValue(slow);
        component.changePermission(share({ shareId: 's1' }), 'FULL');

        shares.notify.mockReturnValue(new Subject<any>());
        component.resend(share({ shareId: 's2' }));
        expect(component.busyShareIds.has('s1')).toBe(true);
        expect(component.busyShareIds.has('s2')).toBe(true);

        slow.next(share({ permission: 'FULL' }));
        slow.complete();
        // s2 is still in flight: re-enabling its controls here invites a second request on it.
        expect(component.busyShareIds.has('s1')).toBe(false);
        expect(component.busyShareIds.has('s2')).toBe(true);
    });

    it('shows the spinner only for the first load, not for refreshes', () => {
        expect(component.loading).toBe(false);
        const slow = new Subject<any>();
        shares.list.mockReturnValue(slow);
        component.reload();
        expect(component.loading).toBe(false);
        slow.next([share()]);
        slow.complete();
    });

    it('shows the spinner, not the empty state, while the first list is still in flight', async () => {
        const dialog = await buildDialog({ list: new Subject<ConnectionShare[]>() });
        const el = dialog.fixture.nativeElement;

        expect(el.querySelector('[data-testid="share-loading"]')).toBeTruthy();
        // "Nobody else has access to this connection yet" under a list that has not arrived reads
        // as an answer, and it is the state in which a re-grant skips the upsert confirm.
        expect(el.querySelector('[data-testid="share-empty"]')).toBeNull();
    });

    // Rendering is the whole point of these three: an unrendered failure re-enables the button
    // with no message, and the owner walks away believing the share went through.
    it('distinguishes a transport failure from a rejected share', () => {
        shares.grant.mockReturnValue(throwError(() => ({ status: 0 })));
        component.form.patchValue({ recipientEmail: 'new@acme.io', permission: 'READ' });
        component.submit();
        fixture.detectChanges();
        expect(component.submitFailure).toBe('transport');
        expect(rendered('share-error')).toContain('check your connection');

        shares.grant.mockReturnValue(throwError(() => ({ status: 400 })));
        component.form.patchValue({ recipientEmail: 'new@acme.io' });
        component.submit();
        fixture.detectChanges();
        expect(component.submitFailure).toBe('rejected');
        expect(rendered('share-error')).toContain('rejected this share');
    });

    it('reads a 5xx as a transport failure, not a rejected share', () => {
        shares.grant.mockReturnValue(throwError(() => ({ status: 503 })));
        component.form.patchValue({ recipientEmail: 'new@acme.io', permission: 'READ' });
        component.submit();
        fixture.detectChanges();
        expect(component.submitFailure).toBe('transport');
        // "The server rejected this share" would send the owner off to change their input, when
        // retrying is the thing that helps.
        expect(rendered('share-error')).toContain('check your connection');
    });

    it('tells the owner a rate limit is a rate limit, not a rejection', () => {
        shares.grant.mockReturnValue(throwError(() => ({ status: 429 })));
        component.form.patchValue({ recipientEmail: 'new@acme.io', permission: 'READ' });
        component.submit();
        fixture.detectChanges();
        expect(component.submitFailure).toBe('rateLimited');
        expect(rendered('share-error')).toContain('Try again later');
    });

    it('disables Share while a grant is in flight', () => {
        shares.grant.mockReturnValue(new Subject<any>());
        component.form.patchValue({ recipientEmail: 'new@acme.io', permission: 'READ' });
        component.submit();
        fixture.detectChanges();
        expect(fixture.nativeElement.querySelector('[data-testid="share-submit"]').disabled).toBe(true);
    });

    it('offers a retry when the list could not be loaded, never an empty state', () => {
        shares.list.mockReturnValue(throwError(() => ({ status: 500 })));
        component.reload();
        fixture.detectChanges();
        expect(component.loadFailed).toBe(true);
        expect(component.shares).toEqual([]);
        expect(fixture.nativeElement.querySelector('[data-testid="share-load-retry"]')).toBeTruthy();
        // "Nobody else has access" because a fetch failed reads as "the grants are gone".
        expect(fixture.nativeElement.querySelector('[data-testid="share-empty"]')).toBeNull();
    });

    it('keeps reporting the failure while a retry is still running', () => {
        shares.list.mockReturnValue(throwError(() => ({ status: 500 })));
        component.reload();
        shares.list.mockReturnValue(new Subject<any>());
        component.reload();
        fixture.detectChanges();

        // The list GET has no SKIP_RETRY, so it sits in the interceptor's backoff for ~30s.
        expect(fixture.nativeElement.querySelector('[data-testid="share-empty"]')).toBeNull();
        expect(fixture.nativeElement.querySelector('[data-testid="share-load-failed"]')).toBeTruthy();
    });

    it('refuses to share while the list could not be loaded', () => {
        shares.list.mockReturnValue(throwError(() => ({ status: 500 })));
        component.reload();
        component.form.patchValue({ recipientEmail: 'bob@acme.io', permission: 'READ' });
        component.submit();
        expect(shares.grant).not.toHaveBeenCalled();

        fixture.detectChanges();
        expect(fixture.nativeElement.querySelector('[data-testid="share-submit"]').disabled).toBe(true);
    });

    it('refuses to share while a reload is still in flight', () => {
        shares.list.mockReturnValue(new Subject<any>());
        component.reload();
        component.form.patchValue({ recipientEmail: 'bob@acme.io', permission: 'READ' });
        component.submit();
        expect(shares.grant).not.toHaveBeenCalled();

        fixture.detectChanges();
        expect(fixture.nativeElement.querySelector('[data-testid="share-submit"]').disabled).toBe(true);
    });

    it('refuses to share while a row action is still in flight', () => {
        shares.revoke.mockReturnValue(new Subject<any>());
        component.revoke(share());
        vi.mocked(confirmation.confirm).mock.lastCall[0].accept();

        // `shares` still holds the row the DELETE is removing. Matching against it reports
        // "they already have exactly this access" and grants nothing, leaving bob with neither.
        component.scopeMode = 'folder';
        component.bucket = 'media';
        component.prefix = 'reports/';
        component.form.patchValue({ recipientEmail: 'bob@acme.io', permission: 'WRITE' });
        component.submit();
        expect(shares.grant).not.toHaveBeenCalled();
        expect(component.alreadyHasAccess).toBe(false);

        fixture.detectChanges();
        expect(fixture.nativeElement.querySelector('[data-testid="share-submit"]').disabled).toBe(true);
    });

    it('refuses to share before the connection scope has loaded', async () => {
        const dialog = await buildDialog({
            connectionService: {
                getConnection: () => new Subject<any>(),
                getBuckets: () => of(['media']),
            },
        });
        dialog.component.form.patchValue({ recipientEmail: 'new@acme.io', permission: 'READ' });
        dialog.component.submit();
        // scopeMode is still the untouched 'connection' default. On a scoped connection one click
        // here grants every bucket instead of the one folder the connection is configured for.
        expect(dialog.shareService.grant).not.toHaveBeenCalled();

        dialog.fixture.detectChanges();
        expect(dialog.fixture.nativeElement.querySelector('[data-testid="share-submit"]').disabled).toBe(true);
    });

    it('keeps Share closed when the connection could not be read at all', async () => {
        const dialog = await buildDialog({
            connectionService: {
                getConnection: () => throwError(() => ({ status: 500 })),
                getBuckets: () => of(['media']),
            },
        });
        dialog.component.form.patchValue({ recipientEmail: 'new@acme.io', permission: 'READ' });
        dialog.component.submit();
        // Nothing named a scope, so falling open would share every bucket of a connection whose
        // own scope is unknown.
        expect(dialog.shareService.grant).not.toHaveBeenCalled();
        // A disabled button with no reason next to it is a dead end.
        dialog.fixture.detectChanges();
        expect(dialog.fixture.nativeElement.querySelector('[data-testid="share-connection-failed"]').textContent)
            .toContain('could not load this connection');
    });

    it('reports a level change that did not go through', () => {
        shares.updatePermission.mockReturnValue(throwError(() => ({ status: 500 })));
        component.changePermission(share(), 'FULL');
        expect(component.actionFailed).toBe(true);
    });

    it('reports a revoke that did not go through', () => {
        shares.revoke.mockReturnValue(throwError(() => ({ status: 500 })));
        component.revoke(share());
        vi.mocked(confirmation.confirm).mock.lastCall[0].accept();
        expect(component.actionFailed).toBe(true);
    });

    it('asks the backend to notify again, and reloads the list', () => {
        component.resend(share({ shareId: 's2', notifyStatus: 'FAILED' }));
        expect(shares.notify).toHaveBeenCalledWith('s2');
        expect(shares.list).toHaveBeenCalledTimes(2);
    });

    it('reports a resend that did not go through', () => {
        shares.notify.mockReturnValue(throwError(() => ({ status: 500 })));
        component.resend(share());
        expect(component.actionFailed).toBe(true);
    });

    it('leaves a resend the email limit refused to the row, without a failure banner', () => {
        shares.notify.mockReturnValue(throwError(() => ({ status: 429, error: { errorCode: 'InvitationResendsUsedUpToday' } })));
        component.resend(share());
        expect(component.actionFailed).toBe(false);
        expect(shares.list).toHaveBeenCalledTimes(2);
    });

    it('still reports any other 429 on a resend', () => {
        shares.notify.mockReturnValue(throwError(() => ({ status: 429 })));
        component.resend(share());
        expect(component.actionFailed).toBe(true);
    });

    it('says the invitation email was not sent only when the limit held back this grant', () => {
        shares.grant.mockReturnValue(of(share({ shareId: 's9', recipientEmail: 'new@acme.io',
            invitationResendAvailableAt: '2999-01-01T00:00:00Z', invitationEmailWithheld: true })));
        component.form.patchValue({ recipientEmail: 'new@acme.io', permission: 'READ' });
        component.submit();
        expect(component.lastGranted).toContain('The invitation email was not sent');

        // A further scope on an invitation already emailed: no email was due, so none was withheld.
        shares.grant.mockReturnValue(of(share({ shareId: 's9', recipientEmail: 'new@acme.io',
            invitationResendAvailableAt: '2999-01-01T00:00:00Z', invitationEmailWithheld: false })));
        component.form.patchValue({ recipientEmail: 'new@acme.io', permission: 'READ' });
        component.submit();
        expect(component.lastGranted).not.toContain('not sent');
    });

    it('refuses to submit before the account email arrives, since the 400 carries no message', () => {
        component.identityReady = false;
        component.form.patchValue({ recipientEmail: 'new@acme.io', permission: 'READ' });
        component.submit();
        expect(shares.grant).not.toHaveBeenCalled();
    });

    it('clears an earlier failure once a grant succeeds', () => {
        shares.updatePermission.mockReturnValue(throwError(() => ({ status: 500 })));
        component.changePermission(share(), 'FULL');
        expect(component.actionFailed).toBe(true);

        component.form.patchValue({ recipientEmail: 'new@acme.io', permission: 'READ' });
        component.submit();
        expect(component.actionFailed).toBe(false);
    });

    it('keeps an earlier failure visible when a revoke confirm is cancelled', () => {
        shares.updatePermission.mockReturnValue(throwError(() => ({ status: 500 })));
        component.changePermission(share(), 'FULL');
        expect(component.actionFailed).toBe(true);

        component.revoke(share());
        // Opening and dismissing the confirm makes no request, so it must not erase the report.
        expect(component.actionFailed).toBe(true);
        expect(shares.revoke).not.toHaveBeenCalled();
    });

    it('ignores a stale list failure that lands after a newer load succeeded', () => {
        const stale = new Subject<any>();
        shares.list.mockReturnValue(stale);
        component.reload();
        shares.list.mockReturnValue(of([share()]));
        component.reload();

        stale.error({ status: 500 });
        expect(component.loadFailed).toBe(false);
        expect(component.shares.length).toBe(1);
    });

    it('ignores a stale list that lands after a newer load succeeded', () => {
        const stale = new Subject<any>();
        shares.list.mockReturnValue(stale);
        component.reload();
        shares.list.mockReturnValue(of([share({ shareId: 's9' })]));
        component.reload();

        // A superseded response can still be in the interceptor's ~30s backoff. Letting it win
        // replaces a fresher list, and the upsert confirm then matches against dead rows.
        stale.next([share({ shareId: 'sOld' })]);
        expect(component.shares.map(s => s.shareId)).toEqual(['s9']);
    });

    it('still allows a share when the account lookup fails, rather than disabling it forever', async () => {
        const dialog = await buildDialog({ account: throwError(() => ({ status: 500 })) });
        expect(dialog.component.identityReady).toBe(true);
    });

    it('renders the failure banners it sets, not just the flags', () => {
        component.loadFailed = false;
        component.actionFailed = true;
        fixture.detectChanges();
        expect(fixture.nativeElement.querySelector('[data-testid="share-action-failed"]')).toBeTruthy();

        component.loadFailed = true;
        fixture.detectChanges();
        // Contradictory together: "here is the current list" under "could not load the list".
        expect(fixture.nativeElement.querySelector('[data-testid="share-action-failed"]')).toBeNull();
        expect(fixture.nativeElement.querySelector('[data-testid="share-load-failed"]')).toBeTruthy();
    });

    it('reports what was granted and highlights the row', () => {
        shares.grant.mockReturnValue(of(share({ shareId: 's9', recipientEmail: 'new@acme.io' })));
        component.scopeMode = 'bucket';
        component.bucket = 'media';
        component.form.patchValue({ recipientEmail: 'new@acme.io', permission: 'READ' });
        component.submit();
        fixture.detectChanges();

        expect(component.lastGranted).toContain('new@acme.io');
        expect(component.lastGranted).toContain('read only');
        expect(component.highlightShareId).toBe('s9');
        expect(rendered('share-granted')).toContain('new@acme.io');
    });

    it('drops the success banner once a row action contradicts it', () => {
        shares.grant.mockReturnValue(of(share({ shareId: 's9', recipientEmail: 'new@acme.io' })));
        component.form.patchValue({ recipientEmail: 'new@acme.io', permission: 'READ' });
        component.submit();
        expect(component.lastGranted).toBeTruthy();

        component.revoke(share());
        vi.mocked(confirmation.confirm).mock.lastCall[0].accept();
        fixture.detectChanges();

        // "Shared … with bob@…" over a list the revoke just removed bob from.
        expect(component.lastGranted).toBeNull();
        expect(component.highlightShareId).toBeNull();
        expect(fixture.nativeElement.querySelector('[data-testid="share-granted"]')).toBeNull();
    });

    it('drops the submit-time messages once a row action contradicts them', () => {
        component.scopeMode = 'folder';
        component.bucket = 'media';
        component.prefix = 'reports/';
        component.form.patchValue({ recipientEmail: 'bob@acme.io', permission: 'WRITE' });
        component.submit();
        expect(component.alreadyHasAccess).toBe(true);

        component.revoke(share());
        vi.mocked(confirmation.confirm).mock.lastCall[0].accept();
        fixture.detectChanges();
        // "They already have exactly this access" over a list that no longer holds the grant.
        expect(component.alreadyHasAccess).toBe(false);
        expect(fixture.nativeElement.querySelector('[data-testid="share-already"]')).toBeNull();

        shares.grant.mockReturnValue(throwError(() => ({ status: 400 })));
        component.form.patchValue({ recipientEmail: 'new@acme.io' });
        component.submit();
        expect(component.submitFailure).toBe('rejected');

        component.resend(share());
        fixture.detectChanges();
        expect(component.submitFailure).toBeNull();
        expect(fixture.nativeElement.querySelector('[data-testid="share-error"]')).toBeNull();
    });

    it('renders the disabled Share button and the required message for an empty email', () => {
        component.form.controls.recipientEmail.setValue('');
        component.form.controls.recipientEmail.markAsTouched();
        fixture.detectChanges();
        const btn = fixture.nativeElement.querySelector('[data-testid="share-submit"]');
        expect(btn.disabled).toBe(true);
        expect(fixture.nativeElement.textContent).toContain('Enter the email address to share with');
    });

    it('describes the chosen level against the chosen scope', () => {
        component.scopeMode = 'bucket';
        component.bucket = 'media';
        component.form.patchValue({ permission: 'READ' });
        fixture.detectChanges();
        expect(component.levelCaption).toContain('s3://media');
        expect(component.levelCaption).toContain("can't");
        expect(rendered('share-level-caption')).toContain('s3://media');

        component.form.patchValue({ permission: 'FULL' });
        fixture.detectChanges();
        expect(component.levelCaption).toContain('delete');
        expect(rendered('share-level-caption')).toContain('delete');
    });

    it('says Upload only lets them add files and nothing else', () => {
        component.scopeMode = 'bucket';
        component.bucket = 'media';
        component.form.patchValue({ permission: 'WRITE_ONLY' });
        expect(component.levelCaption).toBe("They can add files to s3://media. They can't see, open, replace "
            + 'or delete what is there, or share it.');
    });

    it('suggests one folder when Upload only would reach the whole connection', () => {
        component.scopeMode = 'connection';
        component.form.patchValue({ permission: 'WRITE_ONLY' });
        fixture.detectChanges();
        expect(fixture.nativeElement.textContent).toContain('Usually you’d pick one folder for this.');

        component.form.patchValue({ permission: 'READ' });
        fixture.detectChanges();
        expect(fixture.nativeElement.textContent).not.toContain('Usually you’d pick one folder');
    });

    // Grants add up: Read only on the bucket and Upload only on a folder in it make Read and write there.
    it('says what a grant above this place adds up to here', () => {
        component.shares = [share({ recipientEmail: 'bob@acme.io', bucket: 'media', keyPrefix: '', permission: 'READ' })];
        component.scopeMode = 'folder';
        component.bucket = 'media';
        component.prefix = 'drop/';
        component.form.patchValue({ recipientEmail: 'Bob@acme.io', permission: 'WRITE_ONLY' });
        fixture.detectChanges();
        expect(rendered('share-merge-note'))
            .toBe('They already have Read only on s3://media, so here they will have Read and write.');

        component.form.patchValue({ permission: 'FULL' });
        fixture.detectChanges();
        expect(fixture.nativeElement.querySelector('[data-testid="share-merge-note"]')).toBeNull();
    });
});

// A second TestBed, because prefillPath is read once in ngOnInit and the shared setup above
// creates the component without it.
describe('ManageAccessComponent opened from a folder', () => {

    it('embedded, reports the people invited to the folder each time the list is read', async () => {
        const { component, shareService, invited } = await buildDialog({
            embedded: true,
            data: { connectionId: 'c1', prefillPath: 'media/reports/' },
            list: of([share(), share({ shareId: 's2', publicLinkId: 'l1' }), share({ shareId: 's3', keyPrefix: 'other/' })]),
        });
        expect(invited).toEqual([1]);

        shareService.list.mockReturnValue(of([]));
        component.reload();
        expect(invited).toEqual([1, 0]);
    });

    it('reports nothing when it is its own dialog, or when the list could not be read', async () => {
        expect((await buildDialog({ list: of([share()]) })).invited).toEqual([]);
        const failed = await buildDialog({ embedded: true, data: { connectionId: 'c1', prefillPath: 'media/reports/' },
            list: throwError(() => ({ status: 500 })) });
        expect(failed.invited).toEqual([]);
    });

    it('defaults to that folder', async () => {
        const { component } = await buildDialog({ data: { connectionId: 'c1', prefillPath: 'media/reports/' } });
        expect(component.scopeMode).toBe('folder');
        expect(component.bucket).toBe('media');
        expect(component.prefix).toBe('reports/');
    });

    it('defaults a prefix-scoped connection to its own prefix, not the whole bucket', async () => {
        const { component } = await buildDialog({
            data: { connectionId: 'c1' },
            connectionService: {
                getConnection: () => of({ connectionId: 'c1', connectionName: 'Acme', bucketPath: 'media/team/' }),
                getBuckets: () => of(['media']),
            },
        });
        // The owner's own credentials stop at media/team/, so defaulting to the bucket offers
        // more than they hold.
        expect(component.scopeMode).toBe('folder');
        expect(component.bucket).toBe('media');
        expect(component.prefix).toBe('team/');
    });

    it('still defaults to that folder, and stays usable, when the connection cannot be fetched', async () => {
        const { component, shareService } = await buildDialog({
            data: { connectionId: 'c1', prefillPath: 'media/reports/' },
            connectionService: {
                getConnection: () => throwError(() => ({ status: 500 })),
                getBuckets: () => of(['media']),
            },
        });
        // Dropping back to "Whole connection" would offer every bucket to someone who asked to
        // share one folder.
        expect(component.scopeMode).toBe('folder');
        expect(component.bucket).toBe('media');
        // No connection means no bucket list either; without the typed fallback the picker is
        // an empty dead end.
        expect(component.bucketsUnavailable).toBe(true);

        // The scope came from the caller, not the connection, so the failure need not close the
        // dialog down the way it does when nothing named a scope.
        component.form.patchValue({ recipientEmail: 'new@acme.io', permission: 'READ' });
        component.submit();
        expect(shareService.grant).toHaveBeenCalled();
    });
});

// A third TestBed: the sharing page opens the dialog with no connection at all, so the picker is
// the only thing that can name one, and nothing may be fetched or matched before it does.
describe('ManageAccessComponent opened without a connection', () => {

    const owned = [
        { connectionId: 'c1', connectionName: 'Acme production', owned: true, type: 'cloud' },
        // No `owned` at all: it is response-only and absent wherever the caller is the only
        // possible owner, so an `owned === true` filter would drop this one.
        { connectionId: 'c2', connectionName: 'Acme staging', type: 'cloud' },
        { connectionId: 'c3', connectionName: 'Shared with me', owned: false, type: 'cloud' },
    ];

    const pick = (fixture: ComponentFixture<ManageAccessComponent>, connectionId: string) => {
        fixture.debugElement.query(By.css('[data-testid="share-connection-picker"]'))
            .triggerEventHandler('onChange', { value: connectionId });
        fixture.detectChanges();
    };

    it('renders the picker and fetches nothing about a connection until one is chosen', async () => {
        const dialog = await buildDialog({ data: {}, connections: of(owned) });

        expect(dialog.fixture.nativeElement.querySelector('[data-testid="share-connection-picker"]')).toBeTruthy();
        // Any of these with `undefined` is a request the server answers wrongly or not at all —
        // and `list(undefined)` answers with every grant on every connection.
        expect(dialog.connectionService.getConnection).not.toHaveBeenCalled();
        expect(dialog.connectionService.getBuckets).not.toHaveBeenCalled();
        expect(dialog.shareService.list).not.toHaveBeenCalled();

        // The refusal is on reload() itself, not only on its caller: the retry button reaches it
        // too, and one unscoped list is enough to put another connection's grants in `shares`.
        dialog.component.reload();
        expect(dialog.shareService.list).not.toHaveBeenCalled();
    });

    it('frees the Share button when a grant answers after the connection was switched', async () => {
        const owned = [{ connectionId: 'c1', connectionName: 'Acme production', type: 'cloud' },
            { connectionId: 'c2', connectionName: 'Beta staging', type: 'cloud' }];
        const pending = new Subject<any>();
        const { component, shareService } = await buildDialog({ data: {}, connections: of(owned) });
        shareService.grant.mockReturnValue(pending);

        component.onConnectionChange('c1');
        component.form.patchValue({ recipientEmail: 'new@acme.io', permission: 'READ' });
        component.submit();
        expect(component.submitting).toBe(true);

        // The dropdown stays live while a grant is in flight.
        component.onConnectionChange('c2');
        pending.error({ status: 500 });

        expect(component.submitting).toBe(false);
    });

    it('ignores a superseded connection load that lands after the same connection is reselected', async () => {
        const owned = [{ connectionId: 'c1', connectionName: 'Acme production', type: 'cloud' },
            { connectionId: 'c2', connectionName: 'Beta staging', type: 'cloud' }];
        const first = new Subject<any>();
        const connectionService = spyObj<DynamicS3ConnectionService>('DynamicS3ConnectionService', ['getConnection', 'listConnections', 'getBuckets']);
        connectionService.listConnections.mockReturnValue(of({ connections: owned, accountFailed: false }) as any);
        connectionService.getBuckets.mockReturnValue(of(['media']));
        // c1 is asked for twice; only the first call is left hanging.
        let c1Calls = 0;
        connectionService.getConnection.mockImplementation((id: string) => {
            if (id !== 'c1')
                return of({ connectionId: id, connectionName: 'Beta staging' } as any);
            return (c1Calls++ === 0 ? first : of({ connectionId: 'c1', connectionName: 'Acme production' })) as any;
        });

        const { component } = await buildDialog({ data: {}, connectionService });
        component.onConnectionChange('c1');
        component.onConnectionChange('c2');
        component.onConnectionChange('c1');

        expect(component.connectionReady).toBe(true);

        // The abandoned first load finally gives up, still carrying the id now selected.
        first.error({ status: 500 });

        expect(component.connectionReady).toBe(true);
        expect(component.connectionUnreadable).toBe(false);
    });

    it('offers the connections the user owns, keeping the ones that carry no owned flag', async () => {
        const dialog = await buildDialog({ data: {}, connections: of(owned) });
        expect(dialog.component.ownedConnections.map(c => c.connectionId)).toEqual(['c1', 'c2']);
    });

    // Sharing grants a key. A connector signed in to instead has nothing to hand over,
    // so it must not be offerable here.
    it('leaves out a connection from a connector with no keys', async () => {
        const mixed = [...owned, { connectionId: 'g1', connectionName: 'My repos',
                connector: 'github', account: 'octocat', owned: true, type: 'cloud' }];
        const dialog = await buildDialog({ data: {}, connections: of(mixed) });
        expect(dialog.component.ownedConnections.map(c => c.connectionId)).toEqual(['c1', 'c2']);
    });

    it('loads the chosen connection, its buckets and its grants', async () => {
        const dialog = await buildDialog({ data: {}, connections: of(owned) });
        dialog.connectionService.getConnection.mockImplementation((id: string) => of({ connectionId: id, connectionName: 'Acme staging' } as any));
        dialog.shareService.list.mockReturnValue(of([share({ connectionId: 'c2' })]));

        pick(dialog.fixture, 'c2');

        expect(dialog.connectionService.getConnection).toHaveBeenCalledWith('c2');
        expect(dialog.connectionService.getBuckets).toHaveBeenCalledWith('c2');
        expect(dialog.shareService.list).toHaveBeenCalledWith('c2');
        expect(dialog.component.buckets).toEqual(['media']);
        expect(dialog.component.shares.length).toBe(1);
        expect(dialog.config.header).toBe('Share “Acme staging”');
    });

    it('never matches a grant that belongs to a different connection', async () => {
        const dialog = await buildDialog({ data: {}, connections: of(owned) });
        // The same person at the same scope, on a connection the picker is not showing. Scoping
        // the list is the only thing keeping it out: the upsert match carries no connection id.
        dialog.shareService.list.mockImplementation((id?: string) => of(id === 'c2' ? [] : [share({ shareId: 'sOther', connectionId: 'c1' })]));
        pick(dialog.fixture, 'c2');

        dialog.component.scopeMode = 'folder';
        dialog.component.bucket = 'media';
        dialog.component.prefix = 'reports/';
        dialog.component.form.patchValue({ recipientEmail: 'bob@acme.io', permission: 'WRITE' });
        dialog.component.submit();

        // Same level as the other connection's grant: a leaked match reads as "nothing to do".
        expect(dialog.component.alreadyHasAccess).toBe(false);
        expect(dialog.shareService.grant).toHaveBeenCalled();

        dialog.shareService.grant.mockClear();
        dialog.component.form.patchValue({ recipientEmail: 'bob@acme.io', permission: 'READ' });
        dialog.component.submit();

        // A different level: a leaked match offers to replace a grant on the other connection.
        expect(dialog.confirmation.confirm).not.toHaveBeenCalled();
        expect(dialog.shareService.grant).toHaveBeenCalledWith({
            connectionId: 'c2', recipientEmail: 'bob@acme.io',
            bucket: 'media', keyPrefix: 'reports/', permission: 'READ',
        });
    });

    it('keeps Share closed until a connection is chosen', async () => {
        const dialog = await buildDialog({ data: {}, connections: of(owned) });
        dialog.component.form.patchValue({ recipientEmail: 'new@acme.io', permission: 'READ' });
        dialog.component.submit();
        expect(dialog.shareService.grant).not.toHaveBeenCalled();

        dialog.fixture.detectChanges();
        expect(dialog.fixture.nativeElement.querySelector('[data-testid="share-submit"]').disabled).toBe(true);

        pick(dialog.fixture, 'c2');
        dialog.component.form.patchValue({ recipientEmail: 'new@acme.io', permission: 'READ' });
        dialog.fixture.detectChanges();
        expect(dialog.fixture.nativeElement.querySelector('[data-testid="share-submit"]').disabled).toBe(false);
    });

    it('drops the previous connection when the choice changes', async () => {
        const dialog = await buildDialog({ data: {}, connections: of(owned) });
        dialog.shareService.list.mockReturnValue(of([share()]));
        pick(dialog.fixture, 'c1');
        expect(dialog.component.shares.length).toBe(1);
        expect(dialog.component.buckets).toEqual(['media']);
        dialog.component.lastGranted = 'Shared s3://media with bob@acme.io at WRITE.';
        dialog.component.alreadyHasAccess = true;

        // The second connection answers nothing yet, so anything still on screen is the first's.
        dialog.connectionService.getConnection.mockReturnValue(new Subject<any>());
        dialog.connectionService.getBuckets.mockReturnValue(new Subject<any>());
        dialog.shareService.list.mockReturnValue(new Subject<any>());
        pick(dialog.fixture, 'c2');

        expect(dialog.component.shares).toEqual([]);
        expect(dialog.component.buckets).toEqual([]);
        expect(dialog.component.connectionReady).toBe(false);
        expect(dialog.component.lastGranted).toBeNull();
        expect(dialog.component.alreadyHasAccess).toBe(false);
        expect(dialog.config.header).toBe('Share connection');
        expect(dialog.fixture.nativeElement.querySelector('[data-testid="share-submit"]').disabled).toBe(true);
    });

    it('says so when the user owns nothing to share, rather than showing an empty picker', async () => {
        const dialog = await buildDialog({
            data: {},
            connections: of([{ connectionId: 'c3', connectionName: 'Shared with me', owned: false }]),
        });
        expect(dialog.fixture.nativeElement.querySelector('[data-testid="share-no-connections"]').textContent)
            .toContain('no connection of your own');
    });

    // The extension lists device connections beside the account's. Their keys never leave the
    // browser, so the backend has no record to grant against.
    it('leaves out connections stored on this device, typed or saved before the type existed', async () => {
        const mixed = [...owned,
            { connectionId: 'd1', connectionName: 'On this laptop', type: 'local' },
            { connectionId: 'l1', connectionName: 'Saved long ago' }];
        const dialog = await buildDialog({ data: {}, connections: of(mixed) });
        expect(dialog.component.ownedConnections.map(c => c.connectionId)).toEqual(['c1', 'c2']);
    });

    it('points at moving a connection to the account when every one is on this device', async () => {
        const dialog = await buildDialog({
            data: {},
            connections: of([{ connectionId: 'd1', connectionName: 'On this laptop', type: 'local' }]),
        });
        const root: HTMLElement = dialog.fixture.nativeElement;
        expect(root.querySelector('[data-testid="share-device-only"]').textContent)
            .toContain('Move one to your account');
        expect(root.querySelector('[data-testid="share-no-connections"]')).toBeNull();
    });

    // The extension still lists this device when the account fails; that is not an empty account.
    it('says the connections could not be loaded when only the account half failed', async () => {
        const dialog = await buildDialog({
            data: {}, accountFailed: true,
            connections: of([{ connectionId: 'd1', connectionName: 'On this laptop', type: 'local' }]),
        });
        const root: HTMLElement = dialog.fixture.nativeElement;
        expect(root.querySelector('[data-testid="share-connections-failed"]')).toBeTruthy();
        expect(root.querySelector('[data-testid="share-device-only"]')).toBeNull();
        expect(root.querySelector('[data-testid="share-no-connections"]')).toBeNull();
    });

    it('says so when the connections could not be loaded', async () => {
        const dialog = await buildDialog({ data: {}, connections: throwError(() => ({ status: 500 })) });
        expect(dialog.fixture.nativeElement.querySelector('[data-testid="share-connections-failed"]').textContent)
            .toContain('could not load your connections');
    });

    it('leaves the picker out when the caller named the connection', async () => {
        const dialog = await buildDialog({ data: { connectionId: 'c1' } });
        expect(dialog.fixture.nativeElement.querySelector('[data-testid="share-connection-picker"]')).toBeNull();
        expect(dialog.connectionService.listConnections).not.toHaveBeenCalled();
        expect(dialog.connectionService.getConnection).toHaveBeenCalledWith('c1');
        expect(dialog.shareService.list).toHaveBeenCalledWith('c1');
    });

    describe('history', () => {
        const field = (root: HTMLElement) => root.querySelector('[data-testid="share-history-field"]');

        it('hides the History select and sends no history when the backend sends none', async () => {
            const { fixture, component, shareService } = await buildDialog({ list: of([share()]) });
            expect(field(fixture.nativeElement)).toBeNull();
            component.form.patchValue({ recipientEmail: 'new@acme.io', permission: 'FULL' });
            component.submit();
            expect(vi.mocked(shareService.grant).mock.lastCall[0]).not.toHaveProperty('history');

            fixture.debugElement.query(By.css('[data-testid="share-row-permission"]'))
                .triggerEventHandler('onChange', { value: 'FULL' });
            expect(vi.mocked(shareService.updatePermission).mock.lastCall).toEqual(['s1', 'FULL', undefined]);
        });

        it('shows the select once the backend names history, and sends the choice', async () => {
            const dialog = await buildDialog({ list: of([share({ history: 'NONE' })]) });
            expect(field(dialog.fixture.nativeElement)).toBeTruthy();
            dialog.component.form.patchValue({ recipientEmail: 'new@acme.io', permission: 'FULL', history: 'PURGE' });
            dialog.fixture.detectChanges();
            expect(dialog.fixture.nativeElement.querySelector('[data-testid="share-history-consequence"]').textContent)
                .toContain('Activity');
            dialog.component.submit();
            expect(vi.mocked(dialog.shareService.grant).mock.lastCall[0]).toMatchObject({ permission: 'FULL', history: 'PURGE' });
        });

        it('shows the select on an empty list once any share answer named history', async () => {
            const dialog = await buildDialog({ list: of([]) });
            expect(field(dialog.fixture.nativeElement)).toBeNull();
            (dialog.shareService as unknown as { servesHistory: () => boolean }).servesHistory = () => true;
            dialog.fixture.detectChanges();
            expect(field(dialog.fixture.nativeElement)).toBeTruthy();
        });

        it('shows the select on a connection\'s first invite when the server says its shares carry history', async () => {
            const dialog = await buildDialog({ list: of([]) });
            expect(field(dialog.fixture.nativeElement)).toBeNull();
            (TestBed.inject(ServerFeatures) as unknown as { servesShareHistory: () => boolean }).servesShareHistory = () => true;
            dialog.fixture.detectChanges();
            expect(field(dialog.fixture.nativeElement)).toBeTruthy();
        });

        it('follows the chosen level, lowering history with it', async () => {
            const { component: dialog } = await buildDialog({ list: of([share({ history: 'NONE' })]) });
            dialog.form.patchValue({ permission: 'FULL', history: 'PURGE' });
            expect(dialog.historyChoices.map(choice => choice.value)).toEqual(['NONE', 'SEE', 'PURGE']);

            dialog.form.patchValue({ permission: 'WRITE' });
            expect(dialog.form.controls.history.value).toBe('SEE');
            expect(dialog.historyChoices.map(choice => choice.label)).toEqual(['No history', 'See and restore old versions']);

            dialog.form.patchValue({ permission: 'READ' });
            expect(dialog.historyChoices.map(choice => choice.label)).toEqual(['No history', 'See old versions']);

            dialog.form.patchValue({ permission: 'WRITE_ONLY' });
            expect(dialog.form.controls.history.value).toBe('NONE');
        });

        it('greys the select for Upload only, with the reason', async () => {
            const dialog = await buildDialog({ list: of([share({ history: 'NONE' })]) });
            dialog.component.form.patchValue({ permission: 'WRITE_ONLY' });
            dialog.fixture.detectChanges();
            expect(dialog.fixture.nativeElement.querySelector('[data-testid="share-history-reason"]').textContent)
                .toContain('Upload only shows no files');
        });

        it('sends a row\'s history lowered to its new level, and a history change with its level', async () => {
            const dialog = await buildDialog({ list: of([share({ permission: 'FULL', history: 'PURGE' })]) });
            dialog.component.changePermission(dialog.component.shares[0], 'WRITE');
            expect(dialog.shareService.updatePermission).toHaveBeenLastCalledWith('s1', 'WRITE', 'SEE');
            dialog.component.changeHistory(dialog.component.shares[0], 'NONE');
            expect(dialog.shareService.updatePermission).toHaveBeenLastCalledWith('s1', 'FULL', 'NONE');
        });

        it('asks before a re-grant changes only the history', async () => {
            const dialog = await buildDialog({ list: of([share({ permission: 'WRITE', history: 'NONE' })]) });
            const { component: form } = dialog;
            form.scopeMode = 'folder';
            form.bucket = 'media';
            form.prefix = 'reports/';
            form.form.patchValue({ recipientEmail: 'bob@acme.io', permission: 'WRITE', history: 'SEE' });
            form.submit();
            expect(form.alreadyHasAccess).toBe(false);
            const confirm = vi.mocked(dialog.confirmation.confirm).mock.lastCall[0];
            expect(confirm.message).toContain('No history');
            expect(confirm.message).toContain('See and restore old versions');
            confirm.accept();
            expect(vi.mocked(dialog.shareService.grant).mock.lastCall[0]).toMatchObject({ permission: 'WRITE', history: 'SEE' });
        });

        it('keeps a share\'s history on a re-grant at a new level when History was left alone', async () => {
            const dialog = await buildDialog({ list: of([share({ permission: 'READ', history: 'SEE' })]) });
            const { component: form } = dialog;
            form.scopeMode = 'folder';
            form.bucket = 'media';
            form.prefix = 'reports/';
            form.form.patchValue({ recipientEmail: 'bob@acme.io', permission: 'WRITE' });
            form.submit();
            const confirm = vi.mocked(dialog.confirmation.confirm).mock.lastCall[0];
            expect(confirm.message).not.toContain('history changes');
            confirm.accept();
            expect(vi.mocked(dialog.shareService.grant).mock.lastCall[0]).toMatchObject({ permission: 'WRITE', history: 'SEE' });
        });

        it('names the history change on a re-grant at a new level when History was chosen', async () => {
            const dialog = await buildDialog({ list: of([share({ permission: 'READ', history: 'SEE' })]) });
            const { component: form } = dialog;
            form.scopeMode = 'folder';
            form.bucket = 'media';
            form.prefix = 'reports/';
            form.form.patchValue({ recipientEmail: 'bob@acme.io', permission: 'WRITE', history: 'NONE' });
            form.form.controls.history.markAsDirty();
            form.submit();
            const confirm = vi.mocked(dialog.confirmation.confirm).mock.lastCall[0];
            expect(confirm.message).toContain('Its history changes to “No history”');
            confirm.accept();
            expect(vi.mocked(dialog.shareService.grant).mock.lastCall[0]).toMatchObject({ permission: 'WRITE', history: 'NONE' });
        });
    });
});

describe('ManageAccessComponent on an Azure connection', () => {
    it('speaks of containers, writes places without s3://, and takes a container Azure names itself', async () => {
        const connection = { connectionId: 'c1', connectionName: 'Acme', connector: 'azure', bucketPath: '$web/site/' };
        const { fixture, component, shareService } = await buildDialog({
            connectionService: { getConnection: () => of(connection), getBuckets: () => of(['$web']) },
        });

        expect(component.scopeModes.map(m => m.label)).toEqual(['Whole connection', 'A container', 'A folder']);
        expect(component.levelCaption).toContain('browse and download $web/site/.');
        expect((fixture.nativeElement as HTMLElement).textContent).not.toContain('s3://');

        component.form.controls.recipientEmail.setValue('bob@acme.io');
        component.submit();
        expect(component.scopeError).toBeNull();
        expect(shareService.grant).toHaveBeenCalledWith(expect.objectContaining({ bucket: '$web', keyPrefix: 'site/' }));
        expect(component.lastGranted).toContain('Shared $web/site/ with bob@acme.io');
    });

    it('offers and sends history, as for S3', async () => {
        const connection = { connectionId: 'c1', connectionName: 'Acme', connector: 'azure', bucketPath: 'logs/' };
        const { fixture, component, shareService } = await buildDialog({
            list: of([share({ history: 'NONE' })]),
            connectionService: { getConnection: () => of(connection), getBuckets: () => of(['logs']) },
        });

        expect((fixture.nativeElement as HTMLElement).querySelector('[data-testid="share-history-field"]')).not.toBeNull();
        expect((fixture.nativeElement as HTMLElement).querySelector('[data-testid="share-row-history"]')).not.toBeNull();
        component.form.controls.recipientEmail.setValue('new@acme.io');
        component.form.controls.history.setValue('SEE');
        component.submit();
        expect(shareService.grant).toHaveBeenCalledWith(expect.objectContaining({ history: 'SEE' }));
    });
});
