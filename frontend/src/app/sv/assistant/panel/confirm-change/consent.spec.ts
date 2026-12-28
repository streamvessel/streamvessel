import { changeTitle, ConfirmChangeArgs } from './confirm-change';
import { consentLabel, consentPath, consentPlaces, consentWarning, oldVersionsNote } from './consent';

const MAIN = { connectionId: 'c-1', connectionName: 'Main', bucket: 'photos' };
const ARCHIVE = { connectionId: 'c-2', connectionName: 'Archive', bucket: 'old' };

function args(overrides: Partial<ConfirmChangeArgs> = {}): ConfirmChangeArgs {
    return {
        confirmationId: 'conf-1', action: 'DELETE', connection: MAIN, keys: ['a.jpg'], objects: 5, bytes: 2048,
        versioning: 'NEVER_ON', overwrites: false, canStoreConsent: true, canTurnOnVersioning: false, canAskOwner: false, ...overrides,
    };
}

describe('consent', () => {
    it('names the owner of a shared bucket in the warning, whatever the path', () => {
        const shared = args({ versioning: 'NOT_SUPPORTED', owner: 'Dana' });
        expect(consentWarning(shared, 'unsupported', true)).toBe('Deleted or replaced files are gone for Dana and everyone using photos.');
        expect(consentWarning(shared, 'shared', true)).toBe('Deleted or replaced files are gone for Dana and everyone using photos.');
        expect(consentWarning(args({ versioning: 'NOT_SUPPORTED' }), 'unsupported', false)).toBe('Changes in photos cannot be undone.');
        expect(consentWarning(args({ action: 'MOVE', destination: ARCHIVE, owner: 'Dana' }), 'two-buckets', true))
            .toBe('Changes in photos and old cannot be undone.');
        expect(consentWarning(args({ versioning: 'UNKNOWN', owner: 'Dana' }), 'unknown', true))
            .toBe('Versioning in photos could not be checked: treat changes there as permanent.');
    });

    // Which "Don't ask again" path a card offers, from what the server says and whether the user owns the connection.
    it.each<[string, Partial<ConfirmChangeArgs>, boolean | null, string]>([
        ['versioning on', { versioning: 'ON' }, null, 'stored'],
        ['a move between buckets', { action: 'MOVE', destination: ARCHIVE }, null, 'two-buckets'],
        ['no versioning in the storage', { versioning: 'NOT_SUPPORTED' }, null, 'unsupported'],
        ['the user can turn it on', { canTurnOnVersioning: true }, null, 'turn-on'],
        ['an owner named', { owner: 'Dana' }, null, 'shared'],
        ['an owner to ask', { canAskOwner: true }, null, 'shared'],
        ['a connection not owned', {}, false, 'shared'],
        ['an owned connection over a prefix', { owner: 'Dana' }, true, 'scoped'],
        ['versioning unread on an owned connection', { versioning: 'UNKNOWN' }, true, 'unknown'],
        ['versioning unread on a share', { versioning: 'UNKNOWN', owner: 'Dana' }, false, 'unknown'],
    ])('%s: %s', (_name, overrides, owned, path) => {
        expect(consentPath(args(overrides), owned)).toBe(path);
    });

    it('covers both buckets of a move, and only the destination of a copy', () => {
        expect(consentPlaces(args({ action: 'MOVE', destination: ARCHIVE }))).toEqual([MAIN, ARCHIVE]);
        expect(consentPlaces(args({ action: 'CREATE', destination: ARCHIVE }))).toEqual([ARCHIVE]);
        expect(consentPlaces(args({ action: 'MOVE', destination: MAIN }))).toEqual([MAIN]);
    });

    it('says what the consent button does as well as storing the consent', () => {
        expect(consentLabel(args())).toBe('Delete these 5 files, and don\'t ask again in photos');
        expect(consentLabel(args({ objects: 1 }))).toBe('Delete this file, and don\'t ask again in photos');
        expect(consentLabel(args({ action: 'MOVE', destination: ARCHIVE }))).toBe('Move these 5 files, and don\'t ask again in photos and old');
    });

    it('names the storage class a change asks for', () => {
        const change = args({ action: 'SET_STORAGE_CLASS', objects: 1, storageClass: 'STANDARD_IA' });
        expect(changeTitle(change)).toBe('Change the storage class of 1 file to STANDARD_IA?');
        expect(changeTitle({ ...change, storageClass: null })).toBe('Change the storage class of 1 file?');
        expect(consentLabel(change)).toBe('Change this file, and don\'t ask again in photos');
    });

    it('words the storage\'s limits as the storage\'s', () => {
        expect(oldVersionsNote('EXPIRES')).toBeNull();
        expect(oldVersionsNote('KEPT_UNTIL_DELETED')).toContain('This storage cannot remove old versions');
        expect(oldVersionsNote('FAILED')).toContain('could not be added');
    });
});
