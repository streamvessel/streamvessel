import { HttpClientTestingModule, HttpTestingController } from '@angular/common/http/testing';
import { HttpErrorResponse } from '@angular/common/http';
import { TestBed } from '@angular/core/testing';
import { firstValueFrom } from 'rxjs';
import { WebexApiService } from './webex-api.service';
import { RecordingsReauthorizeRequired } from '../recordings/recordings-api';

describe('WebexApiService', () => {
    let api: WebexApiService;
    let http: HttpTestingController;

    beforeEach(() => {
        TestBed.configureTestingModule({ imports: [HttpClientTestingModule] });
        api = TestBed.inject(WebexApiService);
        http = TestBed.inject(HttpTestingController);
    });

    afterEach(() => http.verify());

    it('speaks the /api/webex routes', async () => {
        const answer = firstValueFrom(api.availability());
        http.expectOne(r => r.url.endsWith('/be/api/webex/availability')).flush({ company: true });

        expect(await answer).toEqual({ personal: false, company: true });
    });

    it('reads WebexReauthorize, and not Zoom\'s code, as a lost grant', () => {
        const conflict = (errorCode: string) => new HttpErrorResponse({ status: 409, error: { errorCode } });

        expect(api.isReauthorize(conflict('WebexReauthorize'))).toBe(true);
        expect(api.isReauthorize(new RecordingsReauthorizeRequired('Webex', 'WebexReauthorize'))).toBe(true);
        expect(api.isReauthorize(conflict('ZoomReauthorize'))).toBe(false);
        expect(api.isReauthorize(new RecordingsReauthorizeRequired('Zoom', 'ZoomReauthorize'))).toBe(false);
    });

    it('saves the users under both names and reads them back as userIds', async () => {
        const saved = firstValueFrom(api.saveArchive('c1', {
            destinationConnectionId: 'd', destinationBucket: 'b', destinationPrefix: 'webex/', kinds: ['VIDEO'],
            userIds: ['a@x'], afterCopy: 'KEEP', trashAfterDays: 0, intervalHours: 24, archiveFrom: '2026-10-01',
            enabled: true,
        }));
        const put = http.expectOne(r => r.method === 'PUT' && r.url.endsWith('/api/webex/c1/archive'));
        expect(put.request.body.userIds).toEqual(['a@x']);
        expect(put.request.body.zoomUserIds).toEqual(['a@x']);
        put.flush({ ...put.request.body, copied: 0, trashed: 0, failed: 0, recentFailures: [] });

        expect((await saved).userIds).toEqual(['a@x']);
    });
});
