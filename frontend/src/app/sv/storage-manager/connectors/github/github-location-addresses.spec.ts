import { gitHubLocationAddresses } from './github-location-addresses';

describe('gitHubLocationAddresses', () => {
    const repo = 'octo/app';
    const url = (folderId: string, releaseUrl?: string) => gitHubLocationAddresses(repo, folderId, releaseUrl)?.full.text;

    it('copies the repository root as its page, and the repository name', () => {
        expect(gitHubLocationAddresses(repo, '')).toEqual({
            full: { text: 'https://github.com/octo/app', label: 'Copy URL' },
            root: { text: 'octo/app', label: 'Copy repository name' },
        });
    });

    it('copies a code folder as its tree page, and its path within the branch', () => {
        expect(url('code/')).toBe('https://github.com/octo/app/branches');
        expect(url('code/main/')).toBe('https://github.com/octo/app/tree/main');
        const folder = gitHubLocationAddresses(repo, 'code/main/src/my app/');
        expect(folder?.full.text).toBe('https://github.com/octo/app/tree/main/src/my%20app');
        expect(folder?.key).toEqual({ text: 'src/my app/', label: 'Copy folder path' });
    });

    it('writes a branch with a slash as GitHub does, not as the id encodes it', () => {
        expect(url('code/feature%2Fx/src/')).toBe('https://github.com/octo/app/tree/feature/x/src');
    });

    it('copies a release as the page GitHub gave it, and has nothing for one without', () => {
        expect(url('releases/')).toBe('https://github.com/octo/app/releases');
        expect(url('releases/42/', 'https://github.com/octo/app/releases/tag/untagged-1f2e'), 'a draft, whose page is not its tag\'s').toBe('https://github.com/octo/app/releases/tag/untagged-1f2e');
        expect(gitHubLocationAddresses(repo, 'releases/42/')).toBeUndefined();
    });

    it('copies a workflow run as its page, and has nothing for the artifacts outside any run', () => {
        expect(url('artifacts/')).toBe('https://github.com/octo/app/actions');
        expect(url('artifacts/123/')).toBe('https://github.com/octo/app/actions/runs/123');
        expect(gitHubLocationAddresses(repo, 'artifacts/0/')).toBeUndefined();
    });

    it('has nothing for an id it did not make', () => {
        expect(gitHubLocationAddresses(repo, 'wiki/')).toBeUndefined();
    });
});
