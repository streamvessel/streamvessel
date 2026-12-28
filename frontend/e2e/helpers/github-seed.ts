import { STUB_ACCESS_TOKEN } from './github-stub';

const SEEDED_GITHUB_ID = '5eeded00-0000-4000-8000-00000000091b';

export type GitHubSeed = {
    id: string;
    /** Every key the app must find, ready to hand to setExtensionStorage. */
    storage: Record<string, unknown>;
};

/**
 * A signed-in GitHub connection: the record, its token, and the view to open in.
 *
 * Three keys, not one. The token is deliberately kept off the record, and the view is
 * seeded too: both views show a repository, so which one loads has to be said rather
 * than assumed. github-tree-view.spec.ts overrides it.
 */
export function makeGitHubSeed(connectionName = 'e2e github'): GitHubSeed {
    return {
        id: SEEDED_GITHUB_ID,
        storage: {
            [`S3C_${SEEDED_GITHUB_ID}`]: {
                connectionId: SEEDED_GITHUB_ID,
                connectionName,
                connector: 'github',
                account: 'octocat',
                // Not ConnectionTypeEnum: importing it pulls a runtime src/ module into
                // the e2e bundle.
                type: 'local',
            },
            // A wrapper, not the raw token — only accessToken is ever read back.
            [`GHT_${SEEDED_GITHUB_ID}`]: { accessToken: STUB_ACCESS_TOKEN },
            explorer_view: 'explorer',
        },
    };
}
