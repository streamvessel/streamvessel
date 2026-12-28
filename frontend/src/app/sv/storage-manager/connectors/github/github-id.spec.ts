import { childId, GITHUB_SURFACES, parseGitHubId, refFolderId, surfaceFolderId } from './github-id';

describe('the GitHub id scheme', () => {

    it('names the three folders a repository shows', () => {
        expect(GITHUB_SURFACES).toEqual(['code', 'releases', 'artifacts']);
        expect(surfaceFolderId('code')).toBe('code/');
    });

    it('reads a surface folder back', () => {
        expect(parseGitHubId('code/')).toEqual({ surface: 'code' });
    });

    it('reads a branch folder back', () => {
        expect(parseGitHubId(refFolderId('code', 'main'))).toEqual({ surface: 'code', ref: 'main' });
    });

    it('survives a branch name containing a slash', () => {
        const id = refFolderId('code', 'feature/x');
        expect(id).toBe('code/feature%2Fx/');
        expect(parseGitHubId(id)).toEqual({ surface: 'code', ref: 'feature/x' });
    });

    it('keeps a slash out of a tag name too', () => {
        expect(parseGitHubId(refFolderId('releases', 'v1/beta')))
            .toEqual({ surface: 'releases', ref: 'v1/beta' });
    });

    it('builds and reads a file under a branch', () => {
        const folder = childId(refFolderId('code', 'main'), 'src', true);
        const file = childId(folder, 'app.ts', false);
        expect(file).toBe('code/main/src/app.ts');
        expect(parseGitHubId(file)).toEqual({ surface: 'code', ref: 'main', path: 'src/app.ts' });
    });

    it('marks a folder with a trailing slash and keeps it through a round trip', () => {
        const folder = childId(refFolderId('code', 'main'), 'src', true);
        expect(folder).toBe('code/main/src/');
        expect(parseGitHubId(folder)).toEqual({ surface: 'code', ref: 'main', path: 'src/' });
    });

    it('leaves a path containing an encoded-looking name alone', () => {
        const file = childId(refFolderId('code', 'main'), 'a%2Fb.ts', false);
        expect(parseGitHubId(file).path).toBe('a%2Fb.ts');
    });

    // Without this, a listing that turns branches into rows rebuilds the exact ambiguity
    // the encoding removes: childId('code/', 'feature/x') would read back as branch
    // 'feature' holding a folder 'x'.
    it('encodes a branch even when built as a child of the code folder', () => {
        const id = childId(surfaceFolderId('code'), 'feature/x', true);
        expect(id).toBe('code/feature%2Fx/');
        expect(parseGitHubId(id)).toEqual({ surface: 'code', ref: 'feature/x' });
    });

    it('refuses an id it could not have produced', () => {
        expect(parseGitHubId('code/100%/')).toBeNull();
    });

    // folderPath() strips a trailing slash off a folder id, so parsing must survive one
    // that has been through it.
    it('reads a folder id that has lost its trailing slash', () => {
        expect(parseGitHubId('code/main')).toEqual({ surface: 'code', ref: 'main' });
    });

    it('refuses an id that names no surface', () => {
        expect(parseGitHubId('')).toBeNull();
        expect(parseGitHubId('branches/main/')).toBeNull();
    });
});
