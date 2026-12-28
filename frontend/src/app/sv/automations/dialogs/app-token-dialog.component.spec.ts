import type { MockedObject } from 'vitest';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { NoopAnimationsModule } from '@angular/platform-browser/animations';
import { of } from 'rxjs';
import { DynamicDialogRef } from 'primeng/dynamicdialog';
import { McpTokenService } from '../../common/service/mcp/mcp-token.service';
import { S3BackendConnectionService } from '../../storage-manager/connectors/s3/backend/s3-backend-connection.service';
import { ConnectorRegistry } from '../../storage-manager/connectors/connector-registry.service';
import { AppTokenDialogComponent } from './app-token-dialog.component';
import { spyObj } from '../../../../testing/spy-obj';

describe('AppTokenDialogComponent', () => {
    let fixture: ComponentFixture<AppTokenDialogComponent>;
    let tokens: MockedObject<McpTokenService>;
    let ref: MockedObject<DynamicDialogRef>;

    beforeEach(async () => {
        ref = spyObj<DynamicDialogRef<any>>('DynamicDialogRef', ['close']);
        tokens = spyObj<McpTokenService>('McpTokenService', ['create']);
        tokens.create.mockReturnValue(of({ id: 't1', name: 'n8n', scope: 'READ', token: 'svmcp_x' }));
        await TestBed.configureTestingModule({
            imports: [AppTokenDialogComponent, NoopAnimationsModule],
            providers: [
                { provide: DynamicDialogRef, useValue: ref },
                { provide: McpTokenService, useValue: tokens },
                { provide: S3BackendConnectionService, useValue: { getConnections: () => of([]) } },
                { provide: ConnectorRegistry, useValue: { for: () => ({}) } },
            ]
        }).compileComponents();
        fixture = TestBed.createComponent(AppTokenDialogComponent);
        fixture.detectChanges();
    });

    it("mints a read-only token that manages automations and is listed as an app's", () => {
        fixture.componentInstance.form.patchValue({ name: ' n8n home server ' });
        fixture.componentInstance.submit();
        expect(tokens.create).toHaveBeenCalledWith(expect.objectContaining({
            name: 'n8n home server', filePermissions: ['LIST', 'OPEN'], automations: 'MANAGE', purpose: 'AUTOMATION'
        }));
        expect(vi.mocked(tokens.create).mock.lastCall[0].scopes).toBeUndefined();
        expect(ref.close).toHaveBeenCalledWith(expect.objectContaining({ token: 'svmcp_x' }));
    });

    it('needs a name', () => {
        fixture.componentInstance.submit();
        expect(tokens.create).not.toHaveBeenCalled();
    });

    it('refuses a token without List files and Open files, since automations need both', () => {
        fixture.componentInstance.form.patchValue({ name: 'n8n', filePermissions: ['WRITE'] });
        fixture.detectChanges();
        fixture.componentInstance.submit();
        expect(tokens.create).not.toHaveBeenCalled();
        expect(fixture.nativeElement.querySelector('[data-testid="app-token-needs-list-and-open"]')).toBeTruthy();
    });
});
