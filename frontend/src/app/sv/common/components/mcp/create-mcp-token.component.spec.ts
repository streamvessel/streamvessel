import type { MockedObject } from 'vitest';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { of, Subject, throwError } from 'rxjs';
import { DynamicDialogRef } from 'primeng/dynamicdialog';
import { CreateMcpTokenComponent } from './create-mcp-token.component';
import { McpTokenService } from '../../service/mcp/mcp-token.service';
import { CreatedMcpToken } from '../../service/dto/CreatedMcpToken';
import { S3BackendConnectionService } from '../../../storage-manager/connectors/s3/backend/s3-backend-connection.service';
import { ConnectorRegistry } from '../../../storage-manager/connectors/connector-registry.service';
import { Connector } from '../../../storage-manager/connectors/connector';
import { S3Connection } from '../../../storage-manager/service/dto/S3Connection';
import { McpPlacesComponent } from './mcp-places.component';
import { FeaturesService } from '../../../../service/features.service';
import { ServerFeatures } from '../../../../service/server-config/server-features.service';
import { spyObj } from '../../../../../testing/spy-obj';

describe('CreateMcpTokenComponent', () => {

    const created: CreatedMcpToken = { id: 'a2', name: 'laptop', scope: 'READ', token: 'svmcp_new' };

    let fixture: ComponentFixture<CreateMcpTokenComponent>;
    let component: CreateMcpTokenComponent;
    /** The dialog's "Where it works" field, which owns the rows. */
    let places: McpPlacesComponent;
    let ref: MockedObject<DynamicDialogRef>;
    let tokens: MockedObject<McpTokenService>;
    let connections: MockedObject<S3BackendConnectionService>;
    let connector: MockedObject<Pick<Connector, 'list' | 'listRoots'>>;

    const owned = { connectionId: 'c1', connectionName: 'Prod', owned: true, permission: 'FULL' } as S3Connection;
    const shared = {
        connectionId: 'c2', connectionName: 'Team', owned: false, ownerEmail: 'ann@example.com', permission: 'READ'
    } as S3Connection;

    beforeEach(async () => {
        ref = spyObj<DynamicDialogRef<any>>('DynamicDialogRef', ['close']);
        tokens = spyObj<McpTokenService>('McpTokenService', ['create']);
        tokens.create.mockReturnValue(of(created));
        connections = spyObj<S3BackendConnectionService>('S3BackendConnectionService', ['getConnections']);
        connections.getConnections.mockReturnValue(of([owned, shared]));
        connector = spyObj<Connector>('Connector', ['list', 'listRoots']);
        connector.list.mockReturnValue(of([]));
        connector.listRoots.mockReturnValue(of(['media', 'logs']));

        await TestBed.configureTestingModule({
            imports: [CreateMcpTokenComponent],
            providers: [
                { provide: DynamicDialogRef, useValue: ref },
                { provide: McpTokenService, useValue: tokens },
                { provide: S3BackendConnectionService, useValue: connections },
                { provide: ConnectorRegistry, useValue: { for: () => connector } }
            ]
        }).compileComponents();

        fixture = TestBed.createComponent(CreateMcpTokenComponent);
        component = fixture.componentInstance;
        fixture.detectChanges();
        places = component.placesField;
    });

    // Least privilege as the path of least resistance.
    it('starts on Read only', () => {
        expect(component.form.value.filePermissions).toEqual(['LIST', 'OPEN']);
        expect(fixture.nativeElement.querySelector('[data-testid="mcp-permission-preset-read-only"]')
            .getAttribute('aria-pressed')).toBe('true');
    });

    it('sends the permissions a preset ticks', () => {
        component.form.patchValue({ name: 'uploader' });
        fixture.nativeElement.querySelector('[data-testid="mcp-permission-preset-write-only"]').click();
        component.submit();
        expect(vi.mocked(tokens.create).mock.lastCall[0].filePermissions).toEqual(['WRITE']);
    });

    it('sends a set chosen with the switches', async () => {
        component.form.patchValue({ name: 'agent' });
        fixture.nativeElement.querySelector('[data-testid="mcp-permission-preset-custom"]').click();
        fixture.detectChanges();
        await fixture.whenStable();
        fixture.nativeElement.querySelector('#mcp-permission-WRITE').click();
        fixture.detectChanges();
        component.submit();
        expect(vi.mocked(tokens.create).mock.lastCall[0].filePermissions).toEqual(['LIST', 'OPEN', 'WRITE']);
    });

    it('refuses an empty set', () => {
        component.form.patchValue({ name: 'nothing', filePermissions: [] });
        fixture.detectChanges();
        component.submit();
        expect(tokens.create).not.toHaveBeenCalled();
        expect(fixture.nativeElement.querySelector('[data-testid="mcp-permission-empty"]')).not.toBeNull();
    });

    it('shows the create-only caveat for a key that writes without replacing, and not for Full', () => {
        const caveat = () => fixture.nativeElement.querySelector('[data-testid="mcp-permission-create-only"]');
        fixture.nativeElement.querySelector('[data-testid="mcp-permission-preset-write-only"]').click();
        fixture.detectChanges();
        expect(caveat()?.textContent).toContain('On AWS its upload links refuse');
        fixture.nativeElement.querySelector('[data-testid="mcp-permission-preset-full"]').click();
        fixture.detectChanges();
        expect(caveat()).toBeNull();
    });

    it('defaults the expiry preset to 90 days', () => {
        expect(component.form.value.expiryPreset).toBe('90d');
    });

    it('is invalid with an empty name', () => {
        component.form.patchValue({ name: '' });
        expect(component.form.valid).toBe(false);
    });

    it('is invalid with a name over 100 characters', () => {
        component.form.patchValue({ name: 'x'.repeat(101) });
        expect(component.form.controls.name.hasError('maxlength')).toBe(true);
    });

    // Validators.required passes '   ', which the server's @NotBlank rejects with no advice.
    it('is invalid with a whitespace-only name', () => {
        component.form.patchValue({ name: '   ' });
        expect(component.form.valid).toBe(false);
        expect(component.form.controls.name.hasError('required')).toBe(true);
    });

    it('trims the name before submitting', () => {
        component.form.patchValue({ name: '  laptop  ' });
        component.submit();
        expect(vi.mocked(tokens.create).mock.lastCall[0].name).toBe('laptop');
    });

    it('submits an ISO expiry built from the preset', () => {
        component.form.patchValue({ name: 'laptop', expiryPreset: '90d' });
        component.submit();

        const request = vi.mocked(tokens.create).mock.lastCall[0];
        expect(request.name).toBe('laptop');
        expect(request.filePermissions).toEqual(['LIST', 'OPEN']);
        expect(Date.parse(request.expiresAt!)).toBeGreaterThan(Date.now());
    });

    // The server reads an omitted expiry as 90 days, so a "Never" here minted a token
    // that stopped working three months later with nobody told.
    it('offers no never-expiring preset', () => {
        expect(component.expiryPresets.map(p => p.value)).not.toContain('never' as any);
    });

    it('always sends an expiry', () => {
        for (const expiryPreset of ['30d', '90d', '1y'] as const) {
            // A successful mint leaves the dialog submitting until it closes; reopen it, in effect.
            component.submitting = false;
            component.form.patchValue({ name: 'ci', expiryPreset });
            component.submit();
            expect(Date.parse(vi.mocked(tokens.create).mock.lastCall[0].expiresAt)).toBeGreaterThan(Date.now());
        }
        expect(tokens.create).toHaveBeenCalledTimes(3);
    });

    // Past a year the server refuses the mint, which this dialog can only show as "Something went wrong".
    it('opens Custom on a date a month ahead rather than an empty field', () => {
        component.form.controls.expiryPreset.setValue('custom');

        const days = (component.form.controls.customExpiry.value!.getTime() - Date.now()) / 86_400_000;
        expect(days).toBeGreaterThan(29);
        expect(days).toBeLessThan(31.1);
    });

    it('refuses a custom expiry more than a year out', () => {
        component.form.patchValue({
            name: 'laptop', expiryPreset: 'custom', customExpiry: new Date(Date.now() + 366 * 86_400_000)
        });
        // Rendered before submit, as it is for a user: binding the calendar re-validates the
        // control, which drops an error set before it existed.
        fixture.detectChanges();
        component.submit();
        fixture.detectChanges();

        expect(tokens.create).not.toHaveBeenCalled();
        expect(fixture.nativeElement.querySelector('[data-testid="mcp-expiry-too-far"]')).not.toBeNull();
    });

    it('does not submit when the form is invalid', () => {
        component.form.patchValue({ name: '' });
        component.submit();
        expect(tokens.create).not.toHaveBeenCalled();
        expect(ref.close).not.toHaveBeenCalled();
    });

    // customExpiry has no validators, so a stale error set by a failed Custom… attempt
    // would never be recomputed — leaving the button dead with the message hidden.
    it('clears the custom-expiry error after switching back to a preset', () => {
        component.form.patchValue({ name: 'laptop', expiryPreset: 'custom', customExpiry: null });
        component.submit();
        expect(tokens.create).not.toHaveBeenCalled();

        component.form.patchValue({ expiryPreset: '90d' });
        component.submit();

        expect(tokens.create).toHaveBeenCalled();
    });

    // The calendar offers tomorrow, which is minutes away at 23:58 and past by the time
    // a slowly filled form reaches the server's @Future.
    it('rejects a custom expiry that is not comfortably in the future', () => {
        component.form.patchValue({
            name: 'laptop', expiryPreset: 'custom', customExpiry: new Date(Date.now() + 30_000)
        });
        component.submit();

        expect(tokens.create).not.toHaveBeenCalled();
        expect(component.form.controls.customExpiry.hasError('past')).toBe(true);
    });

    it('accepts a custom expiry well beyond the skew margin', () => {
        const tomorrow = new Date(Date.now() + 86_400_000);
        component.form.patchValue({ name: 'laptop', expiryPreset: 'custom', customExpiry: tomorrow });
        component.submit();

        expect(vi.mocked(tokens.create).mock.lastCall[0].expiresAt).toBe(tomorrow.toISOString());
    });

    // The dialog owns the mint so the mask holds the page still until the plaintext is in hand.
    it('closes with the created token, not the request', () => {
        component.form.patchValue({ name: 'laptop' });
        component.submit();

        expect(ref.close).toHaveBeenCalledWith(created);
    });

    it('holds submitting while the mint is in flight, so the dialog stays busy', () => {
        const pending = new Subject<CreatedMcpToken>();
        tokens.create.mockReturnValue(pending.asObservable());
        component.form.patchValue({ name: 'laptop' });

        component.submit();
        expect(component.submitting).toBe(true);
        expect(ref.close).not.toHaveBeenCalled();

        pending.next(created);
        pending.complete();
        expect(ref.close).toHaveBeenCalledWith(created);
    });

    // The mint is not idempotent, so [disabled] on the button is not enough.
    it('ignores a second submit while the first mint is in flight', () => {
        tokens.create.mockReturnValue(new Subject<CreatedMcpToken>().asObservable());
        component.form.patchValue({ name: 'laptop' });

        component.submit();
        component.submit();

        expect(tokens.create).toHaveBeenCalledTimes(1);
    });

    it('stays open with the form intact and an inline error when the mint fails', () => {
        tokens.create.mockReturnValue(throwError(() => ({ status: 500 })));
        component.form.patchValue({ name: 'laptop' });

        component.submit();
        fixture.detectChanges();

        expect(ref.close).not.toHaveBeenCalled();
        expect(component.submitting).toBe(false);
        expect(component.form.value.name).toBe('laptop');
        expect(fixture.nativeElement.querySelector('[data-testid="mcp-create-error"]')).not.toBeNull();
    });

    it('clears the inline error when a retry succeeds', () => {
        tokens.create.mockReturnValue(throwError(() => ({ status: 500 })));
        component.form.patchValue({ name: 'laptop' });
        component.submit();

        tokens.create.mockReturnValue(of(created));
        component.submit();
        fixture.detectChanges();

        expect(fixture.nativeElement.querySelector('[data-testid="mcp-create-error"]')).toBeNull();
        expect(ref.close).toHaveBeenCalledWith(created);
    });

    describe('where the token works', () => {

        function limit(): void {
            component.form.patchValue({ name: 'laptop' });
            places.reach.setValue('some');
            fixture.detectChanges();
        }

        function lastRequest() {
            return vi.mocked(tokens.create).mock.lastCall[0];
        }

        // An unchanged request is what an older client sends, and the server reads it as whole-account.
        it('sends no scopes for a token that reaches every connection', () => {
            component.form.patchValue({ name: 'laptop' });
            component.submit();
            expect('scopes' in lastRequest()).toBe(false);
            expect(connections.getConnections).not.toHaveBeenCalled();
        });

        it('offers owned and shared account connections, and starts with one row', () => {
            limit();
            expect(connections.getConnections).toHaveBeenCalledWith(true);
            expect(places.connectionOptions.map(o => o.label))
                .toEqual(['Prod', 'Team (shared by ann@example.com)']);
            expect(places.places.length).toBe(1);
        });

        it('offers an Azure connection and lists its containers through its own connector', () => {
            const registry = vi.spyOn(TestBed.inject(ConnectorRegistry), 'for');
            connections.getConnections.mockReturnValue(of([{ ...owned, connectionId: 'z1', connector: 'azure' } as any]));
            limit();
            expect(places.connectionOptions.map(o => o.value)).toEqual(['z1']);
            expect(registry).toHaveBeenCalledWith({ connectionId: 'z1', rootId: '', connector: 'azure' });
            expect(places.rootName(0)).toBe('container');
        });

        it('leaves out a connection with no object storage', () => {
            connections.getConnections.mockReturnValue(of([owned, { ...owned, connectionId: 'd1', connector: 'drive' } as any]));
            limit();
            expect(places.connectionOptions.map(o => o.value)).toEqual(['c1']);
        });

        it('sends a whole connection as the connection id alone', () => {
            limit();
            places.places.at(0).patchValue({ connectionId: 'c1' });
            component.submit();
            expect(lastRequest().scopes).toEqual([{ connectionId: 'c1' }]);
        });

        it('sends a bucket and a folder with its trailing slash', () => {
            limit();
            places.places.at(0).patchValue({ connectionId: 'c1', bucket: 'media', keyPrefix: '/team' });
            component.submit();
            expect(lastRequest().scopes).toEqual([{ connectionId: 'c1', bucket: 'media', keyPrefix: 'team/' }]);
        });

        it('loads the buckets of the connection a row picks', () => {
            limit();
            places.places.at(0).patchValue({ connectionId: 'c1' });
            places.onPlaceConnectionChange(0);
            expect(connector.listRoots).toHaveBeenCalledWith('c1');
            expect(places.bucketList(0)?.buckets).toEqual(['media', 'logs']);
        });

        it('clears the bucket and folder when the row changes connection', () => {
            limit();
            places.places.at(0).patchValue({ connectionId: 'c1', bucket: 'media', keyPrefix: 'team/' });
            places.places.at(0).patchValue({ connectionId: 'c2' });
            places.onPlaceConnectionChange(0);
            expect(places.places.at(0).value).toEqual({ connectionId: 'c2', bucket: null, keyPrefix: null });
        });

        it('clears the folder when the row changes bucket', () => {
            limit();
            places.places.at(0).patchValue({ connectionId: 'c1', bucket: 'media', keyPrefix: 'team/' });
            places.onPlaceBucketChange(0);
            expect(places.places.at(0).value.keyPrefix).toBeNull();
        });

        // A connection that cannot ListAllMyBuckets must still be scopable to a named bucket.
        it('falls back to a typed bucket when the connection cannot list them', () => {
            connector.listRoots.mockReturnValue(throwError(() => ({ status: 403 })));
            limit();
            places.places.at(0).patchValue({ connectionId: 'c1' });
            places.onPlaceConnectionChange(0);
            fixture.detectChanges();
            expect(fixture.nativeElement.querySelector('[data-testid="mcp-scope-bucket-typed"]')).not.toBeNull();
        });

        // A moment's 5xx must not lock the connection into typed buckets for the whole dialog.
        it('offers another try at a bucket listing that failed', () => {
            connector.listRoots.mockReturnValue(throwError(() => ({ status: 503 })));
            limit();
            places.places.at(0).patchValue({ connectionId: 'c1' });
            places.onPlaceConnectionChange(0);
            fixture.detectChanges();

            connector.listRoots.mockReturnValue(of(['media']));
            fixture.nativeElement.querySelector('[data-testid="mcp-scope-buckets-retry"]').click();
            fixture.detectChanges();

            expect(places.bucketList(0)?.buckets).toEqual(['media']);
            expect(fixture.nativeElement.querySelector('[data-testid="mcp-scope-bucket-typed"]')).toBeNull();
        });

        // Fixing a typo in a typed bucket must not quietly drop the folder and widen the token.
        it('keeps the folder while a typed bucket is edited, and drops it once the bucket changes', () => {
            connector.listRoots.mockReturnValue(of([]));
            limit();
            places.places.at(0).patchValue({ connectionId: 'c1' });
            places.onPlaceConnectionChange(0);
            fixture.detectChanges();
            places.places.at(0).patchValue({ bucket: 'medai', keyPrefix: 'team/' });
            const input: HTMLInputElement = fixture.nativeElement.querySelector('[data-testid="mcp-scope-bucket-typed"]');

            input.value = 'media';
            input.dispatchEvent(new Event('input'));
            expect(places.places.at(0).value.keyPrefix).toBe('team/');

            input.dispatchEvent(new Event('change'));
            expect(places.places.at(0).value.keyPrefix).toBeNull();
        });

        // One may have been added in another tab since the dialog found none.
        it('asks for connections again after finding none', () => {
            connections.getConnections.mockReturnValue(of([]));
            limit();
            connections.getConnections.mockReturnValue(of([owned]));
            places.reach.setValue('all');
            places.reach.setValue('some');
            expect(connections.getConnections).toHaveBeenCalledTimes(2);
            expect(places.places.length).toBe(1);
        });

        it('suggests folders for a query typed with leading whitespace', () => {
            connector.list.mockReturnValue(of([{ bucket: 'media', key: 'team/alpha/' }] as any));
            limit();
            places.places.at(0).patchValue({ connectionId: 'c1', bucket: 'media' });
            places.suggestFolders(0, ' team/al');
            expect(connector.list).toHaveBeenCalledWith({ connectionId: 'c1', rootId: 'media' }, 'team/', { foldersOnly: true });
            expect(places.folderSuggestions).toEqual(['team/alpha/']);
        });

        // A key limited to named buckets often lists none of them; an empty picker would leave
        // only the whole connection.
        it('falls back to a typed bucket when the connection lists none', () => {
            connector.listRoots.mockReturnValue(of([]));
            limit();
            places.places.at(0).patchValue({ connectionId: 'c1' });
            places.onPlaceConnectionChange(0);
            fixture.detectChanges();
            expect(fixture.nativeElement.querySelector('[data-testid="mcp-scope-bucket-typed"]')).not.toBeNull();
        });

        it('shows the folder with its trailing slash once the field is left', () => {
            limit();
            places.places.at(0).patchValue({ connectionId: 'c1', bucket: 'media', keyPrefix: 'projects/alpha' });
            places.onPrefixBlur(0);
            expect(places.places.at(0).value.keyPrefix).toBe('projects/alpha/');
        });

        it('suggests the subfolders of what has been typed', () => {
            connector.list.mockReturnValue(of([
                { bucket: 'media', key: 'team/alpha/' }, { bucket: 'media', key: 'team/beta/' }
            ] as any));
            limit();
            places.places.at(0).patchValue({ connectionId: 'c1', bucket: 'media' });
            places.suggestFolders(0, 'team/al');
            expect(connector.list).toHaveBeenCalledWith({ connectionId: 'c1', rootId: 'media' }, 'team/', { foldersOnly: true });
            expect(places.folderSuggestions).toEqual(['team/alpha/']);
        });

        it('lists each level once', () => {
            limit();
            places.places.at(0).patchValue({ connectionId: 'c1', bucket: 'media' });
            places.suggestFolders(0, 'te');
            places.suggestFolders(0, 'tea');
            expect(connector.list).toHaveBeenCalledTimes(1);
        });

        it('asks again after a listing fails, and suggests nothing meanwhile', () => {
            connector.list.mockReturnValue(throwError(() => ({ status: 403 })));
            limit();
            places.places.at(0).patchValue({ connectionId: 'c1', bucket: 'media' });
            places.suggestFolders(0, '');
            expect(places.folderSuggestions).toEqual([]);
            places.suggestFolders(0, '');
            expect(connector.list).toHaveBeenCalledTimes(2);
        });

        // Every row's autocomplete reads one array: another bucket's folders must not stay on offer.
        it('drops the previous suggestions as soon as another row asks', () => {
            connector.list.mockReturnValue(of([{ bucket: 'media', key: 'team/' }] as any));
            limit();
            places.places.at(0).patchValue({ connectionId: 'c1', bucket: 'media' });
            places.suggestFolders(0, '');
            expect(places.folderSuggestions).toEqual(['team/']);

            connector.list.mockReturnValue(new Subject<any>().asObservable());
            places.addPlace();
            places.places.at(1).patchValue({ connectionId: 'c1', bucket: 'logs' });
            places.suggestFolders(1, '');
            expect(places.folderSuggestions).toEqual([]);
        });

        it('ignores a folder listing that lands after the row changed bucket', () => {
            const pending = new Subject<any>();
            connector.list.mockReturnValue(pending.asObservable());
            limit();
            places.places.at(0).patchValue({ connectionId: 'c1', bucket: 'media' });
            places.suggestFolders(0, '');
            places.places.at(0).patchValue({ bucket: 'logs' });
            places.onPlaceBucketChange(0);

            pending.next([{ bucket: 'media', key: 'team/' }]);

            expect(places.folderSuggestions).toEqual([]);
        });

        // Blur comes before the submit click lands; emptied there, the row would widen silently.
        it('leaves a folder of only slashes as typed on blur, so the submit refuses it', () => {
            limit();
            places.places.at(0).patchValue({ connectionId: 'c1', bucket: 'media', keyPrefix: ' / ' });
            places.onPrefixBlur(0);
            expect(places.places.at(0).value.keyPrefix).toBe(' / ');

            component.submit();
            expect(tokens.create).not.toHaveBeenCalled();
            expect(places.placeErrors[0]).toContain('only slashes');
        });

        it('drops the suggestions when the row changes bucket', () => {
            connector.list.mockReturnValue(of([{ bucket: 'media', key: 'team/' }] as any));
            limit();
            places.places.at(0).patchValue({ connectionId: 'c1', bucket: 'media' });
            places.suggestFolders(0, '');
            places.onPlaceBucketChange(0);
            expect(places.folderSuggestions).toEqual([]);
        });

        it('suggests nothing before a bucket is chosen', () => {
            limit();
            places.places.at(0).patchValue({ connectionId: 'c1' });
            places.suggestFolders(0, '');
            expect(connector.list).not.toHaveBeenCalled();
            expect(places.folderSuggestions).toEqual([]);
        });

        it('refuses a row with no connection, and says so', () => {
            limit();
            component.submit();
            fixture.detectChanges();
            expect(tokens.create).not.toHaveBeenCalled();
            expect(fixture.nativeElement.querySelector('[data-testid="mcp-scope-error"]').textContent)
                .toContain('Choose a connection.');
        });

        // Without a bucket, a folder would mean that folder in every bucket at once.
        it('refuses a folder without a bucket', () => {
            limit();
            places.places.at(0).patchValue({ connectionId: 'c1', keyPrefix: 'team' });
            component.submit();
            expect(tokens.create).not.toHaveBeenCalled();
            expect(places.placeErrors[0]).toBe('A folder needs a bucket.');
        });

        // The server answers a repeated row with a 400 whose words this dialog never shows.
        it('refuses the same place named twice', () => {
            limit();
            places.places.at(0).patchValue({ connectionId: 'c1', bucket: 'media' });
            places.addPlace();
            places.places.at(1).patchValue({ connectionId: 'c1', bucket: 'media' });
            component.submit();
            expect(tokens.create).not.toHaveBeenCalled();
            expect(places.placeErrors[1]).toBe('This place is already listed above.');
        });

        it('clears a row\'s error once it is corrected', () => {
            limit();
            component.submit();
            expect(places.placeErrors[0]).toBe('Choose a connection.');
            places.places.at(0).patchValue({ connectionId: 'c1' });
            expect(places.placeErrors[0]).toBeNull();
        });

        // With one connection, a prefilled second row would already duplicate the first.
        it('prefills only the first row when there is one connection', () => {
            connections.getConnections.mockReturnValue(of([owned]));
            limit();
            expect(places.places.at(0).value.connectionId).toBe('c1');
            places.addPlace();
            expect(places.places.at(1).value.connectionId).toBeNull();
        });

        it('sends every row', () => {
            limit();
            places.places.at(0).patchValue({ connectionId: 'c1', bucket: 'media' });
            places.addPlace();
            places.places.at(1).patchValue({ connectionId: 'c2' });
            component.submit();
            expect(lastRequest().scopes).toEqual([{ connectionId: 'c1', bucket: 'media' }, { connectionId: 'c2' }]);
        });

        it('keeps at least one row', () => {
            limit();
            places.removePlace(0);
            expect(places.places.length).toBe(1);
        });

        it('stops adding rows at the 50 the server accepts', () => {
            limit();
            for (let i = 0; i < 60; i++)
                places.addPlace();
            expect(places.places.length).toBe(50);
        });

        it('refuses to submit while the connections could not be loaded', () => {
            connections.getConnections.mockReturnValue(throwError(() => ({ status: 500 })));
            limit();
            component.submit();
            fixture.detectChanges();
            expect(tokens.create).not.toHaveBeenCalled();
            expect(fixture.nativeElement.querySelector('[data-testid="mcp-scope-connections-failed"]')).not.toBeNull();
        });

        // A token holding all four on a READ share may only list and open there; the server enforces it, the dialog says it.
        it('says when a shared connection caps the token below what its permissions need', () => {
            limit();
            component.form.patchValue({ filePermissions: ['LIST', 'OPEN', 'WRITE', 'REPLACE_AND_DELETE'] });
            fixture.detectChanges();
            places.places.at(0).patchValue({ connectionId: 'c2' });
            expect(places.sharedCeilings[0]).toEqual({ level: 'READ', partial: false, usable: true });

            component.form.patchValue({ filePermissions: ['LIST', 'OPEN'] });
            fixture.detectChanges();
            expect(places.sharedCeilings[0]).toBeNull();

            // A write-only key on a READ share can do nothing there, and the hint says so.
            component.form.patchValue({ filePermissions: ['WRITE'] });
            fixture.detectChanges();
            expect(places.sharedCeilings[0]).toEqual({ level: 'READ', partial: false, usable: false });

            component.form.patchValue({ filePermissions: ['LIST', 'OPEN', 'WRITE', 'REPLACE_AND_DELETE'] });
            fixture.detectChanges();
            places.places.at(0).patchValue({ connectionId: 'c1' });
            expect(places.sharedCeilings[0]).toBeNull();
        });

        // One share can grant FULL in one folder and READ in another; the connection's best level
        // would hide the cap on the READ one.
        it('judges a shared connection at the row\'s own folder', () => {
            connections.getConnections.mockReturnValue(of([{
                    ...shared, permission: 'FULL', scopes: [
                        { shareId: 's1', bucket: 'media', keyPrefix: 'open/', permission: 'FULL' },
                        { shareId: 's2', bucket: 'media', keyPrefix: 'docs/', permission: 'READ' }
                    ]
                } as S3Connection]));
            limit();
            component.form.patchValue({ filePermissions: ['LIST', 'OPEN', 'WRITE', 'REPLACE_AND_DELETE'] });
            fixture.detectChanges();
            places.places.at(0).patchValue({ connectionId: 'c2', bucket: 'media', keyPrefix: 'docs/' });
            expect(places.sharedCeilings[0]).toEqual({ level: 'READ', partial: false, usable: true });

            places.places.at(0).patchValue({ keyPrefix: 'open/' });
            expect(places.sharedCeilings[0]).toBeNull();

            places.places.at(0).patchValue({ keyPrefix: 'elsewhere/' });
            expect(places.sharedCeilings[0]).toEqual({ level: 'NONE', partial: false, usable: false });
        });

        it('sends no scopes after switching back to every connection', () => {
            limit();
            places.places.at(0).patchValue({ connectionId: 'c1' });
            places.reach.setValue('all');
            component.submit();
            expect('scopes' in lastRequest()).toBe(false);
        });
    });

    describe('history', () => {

        const recreate = (servesKeyHistory: boolean) => {
            vi.spyOn(TestBed.inject(ServerFeatures), 'servesKeyHistory').mockReturnValue(servesKeyHistory);
            fixture = TestBed.createComponent(CreateMcpTokenComponent);
            component = fixture.componentInstance;
            fixture.detectChanges();
        };
        const history = () => fixture.nativeElement.querySelector('[data-testid="mcp-history"]');

        it('hides the History choice against a server that does not take the history permissions', () => {
            recreate(false);

            expect(history()).toBeNull();
            component.form.patchValue({ name: 'agent', history: 'PURGE' });
            component.submit();
            expect(vi.mocked(tokens.create).mock.lastCall[0].filePermissions).toEqual(['LIST', 'OPEN']);
        });

        it('starts on No history and sends none', () => {
            recreate(true);

            expect(history()).not.toBeNull();
            expect(component.form.value.history).toBe('NONE');
            component.form.patchValue({ name: 'agent' });
            component.submit();
            expect(vi.mocked(tokens.create).mock.lastCall[0].filePermissions).toEqual(['LIST', 'OPEN']);
        });

        it('sends See history and Purge history beside the four for See and delete forever', () => {
            recreate(true);
            component.form.patchValue({ name: 'cleanup', history: 'PURGE' });

            component.submit();

            expect(vi.mocked(tokens.create).mock.lastCall[0].filePermissions)
                .toEqual(['LIST', 'OPEN', 'HISTORY', 'PURGE_HISTORY']);
        });

        it('says what each choice lets the key do', () => {
            recreate(true);
            const consequence = () => fixture.nativeElement.querySelector('[data-testid="mcp-history-consequence"]').textContent;

            expect(consequence()).toContain('can’t see old versions');
            component.form.controls.history.setValue('PURGE');
            fixture.detectChanges();
            expect(consequence()).toContain('This can’t be undone');
        });
    });
});

describe('CreateMcpTokenComponent with automations', () => {
    let tokens: MockedObject<McpTokenService>;

    function create(automations: boolean): CreateMcpTokenComponent {
        tokens = spyObj<McpTokenService>('McpTokenService', ['create']);
        tokens.create.mockReturnValue(of({ id: 'a2', name: 'laptop', scope: 'READ', token: 'svmcp_new' }));
        TestBed.configureTestingModule({
            imports: [CreateMcpTokenComponent],
            providers: [
                { provide: DynamicDialogRef, useValue: spyObj<DynamicDialogRef>('DynamicDialogRef', ['close']) },
                { provide: McpTokenService, useValue: tokens },
                { provide: S3BackendConnectionService, useValue: { getConnections: () => of([]) } },
                { provide: ConnectorRegistry, useValue: { for: () => ({}) } },
                { provide: FeaturesService, useValue: { isEnabled: (flag: string) => automations && flag === 'AUTOMATIONS' } },
            ]
        });
        const fixture = TestBed.createComponent(CreateMcpTokenComponent);
        fixture.detectChanges();
        return fixture.componentInstance;
    }

    it("sends the automation permission as an agent's token", () => {
        const component = create(true);
        component.form.patchValue({ name: 'laptop', automations: 'MANAGE' });
        component.submit();
        expect(vi.mocked(tokens.create).mock.lastCall[0]).toEqual(expect.objectContaining({ automations: 'MANAGE', purpose: 'AGENT' }));
    });

    it('sends neither field with automations off', () => {
        const component = create(false);
        component.form.patchValue({ name: 'laptop' });
        component.submit();
        const request = vi.mocked(tokens.create).mock.lastCall[0];
        expect('automations' in request).toBe(false);
        expect('purpose' in request).toBe(false);
    });
});
