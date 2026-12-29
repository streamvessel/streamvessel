import { provideHttpClient, withXhr } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { AzureEmptiedFoldersService } from './azure-emptied-folders.service';

describe('AzureEmptiedFoldersService', () => {
    it('names the folders to the backend, and answers those kept', () => {
        TestBed.configureTestingModule({ providers: [provideHttpClient(withXhr()), provideHttpClientTesting()] });
        const http = TestBed.inject(HttpTestingController);
        let kept: string[] | undefined;
        TestBed.inject(AzureEmptiedFoldersService)
            .remove({ connectionId: 'c1', rootId: 'logs' }, ['p/', 'p/q/']).subscribe(answer => kept = answer);

        const req = http.expectOne(r => r.url.endsWith('/api/s3/object/folder/emptied'));
        expect(req.request.method).toBe('POST');
        expect(req.request.body).toEqual({ folders: ['p/', 'p/q/'] });
        expect([req.request.params.get('connectionId'), req.request.params.get('bucket')]).toEqual(['c1', 'logs']);
        req.flush({ kept: ['p/'] });

        expect(kept).toEqual(['p/']);
        http.verify();
    });
});
