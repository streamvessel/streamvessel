import type { MockedObject } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { firstValueFrom, of } from 'rxjs';
import { GitHubLfsService } from './github-lfs.service';
import { GitHubApiService } from './github-api.service';
import { spyObj } from '../../../../../testing/spy-obj';

const POINTER = {
    oid: 'sha256:4d7a214614ab2935c943f9e0ff69d22eadbb8f32b1258daaa5e2ca24d17e2393',
    size: 13212672,
};
const HASH = '4d7a214614ab2935c943f9e0ff69d22eadbb8f32b1258daaa5e2ca24d17e2393';
const HREF = 'https://github-cloud.githubusercontent.com/storage/k/1?sig=abc';

describe('GitHubLfsService', () => {

    let lfs: GitHubLfsService;
    let api: MockedObject<GitHubApiService>;

    beforeEach(() => {
        api = spyObj<GitHubApiService>('GitHubApiService', ['lfsBatch']);
        TestBed.configureTestingModule({
            providers: [{ provide: GitHubApiService, useValue: api }],
        });
        lfs = TestBed.inject(GitHubLfsService);
    });

    function answers(...objects: unknown[]): void {
        api.lfsBatch.mockReturnValue(of({ objects }));
    }

    function asked(pointer = POINTER): Promise<string | Error> {
        return firstValueFrom(lfs.downloadHref('c1', 'octo/site', pointer, 'clip.mp4'))
            .catch((e: Error) => e);
    }

    // Measured against a real repository: sending the hash with its algorithm prefix
    // answers 'Object does not exist on the server'.
    it('asks for the bare hash, without the algorithm prefix', async () => {
        answers({ oid: HASH, size: POINTER.size, actions: { download: { href: HREF } } });

        await asked();

        expect(api.lfsBatch).toHaveBeenCalledWith('c1', 'octo/site', {
            operation: 'download',
            transfers: ['basic'],
            objects: [{ oid: HASH, size: 13212672 }],
        });
    });

    it('sends a hash carrying no algorithm unchanged', async () => {
        answers({ actions: { download: { href: HREF } } });

        await asked({ oid: HASH, size: 12 });

        expect(vi.mocked(api.lfsBatch).mock.lastCall[2])
            .toEqual(expect.objectContaining({ objects: [{ oid: HASH, size: 12 }] }));
    });

    it('answers with the signed link', async () => {
        answers({ actions: { download: { href: HREF } } });

        expect(await asked()).toBe(HREF);
    });

    // GitHub reports an object it does not hold inside a 200, per object, rather than as
    // a failed request. A repository with no LFS at all answers the same way.
    it('names the file when GitHub does not hold its contents', async () => {
        answers({ oid: HASH, error: { code: 404, message: 'Object does not exist on the server' } });

        const failure = await asked() as Error;

        expect(failure.message).toContain('clip.mp4');
        expect(failure.message).toContain('does not have the contents');
        expect(failure.message).toContain('pointer');
    });

    it('fails the same way when the object carries no download link', async () => {
        answers({ oid: HASH, actions: {} });

        expect((await asked() as Error).message).toContain('clip.mp4');
    });

    it('fails the same way when the reply carries an empty object list', async () => {
        answers();

        expect((await asked() as Error).message).toContain('clip.mp4');
    });

    // HttpClient yields null for an empty 200 body.
    it('fails the same way when there is no reply body at all', async () => {
        api.lfsBatch.mockReturnValue(of(null));

        expect((await asked() as Error).message).toContain('clip.mp4');
    });

    // Every other per-object code is about the request rather than the file: a refused
    // token and a rate limit both arrive this way, and neither means the content is gone.
    it('does not claim the content is gone when GitHub refused the lookup', async () => {
        answers({ oid: HASH, error: { code: 403, message: 'Rate limit exceeded' } });

        const failure = await asked() as Error;

        expect(failure.message).toContain('clip.mp4');
        expect(failure.message).toContain('Rate limit exceeded');
        expect(failure.message).not.toContain('no longer stored');
    });

    it('says only that GitHub would not answer when the refusal carries no reason', async () => {
        answers({ oid: HASH, error: {} });

        const failure = await asked() as Error;

        expect(failure.message).toContain('clip.mp4');
        expect(failure.message).not.toContain('undefined');
    });
});
