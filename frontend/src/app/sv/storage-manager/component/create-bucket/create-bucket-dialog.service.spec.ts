import { DialogService } from 'primeng/dynamicdialog';
import { CreateBucketDialogService } from './create-bucket-dialog.service';
import { CreateBucketDialogComponent } from './create-bucket-dialog.component';
import { spyObj } from '../../../../../testing/spy-obj';

describe('CreateBucketDialogService', () => {
    // PrimeNG's own Escape listener closes the dialog whatever `closable` says, so a create in
    // flight would be dropped: the bucket made, nothing selected. The component owns Escape.
    it('leaves Escape to the dialog, which ignores it while a create is in flight', () => {
        const dialogs = spyObj<DialogService>('DialogService', ['open']);
        new CreateBucketDialogService(dialogs).open({
            connectionId: 'c', connectionName: 'C', offer: { field: 'free', region: '', help: '' },
        });

        expect(dialogs.open).toHaveBeenCalledWith(CreateBucketDialogComponent, expect.objectContaining({
            closeOnEscape: false,
            data: expect.objectContaining({ connectionId: 'c', connectionName: 'C' }),
        }));
    });
});
