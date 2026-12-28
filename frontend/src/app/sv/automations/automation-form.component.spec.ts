import type { MockedObject } from 'vitest';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { NoopAnimationsModule } from '@angular/platform-browser/animations';
import { of, throwError } from 'rxjs';
import { DynamicDialogConfig, DynamicDialogRef } from 'primeng/dynamicdialog';
import { S3BackendConnectionService } from '../storage-manager/connectors/s3/backend/s3-backend-connection.service';
import { ConnectorRegistry } from '../storage-manager/connectors/connector-registry.service';
import { S3Connection } from '../storage-manager/service/dto/S3Connection';
import { AutomationApiService } from './automation-api.service';
import { AutomationFormComponent, AutomationFormData } from './automation-form.component';
import { automation } from './testing/automation-fixtures';
import { spyObj } from '../../../testing/spy-obj';
import type { Connector } from '../storage-manager/connectors/connector';

describe('AutomationFormComponent', () => {
    let fixture: ComponentFixture<AutomationFormComponent>;
    let component: AutomationFormComponent;
    let ref: MockedObject<DynamicDialogRef>;
    let api: MockedObject<AutomationApiService>;
    let calls: string[];

    const connections = [
        { connectionId: 'c1', connectionName: 'Backups', owned: true, permission: 'FULL' },
        { connectionId: 'c2', connectionName: 'Team', owned: false, ownerEmail: 'ann@example.com', permission: 'READ' },
    ] as S3Connection[];

    async function build(data: AutomationFormData): Promise<void> {
        ref = spyObj<DynamicDialogRef<any>>('DynamicDialogRef', ['close']);
        calls = [];
        api = spyObj<AutomationApiService>('AutomationApiService', ['create', 'update', 'testDraft', 'setHeader', 'clearHeader']);
        api.create.mockImplementation(() => { calls.push('create'); return of({ automation: automation(), secret: 'whsec_x', approvalUrl: null }); });
        api.update.mockImplementation((_id, form) => { calls.push('update'); return of(automation({ ...form })); });
        api.setHeader.mockImplementation(() => { calls.push('setHeader'); return of(automation()); });
        api.clearHeader.mockImplementation(() => { calls.push('clearHeader'); return of(undefined); });
        const connector = spyObj<Connector>('Connector', ['list', 'listRoots']);
        connector.list.mockReturnValue(of([]));
        connector.listRoots.mockReturnValue(of(['media', 'photos']));
        await TestBed.configureTestingModule({
            imports: [AutomationFormComponent, NoopAnimationsModule],
            providers: [
                { provide: DynamicDialogRef, useValue: ref },
                { provide: DynamicDialogConfig, useValue: { data } },
                { provide: AutomationApiService, useValue: api },
                { provide: S3BackendConnectionService, useValue: { getConnections: () => of(connections) } },
                { provide: ConnectorRegistry, useValue: { for: () => connector } },
            ]
        }).compileComponents();
        fixture = TestBed.createComponent(AutomationFormComponent);
        component = fixture.componentInstance;
        fixture.detectChanges();
    }

    function fill(): void {
        component.form.patchValue({ name: ' Invoice OCR ', targetUrl: 'https://acme.app.n8n.cloud/webhook/1' });
    }

    it('opens on the Explorer folder it was chosen on, shared connections included', async () => {
        await build({ place: { connectionId: 'c2', bucket: 'media', prefix: 'inbox/' } });
        expect(component.placesField.connectionOptions.map(o => o.value)).toEqual(['c1', 'c2']);
        expect(component.placesField.draftPlace).toEqual({ connectionId: 'c2', bucket: 'media', keyPrefix: 'inbox/' });
        expect(fixture.nativeElement.querySelector('[data-testid="automation-from-folder"]')).not.toBeNull();
    });

    it('creates with the form defaults, the folder as its prefix', async () => {
        await build({ place: { connectionId: 'c1', bucket: 'media', prefix: 'inbox/' } });
        fill();
        component.submit();
        expect(api.create).toHaveBeenCalledWith({
            name: 'Invoice OCR', connectionId: 'c1', bucket: 'media', prefix: 'inbox/', recursive: true, glob: null,
            interval: '5m', targetUrl: 'https://acme.app.n8n.cloud/webhook/1', linkMinutes: 60, signatureEnabled: true,
        });
        expect(ref.close).toHaveBeenCalledWith({ created: expect.objectContaining({ secret: 'whsec_x' }) });
    });

    it('brings the first problem into view when the form is refused', async () => {
        await build({ place: { connectionId: 'c1', bucket: 'media', prefix: '' } });
        const seen = vi.spyOn(HTMLElement.prototype, 'scrollIntoView').mockImplementation(() => undefined);
        component.form.patchValue({ targetUrl: 'https://acme.app.n8n.cloud/webhook/1' });
        component.submit();
        fixture.detectChanges();
        // The form scrolls on the next macrotask.
        await new Promise(resolve => setTimeout(resolve));
        expect(seen).toHaveBeenCalled();
        expect((vi.mocked(seen).mock.contexts.at(-1) as unknown as HTMLElement).id).toBe('automation-name');
        expect(document.activeElement?.id).toBe('automation-name');
    });

    it('refuses an http address before asking the server', async () => {
        await build({ place: { connectionId: 'c1', bucket: 'media', prefix: '' } });
        fill();
        component.form.patchValue({ targetUrl: 'http://example.com/hook' });
        component.submit();
        fixture.detectChanges();
        expect(api.create).not.toHaveBeenCalled();
        expect(fixture.nativeElement.querySelector('[data-testid="automation-url-error"]')).not.toBeNull();
    });

    it('needs a signature or an extra header', async () => {
        await build({ place: { connectionId: 'c1', bucket: 'media', prefix: '' } });
        fill();
        component.form.patchValue({ signatureEnabled: false });
        component.submit();
        expect(api.create).not.toHaveBeenCalled();
        component.form.patchValue({ headerEnabled: true, headerName: 'X-Api-Key', headerValue: 'k' });
        component.submit();
        expect(api.create).toHaveBeenCalledWith(expect.objectContaining({
            signatureEnabled: false, header: { name: 'X-Api-Key', value: 'k' }
        }));
    });

    it("sends the user's own secret only in Standard Webhooks form", async () => {
        await build({ place: { connectionId: 'c1', bucket: 'media', prefix: '' } });
        fill();
        component.form.patchValue({ secretSource: 'own', secret: 'not-a-secret' });
        component.submit();
        expect(api.create).not.toHaveBeenCalled();
        const secret = 'whsec_' + btoa('x'.repeat(24));
        component.form.patchValue({ secret });
        component.submit();
        expect(api.create).toHaveBeenCalledWith(expect.objectContaining({ secret }));
    });

    it('shows the refusal the server names', async () => {
        await build({ place: { connectionId: 'c1', bucket: 'media', prefix: '' } });
        api.create.mockReturnValue(throwError(() => ({ status: 409, error: { errorCode: 'AutomationLimit' } })));
        fill();
        component.submit();
        fixture.detectChanges();
        expect(fixture.nativeElement.querySelector('[data-testid="automation-form-error"]').textContent)
            .toContain('25 automations');
    });

    it('says when testing is not available yet rather than failing silently', async () => {
        await build({ place: { connectionId: 'c1', bucket: 'media', prefix: '' } });
        api.testDraft.mockReturnValue(throwError(() => ({ status: 501, error: { errorCode: 'TestNotAvailable' } })));
        fill();
        component.sendTest();
        fixture.detectChanges();
        expect(fixture.nativeElement.querySelector('[data-testid="automation-test-result"]').textContent)
            .toContain("isn't available yet");
    });

    describe('editing', () => {
        it('warns that watching starts over once the folder changes, not before', async () => {
            await build({ automation: automation() });
            expect(component.startsOver).toBe(false);
            component.placesField.places.at(0).patchValue({ keyPrefix: 'raw/2026/' });
            fixture.detectChanges();
            expect(component.startsOver).toBe(true);
            expect(fixture.nativeElement.querySelector('[data-testid="automation-starts-over"]').textContent)
                .toContain('photos/raw/2026/');
        });

        it('sets a new header before the form that turns the signature off', async () => {
            await build({ automation: automation() });
            component.form.patchValue({ signatureEnabled: false, headerEnabled: true, headerName: 'X-Api-Key', headerValue: 'v' });
            component.submit();
            expect(calls).toEqual(['setHeader', 'update']);
            expect(vi.mocked(api.update).mock.lastCall[1]).not.toEqual(expect.objectContaining({ header: expect.anything() }));
        });

        it('removes the header only after the form has turned the signature back on', async () => {
            await build({ automation: automation({ signatureEnabled: false, headerName: 'X-Api-Key' }) });
            component.form.patchValue({ signatureEnabled: true, headerEnabled: false });
            component.submit();
            expect(calls).toEqual(['update', 'clearHeader']);
            expect(ref.close).toHaveBeenCalledWith({ updated: expect.objectContaining({ headerName: null }) });
        });

        it("never moves an automation to another connection when its own is no longer offered", async () => {
            await build({ automation: automation({ connectionId: 'gone' }) });
            fixture.detectChanges();
            expect(component.placesField.draftPlace?.connectionId).toBeNull();
            expect(fixture.nativeElement.querySelector('[data-testid="automation-place-unavailable"]')).not.toBeNull();
            component.submit();
            expect(api.update).not.toHaveBeenCalled();
        });

        it('says what an edit had already saved when a later step fails', async () => {
            await build({ automation: automation({ signatureEnabled: false, headerName: 'X-Api-Key' }) });
            api.clearHeader.mockReturnValue(throwError(() => ({ status: 500, error: {} })));
            component.form.patchValue({ signatureEnabled: true, headerEnabled: false });
            component.submit();
            expect(component.error).toContain('The other changes were saved.');
        });

        it('lets a header name restored to the stored one keep its value again', async () => {
            await build({ automation: automation({ headerName: 'X-Api-Key' }) });
            component.form.patchValue({ headerName: 'X-Other' });
            component.submit();
            expect(api.update).not.toHaveBeenCalled();
            fixture.detectChanges();
            expect(fixture.nativeElement.querySelector('[data-testid="automation-header-value-error"]').textContent)
                .toContain('renamed header needs its value');
            component.form.patchValue({ headerName: 'X-Api-Key' });
            component.submit();
            expect(calls).toEqual(['update']);
        });

        it('keeps a stored header value when its name is unchanged', async () => {
            await build({ automation: automation({ headerName: 'X-Api-Key' }) });
            component.submit();
            expect(calls).toEqual(['update']);
        });
    });
});
