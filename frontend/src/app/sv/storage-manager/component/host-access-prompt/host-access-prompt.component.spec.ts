import type { MockedObject } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { DynamicDialogConfig, DynamicDialogRef } from 'primeng/dynamicdialog';
import { HostAccessPromptComponent } from './host-access-prompt.component';
import { HostPermissions } from '../../../../service/runtime/host-permissions';
import { spyObj } from '../../../../../testing/spy-obj';

describe('HostAccessPromptComponent', () => {
    let component: HostAccessPromptComponent;
    let perms: MockedObject<HostPermissions>;
    let ref: MockedObject<DynamicDialogRef>;

    function build(): void {
        perms = spyObj<HostPermissions>('HostPermissions', ['contains', 'request']);
        ref = spyObj<DynamicDialogRef<any>>('DynamicDialogRef', ['close']);
        TestBed.configureTestingModule({
            declarations: [HostAccessPromptComponent],
            providers: [
                { provide: HostPermissions, useValue: perms },
                { provide: DynamicDialogRef, useValue: ref },
                { provide: DynamicDialogConfig, useValue: { data: { host: 's3.wasabisys.com', origins: ['https://s3.wasabisys.com/*'] } } },
            ],
        });
        component = TestBed.createComponent(HostAccessPromptComponent).componentInstance;
    }

    it('allow() closes with true when the grant succeeds', async () => {
        build();
        perms.request.mockResolvedValue(true);
        await component.allow();
        expect(perms.request).toHaveBeenCalledWith(['https://s3.wasabisys.com/*']);
        expect(ref.close).toHaveBeenCalledWith(true);
    });

    it('allow() switches to denied state when the grant is refused', async () => {
        build();
        perms.request.mockResolvedValue(false);
        await component.allow();
        expect(component.state).toBe('denied');
        expect(ref.close).not.toHaveBeenCalled();
    });

    it('cancel() closes with false', () => {
        build();
        component.cancel();
        expect(ref.close).toHaveBeenCalledWith(false);
    });

    it('allow() shows the denied state when request() rejects (no unhandled throw)', async () => {
        build();
        perms.request.mockRejectedValue(new Error('no user gesture'));
        await component.allow();
        expect(component.state).toBe('denied');
        expect(ref.close).not.toHaveBeenCalled();
    });
});
