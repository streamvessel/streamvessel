import type { MockedObject } from 'vitest';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { of, throwError } from 'rxjs';
import { DynamicDialogConfig, DynamicDialogRef } from 'primeng/dynamicdialog';
import { AutomationApiService } from '../automation-api.service';
import { automation } from '../testing/automation-fixtures';
import { ApproveAddressComponent } from './approve-address.component';
import { spyObj } from '../../../../testing/spy-obj';

describe('ApproveAddressComponent', () => {
    let fixture: ComponentFixture<ApproveAddressComponent>;
    let component: ApproveAddressComponent;
    let ref: MockedObject<DynamicDialogRef>;
    let api: MockedObject<AutomationApiService>;
    const pending = automation({
        name: 'Contracts to CRM', status: 'pending_approval', targetHost: 'crm.example.org',
        connectionName: 'Backups', bucket: 'legal', prefix: 'contracts/',
        createdBy: { type: 'oauth', name: 'Claude', tokenId: 't1' },
    });

    beforeEach(async () => {
        ref = spyObj<DynamicDialogRef<any>>('DynamicDialogRef', ['close']);
        api = spyObj<AutomationApiService>('AutomationApiService', ['approveAddress', 'delete']);
        api.approveAddress.mockReturnValue(of({ address: {} as any, automationsStarted: 1 }));
        api.delete.mockReturnValue(of(undefined));
        await TestBed.configureTestingModule({
            imports: [ApproveAddressComponent],
            providers: [
                { provide: DynamicDialogRef, useValue: ref },
                { provide: DynamicDialogConfig, useValue: { data: { automation: pending } } },
                { provide: AutomationApiService, useValue: api },
            ]
        }).compileComponents();
        fixture = TestBed.createComponent(ApproveAddressComponent);
        component = fixture.componentInstance;
        fixture.detectChanges();
    });

    const submit = () => fixture.nativeElement.querySelector('[data-testid="approve-submit"]') as HTMLButtonElement;

    it('names who set it up, the automation and the address', () => {
        const text = fixture.nativeElement.textContent;
        expect(text).toContain('Claude set up the automation Contracts to CRM');
        expect(fixture.nativeElement.querySelector('[data-testid="approve-host"]').textContent).toContain('crm.example.org');
        expect(text).toContain('Backups · legal/contracts/');
    });

    it('approves only once the host is typed, in any case', async () => {
        expect(submit().disabled).toBe(true);
        component.approve();
        expect(api.approveAddress).not.toHaveBeenCalled();
        component.typed = ' CRM.Example.org ';
        fixture.detectChanges();
        await fixture.whenStable();
        expect(submit().disabled).toBe(false);
        component.approve();
        expect(api.approveAddress).toHaveBeenCalledWith('crm.example.org', 'CRM.Example.org');
        expect(ref.close).toHaveBeenCalledWith('approved');
    });

    it('deletes the automation instead when the user does not approve', () => {
        component.deleteAutomation();
        expect(api.delete).toHaveBeenCalledWith(pending.id);
        expect(ref.close).toHaveBeenCalledWith('deleted');
    });

    it('stays open with the reason when the server refuses', () => {
        api.approveAddress.mockReturnValue(throwError(() => ({ status: 400, error: { errorCode: 'ConfirmationMismatch' } })));
        component.typed = 'crm.example.org';
        component.approve();
        expect(ref.close).not.toHaveBeenCalled();
        expect(component.error).toContain("isn't the address");
    });
});
