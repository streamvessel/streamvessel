import {
    filePermissionsOf, offeredFilePermissions, presetOf, shareLevelNeeded, sortedPermissions,
    unusualSetNote, writesWithoutReplacing, anyPermissionWorksAt, mayWatchFolders, historyOf, historyPermissions,
    historyChoicesWithin, heldFilePermissionOptions, onCurrentFile, accessWithHistoryOf
} from './mcp-file-permissions';

describe('mcp-file-permissions', () => {

    describe('offeredFilePermissions', () => {
        it('offers exactly the files: scopes the request names, in declaration order', () => {
            expect(offeredFilePermissions('files:write files:list')).toEqual(['LIST', 'WRITE']);
            expect(offeredFilePermissions('mcp:read mcp:write files:list files:read files:write'))
                .toEqual(['LIST', 'OPEN', 'WRITE']);
        });

        it('offers write alone when the app asked to write only', () => {
            expect(offeredFilePermissions('files:write')).toEqual(['WRITE']);
        });

        it('reads the shorthands from a server that lists no files: scope', () => {
            expect(offeredFilePermissions('mcp:read')).toEqual(['LIST', 'OPEN']);
            expect(offeredFilePermissions('mcp:read mcp:write')).toEqual(['LIST', 'OPEN', 'WRITE']);
            expect(offeredFilePermissions('mcp:full')).toEqual(['LIST', 'OPEN', 'WRITE', 'REPLACE_AND_DELETE']);
        });

        it('offers nothing when no scope of ours is named', () => {
            expect(offeredFilePermissions(null)).toEqual([]);
            expect(offeredFilePermissions('  openid   offline_access ')).toEqual([]);
            expect(offeredFilePermissions('files:everything')).toEqual([]);
        });
    });

    it('names a preset only for the exact set it ticks', () => {
        expect(presetOf(['OPEN', 'LIST'])).toBe('read-only');
        expect(presetOf(['WRITE'])).toBe('write-only');
        expect(presetOf(['LIST', 'OPEN', 'WRITE'])).toBe('read-and-write');
        expect(presetOf(['LIST', 'OPEN', 'WRITE', 'REPLACE_AND_DELETE'])).toBe('full');
        expect(presetOf(['LIST', 'WRITE'])).toBeNull();
        expect(presetOf([])).toBeNull();
    });

    it('keeps declaration order without repeats', () => {
        expect(sortedPermissions(['REPLACE_AND_DELETE', 'LIST', 'LIST'])).toEqual(['LIST', 'REPLACE_AND_DELETE']);
    });

    describe('a listed key', () => {
        it('reads its permissions, and falls back to the old tier from an older backend', () => {
            expect(filePermissionsOf({ scope: null, filePermissions: ['WRITE'] })).toEqual(['WRITE']);
            expect(filePermissionsOf({ scope: 'FULL' })).toEqual(['LIST', 'OPEN', 'WRITE', 'REPLACE_AND_DELETE']);
        });
    });

    it('flags a set that writes without replacing, for the upload-link caveat', () => {
        expect(writesWithoutReplacing(['WRITE'])).toBe(true);
        expect(writesWithoutReplacing(['LIST', 'OPEN', 'WRITE'])).toBe(true);
        expect(writesWithoutReplacing(['WRITE', 'REPLACE_AND_DELETE'])).toBe(false);
        expect(writesWithoutReplacing(['LIST', 'OPEN'])).toBe(false);
    });

    it('notes an odd set without refusing it', () => {
        expect(unusualSetNote(['REPLACE_AND_DELETE'])).toContain('delete only files whose exact names');
        expect(unusualSetNote(['OPEN'])).toContain('open only files whose exact names');
        expect(unusualSetNote(['OPEN'])).toContain('the token');
        expect(unusualSetNote(['OPEN'], 'app')).toContain('the app');
        expect(unusualSetNote(['WRITE'])).toBeNull();
        expect(unusualSetNote(['LIST', 'OPEN', 'WRITE', 'REPLACE_AND_DELETE'])).toBeNull();
    });

    it('names the share level every held permission needs', () => {
        expect(shareLevelNeeded(['LIST', 'OPEN'])).toBe('READ');
        expect(shareLevelNeeded(['WRITE'])).toBe('WRITE_ONLY');
        expect(shareLevelNeeded(['LIST', 'WRITE'])).toBe('WRITE');
        expect(shareLevelNeeded(['LIST', 'REPLACE_AND_DELETE'])).toBe('FULL');
    });

    it('says whether any held permission works at a share level', () => {
        expect(anyPermissionWorksAt(['WRITE'], 'READ')).toBe(false);
        expect(anyPermissionWorksAt(['WRITE', 'OPEN'], 'READ')).toBe(true);
        expect(anyPermissionWorksAt(['REPLACE_AND_DELETE'], 'WRITE')).toBe(false);
        expect(anyPermissionWorksAt(['REPLACE_AND_DELETE'], 'FULL')).toBe(true);
        expect(anyPermissionWorksAt(['WRITE'], 'WRITE_ONLY')).toBe(true);
        expect(anyPermissionWorksAt(['LIST', 'OPEN'], 'WRITE_ONLY')).toBe(false);
    });

    it('lets an automation watch folders only with List files and Open files', () => {
        expect(mayWatchFolders(['LIST', 'OPEN'])).toBe(true);
        expect(mayWatchFolders(['LIST', 'WRITE'])).toBe(false);
    });

    describe('history', () => {
        it('offers the history scopes a request names, after the four', () => {
            expect(offeredFilePermissions('files:purge files:list files:history'))
                .toEqual(['LIST', 'HISTORY', 'PURGE_HISTORY']);
            // An mcp: shorthand never holds history.
            expect(offeredFilePermissions('mcp:full')).toEqual(['LIST', 'OPEN', 'WRITE', 'REPLACE_AND_DELETE']);
        });

        it('keeps history in a sorted set, and leaves the preset to the four', () => {
            expect(sortedPermissions(['PURGE_HISTORY', 'LIST', 'HISTORY'])).toEqual(['LIST', 'HISTORY', 'PURGE_HISTORY']);
            expect(presetOf(['LIST', 'OPEN', 'HISTORY'])).toBe('read-only');
            expect(onCurrentFile(['HISTORY', 'WRITE'])).toEqual(['WRITE']);
        });

        it('turns each History choice into its permissions and back', () => {
            expect(historyPermissions('NONE')).toEqual([]);
            expect(historyPermissions('SEE')).toEqual(['HISTORY']);
            expect(historyPermissions('PURGE')).toEqual(['HISTORY', 'PURGE_HISTORY']);
            expect(historyOf(['LIST'])).toBe('NONE');
            expect(historyOf(['HISTORY'])).toBe('SEE');
            expect(historyOf(['HISTORY', 'PURGE_HISTORY'])).toBe('PURGE');
            // Purge history alone deletes nothing: the server asks for both.
            expect(historyOf(['PURGE_HISTORY'])).toBe('NONE');
        });

        it('offers only the History choices a consent ceiling covers', () => {
            expect(historyChoicesWithin(['LIST']).map(o => o.value)).toEqual(['NONE']);
            expect(historyChoicesWithin(['LIST', 'HISTORY']).map(o => o.value)).toEqual(['NONE', 'SEE']);
            expect(historyChoicesWithin(['HISTORY', 'PURGE_HISTORY']).map(o => o.value)).toEqual(['NONE', 'SEE', 'PURGE']);
        });

        it('lists a key\'s history permissions last, by the names the AI apps page shows', () => {
            expect(heldFilePermissionOptions({ filePermissions: ['PURGE_HISTORY', 'HISTORY', 'LIST'], scope: null })
                .map(option => option.label)).toEqual(['List files', 'See history', 'Purge history']);
        });

        it('names a key\'s history after its access, and nothing for a key without it', () => {
            expect(accessWithHistoryOf({ filePermissions: ['LIST', 'OPEN'], scope: null })).toBe('Read only');
            expect(accessWithHistoryOf({ filePermissions: ['LIST', 'OPEN', 'HISTORY'], scope: null }))
                .toBe('Read only · History');
            expect(accessWithHistoryOf({ filePermissions: ['LIST', 'HISTORY', 'PURGE_HISTORY'], scope: null }))
                .toBe('Custom · History, delete forever');
        });

        it('needs a Full share to purge', () => {
            expect(shareLevelNeeded(['LIST', 'HISTORY'])).toBe('READ');
            expect(shareLevelNeeded(['LIST', 'HISTORY', 'PURGE_HISTORY'])).toBe('FULL');
        });
    });
});
