import { McpToken } from '../../../common/service/dto/McpToken';
import { McpTokenOnMyConnection } from '../../../common/service/mcp/mcp-token-places.service';
import { S3Connection } from '../../service/dto/S3Connection';
import { aiCountLabel, aiRevokeMessage, filterAiShareRows, removesPlaceOnly, toAiShareRows } from './ai-share-row-model';

const key = (over: Partial<McpToken> = {}): McpToken => ({
    id: 'k1', name: 'Claude Code', tokenPrefix: 'svmcp_x', scope: 'READ',
    createdAt: '2026-08-01T00:00:00Z', lastUsedAt: null, expiresAt: null, revokedAt: null,
    scopes: [{ connectionId: 'c1', bucket: 'media', keyPrefix: 'team/' }], ...over,
});

const theirs = (over: Partial<McpTokenOnMyConnection> = {}): McpTokenOnMyConnection => ({
    tokenId: 't1', holderEmail: 'sam@acme.io', name: 'Cursor', kind: 'PERSONAL', filePermissions: ['LIST'],
    expiresAt: null, lastUsedAt: null, scopes: [{ connectionId: 'c1', bucket: 'logs' }], ...over,
});

const CONNECTIONS = [
    { connectionId: 'c1', connectionName: 'Prod' } as S3Connection,
    { connectionId: 'c2', connectionName: 'Archive' } as S3Connection,
];

describe('toAiShareRows', () => {

    it('makes one row per place, for active agent keys and apps limited to some places', () => {
        const rows = toAiShareRows([
            key({ scopes: [{ connectionId: 'c1', bucket: 'media' }, { connectionId: 'c2' }] }),
            key({ id: 'all', scopes: [] }),
            key({ id: 'old', expiresAt: '2020-01-01T00:00:00Z' }),
            key({ id: 'gone', revokedAt: '2026-08-02T00:00:00Z' }),
            key({ id: 'app', purpose: 'AUTOMATION' }),
            key({ id: 'shared', scopes: [{ connectionId: 'not-mine', bucket: 'x' }] }),
        ], [], CONNECTIONS);

        expect(rows.map(row => [row.rowId, row.connectionName, row.bucket])).toEqual([
            ['k1:1', 'Archive', ''],
            ['k1:0', 'Prod', 'media'],
        ]);
        expect(rows.every(row => row.own)).toBe(true);
    });

    it('lists others\' keys read-only, after the caller\'s own on the same connection', () => {
        const rows = toAiShareRows([key()], [theirs()], CONNECTIONS);

        expect(rows.map(row => [row.name, row.own, row.holderEmail])).toEqual([
            ['Claude Code', true, null],
            ['Cursor', false, 'sam@acme.io'],
        ]);
        expect(rows[1].dimConnection).toBe(true);
    });

    it('takes one place off a key that reaches more, and ends a key that reaches only this one', () => {
        const rows = toAiShareRows([
            key({ id: 'two', scopes: [{ id: 's1', connectionId: 'c1', bucket: 'media' }, { id: 's2', connectionId: 'c1', bucket: 'logs' }] }),
            key({ id: 'one', scopes: [{ id: 's3', connectionId: 'c2', bucket: 'old' }] }),
        ], [theirs({ scopes: [{ connectionId: 'c1', bucket: 'a' }, { connectionId: 'c1', bucket: 'b' }] })], CONNECTIONS);

        expect(rows.map(row => [row.tokenId, row.scopeId ?? null, removesPlaceOnly(row)])).toEqual([
            ['one', 's3', false],
            ['two', 's1', true],
            ['two', 's2', true],
            ['t1', null, false],
            ['t1', null, false],
        ]);
    });

    it('reads a token with no kind as a key, and drops a prefix that came without a bucket', () => {
        const [row] = toAiShareRows([key({ scopes: [{ connectionId: 'c1', keyPrefix: 'x/' }] })], [], CONNECTIONS);
        expect([row.kind, row.bucket, row.keyPrefix]).toEqual(['PERSONAL', '', '']);
    });
});

describe('filterAiShareRows', () => {

    const rows = toAiShareRows([key(), key({ id: 'k2', name: 'ChatGPT', kind: 'OAUTH', scopes: [{ connectionId: 'c2', bucket: 'b' }] })],
        [theirs()], CONNECTIONS);

    it('matches the app name, the holder, the connection and the place', () => {
        const names = (text: string) => filterAiShareRows(rows, { text, connectionId: null }).map(row => row.name);
        expect(names('chatgpt')).toEqual(['ChatGPT']);
        expect(names('SAM@')).toEqual(['Cursor']);
        expect(names('archive')).toEqual(['ChatGPT']);
        expect(names('s3://media/team')).toEqual(['Claude Code']);
    });

    it('keeps one connection', () => {
        expect(filterAiShareRows(rows, { text: '', connectionId: 'c1' }).map(row => row.name)).toEqual(['Claude Code', 'Cursor']);
    });
});

describe('AI row wording', () => {

    it('counts places', () => {
        expect(aiCountLabel(1, 1)).toBe('1 AI app place');
        expect(aiCountLabel(2, 5)).toBe('2 of 5 AI app places');
    });

    it('says a revoke ends a key everywhere, and a disconnect can be undone from the app', () => {
        const [row] = toAiShareRows([key()], [], CONNECTIONS);
        expect(aiRevokeMessage(row)).toContain('stops working everywhere');
        expect(aiRevokeMessage(row)).toContain('s3://media/team/ on “Prod”');
        expect(aiRevokeMessage({ ...row, kind: 'OAUTH' })).toContain('connect it again');
    });
});
