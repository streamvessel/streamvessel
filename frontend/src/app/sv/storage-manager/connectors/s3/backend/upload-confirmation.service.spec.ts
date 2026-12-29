import { fakeAsync, tick } from '@angular/core/testing';
import { of } from 'rxjs';
import type { MockedObject } from 'vitest';
import { spyObj } from '../../../../../../testing/spy-obj';
import { ConnectionScope } from '../../../common/connection-scope';
import { S3BackendService } from './s3-backend.service';
import { UPLOAD_CONFIRM_MS, UPLOAD_CONFIRMS_PER_REQUEST, UploadConfirmationService } from './upload-confirmation.service';

describe('UploadConfirmationService', () => {
    let backend: MockedObject<S3BackendService>;
    let service: UploadConfirmationService;
    const drop: ConnectionScope = { connectionId: 'c1', rootId: 'media' } as ConnectionScope;
    const other: ConnectionScope = { connectionId: 'c2', rootId: 'media' } as ConnectionScope;

    beforeEach(() => {
        backend = spyObj<S3BackendService>('S3BackendService', ['confirmUploads']);
        backend.confirmUploads.mockReturnValue(of(undefined));
        service = new UploadConfirmationService(backend);
    });

    it('gathers a folder of files into one call per storage', fakeAsync(() => {
        service.confirm(drop, 'drop/a.txt');
        service.confirm(drop, 'drop/b.txt');
        service.confirm(other, 'x.txt');
        expect(backend.confirmUploads).not.toHaveBeenCalled();

        tick(UPLOAD_CONFIRM_MS);

        expect(backend.confirmUploads.mock.calls).toEqual([
            [drop, ['drop/a.txt', 'drop/b.txt']],
            [other, ['x.txt']],
        ]);
    }));

    it('sends at once when a call is full', fakeAsync(() => {
        for (let i = 0; i < UPLOAD_CONFIRMS_PER_REQUEST + 1; i++) service.confirm(drop, `drop/${i}.txt`);

        expect(backend.confirmUploads).toHaveBeenCalledTimes(1);
        expect(backend.confirmUploads.mock.calls[0][1].length).toBe(UPLOAD_CONFIRMS_PER_REQUEST);
        tick(UPLOAD_CONFIRM_MS);
        expect(backend.confirmUploads.mock.calls[1][1]).toEqual([`drop/${UPLOAD_CONFIRMS_PER_REQUEST}.txt`]);
    }));
});
