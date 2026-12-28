import type { MockedObject } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { Subject, of, throwError } from 'rxjs';
import { MessageService } from 'primeng/api';
import { DialogService } from 'primeng/dynamicdialog';
import { AppMessagesService } from '../../service/app-messages.service';
import { AutomationApiService } from './automation-api.service';
import { AutomationDialogService } from './automation-dialog.service';
import { ApproveAddressComponent } from './dialogs/approve-address.component';
import { automation } from './testing/automation-fixtures';
import { spyObj } from '../../../testing/spy-obj';

describe('AutomationDialogService', () => {
    let service: AutomationDialogService;
    let api: MockedObject<AutomationApiService>;
    let dialogs: MockedObject<DialogService>;
    let closed: Subject<unknown>;
    const off = automation({ status: 'disabled', targetHost: 'crm.example.org' });
    const notApproved = { status: 409, error: { errorCode: 'AddressNotApproved' } };

    beforeEach(() => {
        api = spyObj<AutomationApiService>('AutomationApiService', ['resume']);
        closed = new Subject<unknown>();
        dialogs = spyObj<DialogService>('DialogService', ['open']);
        dialogs.open.mockReturnValue({ onClose: closed } as any);
        TestBed.configureTestingModule({ providers: [
                AutomationDialogService,
                { provide: AutomationApiService, useValue: api },
                { provide: DialogService, useValue: dialogs },
                { provide: AppMessagesService, useValue: spyObj<AppMessagesService>('AppMessagesService', ['showSuccess']) },
                { provide: MessageService, useValue: spyObj<MessageService>('MessageService', ['add']) },
            ] });
        service = TestBed.inject(AutomationDialogService);
    });

    it('turns on directly where the address is approved', () => {
        api.resume.mockReturnValue(of({ ...off, status: 'active' }));
        let result: unknown;
        service.resume(off).subscribe(a => result = a);
        expect(dialogs.open).not.toHaveBeenCalled();
        expect(result).toEqual(expect.objectContaining({ status: 'active' }));
    });

    // If its address was removed meanwhile, resume is refused until the address is approved again.
    it('asks for the address when it was removed, then turns on', () => {
        api.resume.mockReturnValueOnce(throwError(() => notApproved)).mockReturnValueOnce(of({ ...off, status: 'active' }));
        let result: unknown;
        service.resume(off).subscribe(a => result = a);
        expect(dialogs.open).toHaveBeenCalledWith(ApproveAddressComponent, expect.objectContaining({
            data: { automation: off }, closable: false, closeOnEscape: false
        }));
        closed.next('approved');
        expect(api.resume).toHaveBeenCalledTimes(2);
        expect(result).toEqual(expect.objectContaining({ status: 'active' }));
    });

    it('answers null when the user deletes it instead', () => {
        api.resume.mockReturnValue(throwError(() => notApproved));
        let result: unknown = 'unset';
        service.resume(off).subscribe(a => result = a);
        closed.next('deleted');
        expect(result).toBeNull();
        expect(api.resume).toHaveBeenCalledTimes(1);
    });

    it('passes any other refusal on', () => {
        api.resume.mockReturnValue(throwError(() => ({ status: 500 })));
        let failed = false;
        service.resume(off).subscribe({ error: () => failed = true });
        expect(failed).toBe(true);
        expect(dialogs.open).not.toHaveBeenCalled();
    });
});
