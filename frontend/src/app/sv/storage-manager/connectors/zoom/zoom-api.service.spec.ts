import { HttpClientTestingModule, HttpTestingController } from '@angular/common/http/testing';
import { HttpErrorResponse } from '@angular/common/http';
import { TestBed } from '@angular/core/testing';
import { firstValueFrom } from 'rxjs';
import { ZoomApiService } from './zoom-api.service';
import { ArchiveSettings, RecordingsReauthorizeRequired } from '../recordings/recordings-api';
import { RECORDINGS_PROVIDER, SKIP_RETRY } from '../../../../interceptors/http-context-tokens';

describe('ZoomApiService', () => {
    let api: ZoomApiService;
    let http: HttpTestingController;

    beforeEach(() => {
        TestBed.configureTestingModule({ imports: [HttpClientTestingModule] });
        api = TestBed.inject(ZoomApiService);
        http = TestBed.inject(HttpTestingController);
    });

    afterEach(() => http.verify());

    it('marks the reads Zoom answers, so their 429 is not retried', () => {
        api.months('c1', 'me', 2026, false).subscribe();
        api.meetings('c1', 'me', 2026, 10, false).subscribe();
        api.fileLink('c1', { user: 'me', meeting: 'm' }, 'v.mp4').subscribe();

        for (const path of ['/months', '/meetings', '/file/link']) {
            const req = http.expectOne(r => r.url.endsWith(path));
            expect(req.request.context.get(RECORDINGS_PROVIDER), path).toBe(true);
            req.flush({});
        }
    });

    it('shares one months request between the callers that ask while it runs', () => {
        api.months('c1', 'me', 2026, false).subscribe();
        api.months('c1', 'me', 2026, false).subscribe();

        http.expectOne(r => r.url.endsWith('/months')).flush({ months: [] });
    });

    describe('meetings', () => {
        const meetingsOf = (pageToken?: string) => api.meetings('c1', 'me', 2026, 10, false, pageToken);
        const page = { meetings: [], nextPageToken: 'n' };

        it('is one request for the callers that ask while it runs, and a new one after', () => {
            const answers: unknown[] = [];
            meetingsOf().subscribe(a => answers.push(a));
            meetingsOf().subscribe(a => answers.push(a));
            meetingsOf('n').subscribe();

            http.expectOne(r => r.url.endsWith('/meetings') && !r.params.has('pageToken')).flush(page);
            http.expectOne(r => r.url.endsWith('/meetings') && r.params.get('pageToken') === 'n').flush(page);
            expect(answers).toEqual([page, page]);

            meetingsOf().subscribe();
            http.expectOne(r => r.url.endsWith('/meetings')).flush(page);
        });

        it('keeps the request for the caller still waiting when the other leaves', () => {
            let answer: unknown;
            const leaving = meetingsOf().subscribe();
            meetingsOf().subscribe(a => answer = a);

            leaving.unsubscribe();
            http.expectOne(r => r.url.endsWith('/meetings')).flush(page);

            expect(answer).toEqual(page);
        });

        it('sends a new request to a caller asking from inside the answer', () => {
            let again: unknown;
            meetingsOf().subscribe(() => meetingsOf().subscribe(a => again = a));

            http.expectOne(r => r.url.endsWith('/meetings')).flush(page);
            http.expectOne(r => r.url.endsWith('/meetings')).flush(page);

            expect(again).toEqual(page);
        });

        it('keeps a newer request shared when the older one it replaced finishes', () => {
            // Asked from inside the answer, so still running once the first has finished.
            meetingsOf().subscribe(() => meetingsOf().subscribe());
            http.expectOne(r => r.url.endsWith('/meetings')).flush(page);

            meetingsOf().subscribe();
            http.expectOne(r => r.url.endsWith('/meetings')).flush(page);
        });

        it('asks again after every caller left, and after a failure', () => {
            meetingsOf().subscribe().unsubscribe();
            expect(http.expectOne(r => r.url.endsWith('/meetings')).cancelled).toBe(true);

            meetingsOf().subscribe({ error: () => undefined });
            http.expectOne(r => r.url.endsWith('/meetings')).flush('', { status: 500, statusText: 'x' });

            meetingsOf().subscribe();
            http.expectOne(r => r.url.endsWith('/meetings')).flush(page);
        });
    });

    it('asks which kinds the server offers', async () => {
        const answer = firstValueFrom(api.availability());
        http.expectOne(r => r.url.endsWith('/be/api/zoom/availability')).flush({ personal: true });

        expect(await answer).toEqual({ personal: true, company: false });
    });

    it('authorizes with the redirect, and the connection only when signing one in again', async () => {
        const fresh = firstValueFrom(api.authorize('personal', 'https://app/cb'));
        const first = http.expectOne(r => r.method === 'POST' && r.url.endsWith('/api/zoom/authorize'));
        expect(first.request.body).toEqual({ kind: 'personal', redirectUri: 'https://app/cb' });
        first.flush({ authorizeUrl: 'https://zoom.us/oauth/authorize?state=s', state: 's' });
        await fresh;

        const again = firstValueFrom(api.authorize('company', 'https://app/cb', 'c9'));
        http.expectOne(r => r.url.endsWith('/api/zoom/authorize')).flush({ authorizeUrl: 'u', state: 's' });
        await again;
    });

    it('completes once, never retried, and marks the row an account connection', async () => {
        const saved = firstValueFrom(api.complete('code', 'state', 'My Zoom'));
        const request = http.expectOne(r => r.method === 'POST' && r.url.endsWith('/api/zoom/connections'));
        expect(request.request.body).toEqual({ code: 'code', state: 'state', connectionName: 'My Zoom' });
        expect(request.request.context.get(SKIP_RETRY)).toBe(true);
        request.flush({ connectionId: 'c1', connector: 'zoom', connectionName: 'My Zoom', account: 'a@x',
            grantKind: 'personal', grantStatus: 'active' });

        expect((await saved).type).toBe('cloud');
    });

    it('keeps the meeting in the query, so a uuid\'s slash reaches the backend', async () => {
        const read = firstValueFrom(api.meeting('c1', { user: 'me', meeting: '/a//b==' }));
        const request = http.expectOne(r => r.url.endsWith('/api/zoom/c1/meeting'));
        expect(request.request.params.get('meeting')).toBe('/a//b==');
        expect(request.request.params.has('trash')).toBe(false);
        request.flush({ uuid: '/a//b==', files: [] });
        await read;
    });

    it('answers null for a connection with no archive rule', async () => {
        const rule = firstValueFrom(api.archive('c1'));
        http.expectOne(r => r.url.endsWith('/api/zoom/c1/archive')).flush('', { status: 404, statusText: 'Not Found' });

        expect(await rule).toBeNull();
    });

    it('reads the users from zoomUserIds where an older backend sends no userIds', async () => {
        const rule = firstValueFrom(api.archive('c1'));
        http.expectOne(r => r.url.endsWith('/api/zoom/c1/archive')).flush({ zoomUserIds: ['a@x'], kinds: [] });

        const read = await rule;
        expect(read.userIds).toEqual(['a@x']);
        expect((read as any).zoomUserIds).toBeUndefined();
    });

    it('saves, deletes and runs the rule on its own routes', async () => {
        const settings = { destinationConnectionId: 'd', destinationBucket: 'b', userIds: ['u1'] } as ArchiveSettings;
        const saved = firstValueFrom(api.saveArchive('c1', settings));
        const put = http.expectOne(r => r.method === 'PUT' && r.url.endsWith('/api/zoom/c1/archive'));
        // Both names: a backend older than Webex reads only zoomUserIds.
        expect(put.request.body).toEqual({ ...settings, zoomUserIds: ['u1'] });
        put.flush({ ...settings, copied: 0, trashed: 0, failed: 0, recentFailures: [] });
        expect((await saved).userIds).toEqual(['u1']);

        const run = firstValueFrom(api.runArchive('c1'), { defaultValue: undefined });
        http.expectOne(r => r.method === 'POST' && r.url.endsWith('/api/zoom/c1/archive/run'))
            .flush(null, { status: 202, statusText: 'Accepted' });
        await run;

        const removed = firstValueFrom(api.deleteArchive('c1'), { defaultValue: undefined });
        http.expectOne(r => r.method === 'DELETE' && r.url.endsWith('/api/zoom/c1/archive'))
            .flush(null, { status: 204, statusText: 'No Content' });
        await removed;
    });

    it('reads ZoomReauthorize in each shape the backend may send it', () => {
        const conflict = (error: unknown) => new HttpErrorResponse({ status: 409, error });

        expect(api.isReauthorize(conflict({ errorCode: 'ZoomReauthorize' }))).toBe(true);
        expect(api.isReauthorize(conflict({ code: 'ZoomReauthorize' }))).toBe(true);
        expect(api.isReauthorize(conflict({ fieldErrors: [{ errorCode: 'ZoomReauthorize' }] }))).toBe(true);
        expect(api.isReauthorize(conflict({ errorCode: 'SomethingElse' }))).toBe(false);
        expect(api.isReauthorize(new HttpErrorResponse({ status: 404, error: { errorCode: 'ZoomReauthorize' } }))).toBe(false);
    });

    it('turns a lost grant into the user-facing error named after Zoom\'s code', () => {
        const error = api.reauthorizeRequired();

        expect(error).toBeInstanceOf(RecordingsReauthorizeRequired);
        expect(error.name).toBe('ZoomReauthorizeRequired');
        expect(error.message).toContain('Zoom needs you to sign in again');
        expect(api.isReauthorize(error)).toBe(true);
    });
});
