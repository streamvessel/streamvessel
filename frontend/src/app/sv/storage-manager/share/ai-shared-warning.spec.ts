import { FILE_PERMISSION_PRESETS, shareLevelNeeded } from '../../common/service/mcp/mcp-file-permissions';
import { aiSharedLimit, aiSharedWarning, levelAllowed } from './ai-shared-warning';

describe('ai-shared-warning on a folder shared as Upload only', () => {
    const floor = { level: 'WRITE_ONLY' as const, partial: false };
    const place = { connectionId: 'c1', bucket: 'b', keyPrefix: 'drop/', name: 'drop' };
    const allowed = (id: string) => levelAllowed(floor, shareLevelNeeded(FILE_PERMISSION_PRESETS.find(p => p.id === id)!.permissions));

    it('allows only the Upload only preset', () => {
        expect(['write-only', 'read-only', 'read-and-write', 'full'].map(allowed)).toEqual([true, false, false, false]);
    });

    it('says what an app can do there', () => {
        expect(aiSharedLimit(floor, 'ann@example.com'))
            .toBe('ann@example.com shared this with you as Upload only, so an app can only add new files here.');
        expect(aiSharedWarning(floor, [], place, 'READ', 'ann@example.com'))
            .toBe('ann@example.com shared this with you as Upload only. Here the app can only add new files.');
        expect(aiSharedWarning(floor, [], place, 'WRITE_ONLY')).toBeNull();
    });

    it('keeps Read only from the Upload only preset', () => {
        expect(levelAllowed({ level: 'READ', partial: false }, shareLevelNeeded(['WRITE']))).toBe(false);
    });
});
