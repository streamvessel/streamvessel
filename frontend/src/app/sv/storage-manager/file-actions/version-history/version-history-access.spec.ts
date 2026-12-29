import { BucketVersioningFacts } from '../../service/dto/object-version';
import {
    deleteVersionOffered, historyAt, historyOffered, historyRefusal, purgeRefusal, restorableNote, restoreRefusal,
    showDeletedOffered, undeleteOffered,
} from './version-history-access';

describe('version history access', () => {
    const owner = { connectionId: 'c1', rootId: 'b', ownsConnection: true };
    const recipient = { connectionId: 'c1', rootId: 'b', ownsConnection: false };
    const on: BucketVersioningFacts = { status: 'ON', canChange: true, deletedFiles: true };

    it('offers Show deleted to the owner of a bucket that keeps or kept versions, on a backend that lists them', () => {
        expect(showDeletedOffered(owner, on)).toBe(true);
        expect(showDeletedOffered(owner, { ...on, status: 'SUSPENDED' })).toBe(true);
        expect(showDeletedOffered(owner, { ...on, status: 'NEVER_ON' })).toBe(false);
        expect(showDeletedOffered(recipient, on)).toBe(false);
        // An older backend: its versioning answer has no canChange, so nothing new is offered.
        expect(showDeletedOffered(owner, { ...on, deletedFiles: false })).toBe(false);
        expect(showDeletedOffered(owner, null)).toBe(false);
    });

    it('withholds Delete version where MFA delete is on, or the backend cannot', () => {
        expect(deleteVersionOffered(on)).toBe(true);
        expect(deleteVersionOffered({ ...on, mfaDelete: true })).toBe(false);
        expect(deleteVersionOffered({ ...on, deletedFiles: false })).toBe(false);
        expect(deleteVersionOffered(null)).toBe(false);
    });

    it('offers no undelete, Show deleted or restore wording where MFA delete is on', () => {
        // Removing a delete marker is a versioned delete, which then needs a code the app cannot send.
        const mfa = { ...on, mfaDelete: true };
        expect(undeleteOffered(on)).toBe(true);
        expect(undeleteOffered(mfa)).toBe(false);
        expect(showDeletedOffered(owner, mfa)).toBe(false);
        expect(restorableNote(owner, mfa)).toBeNull();
    });

    it('says a delete can be restored from Show deleted only while versioning is on', () => {
        expect(restorableNote(owner, on)).toBe('Deleted files can be restored from Show deleted.');
        expect(restorableNote(owner, { ...on, oldVersionExpiry: 'EXPIRES' }))
            .toBe('Deleted files can be restored from Show deleted until the bucket\'s rule removes them.');
        expect(restorableNote(owner, { ...on, status: 'SUSPENDED' })).toBeNull();
        expect(restorableNote(owner, { ...on, status: 'NEVER_ON' })).toBeNull();
        expect(restorableNote(recipient, on)).toBeNull();
        expect(restorableNote(owner, undefined)).toBeNull();
    });

    it('is offered on Azure too, where a delete can come back only if the account keeps versions', () => {
        const azure = { ...owner, connector: 'azure' as const };
        const facts: BucketVersioningFacts = { status: 'NOT_REPORTED', canChange: false, deletedFiles: true };

        expect(showDeletedOffered(azure, facts)).toBe(true);
        expect(deleteVersionOffered(facts)).toBe(true);
        expect(restorableNote(azure, facts)).toBe('If this storage account keeps versions, deleted files can be restored from Show deleted.');
        expect(showDeletedOffered(azure, { status: 'NOT_SUPPORTED', canChange: false, deletedFiles: false })).toBe(false);
        expect(historyOffered({ ...owner, connector: 'webdav' })).toBe(false);
    });

    describe('a share\'s History', () => {
        const shared = { connectionId: 'c1', rootId: 'b', accountConnection: true, ownsConnection: false };
        const file = { history: undefined, permission: undefined };

        it('is what the share holds, the file\'s own answer first; the owner holds everything', () => {
            expect(historyAt(owner)).toBe('PURGE');
            expect(historyAt(shared)).toBe('NONE');
            expect(historyAt({ ...shared, history: 'SEE' })).toBe('SEE');
            expect(historyAt({ ...shared, history: 'SEE' }, { history: 'NONE' })).toBe('NONE');
            expect(historyAt({ ...shared, history: 'NONE' }, { history: 'PURGE' })).toBe('PURGE');
        });

        it('offers history and Show deleted to a recipient whose share holds it', () => {
            expect(historyOffered({ ...shared, history: 'SEE' })).toBe(true);
            expect(historyOffered(shared)).toBe(false);
            expect(showDeletedOffered({ ...shared, history: 'SEE' }, on)).toBe(true);
            expect(restorableNote({ ...shared, history: 'SEE' }, on)).toBe('Deleted files can be restored from Show deleted.');
            // Never inside a version's own view, nor on another connector.
            expect(historyOffered({ ...owner, version: { key: 'a', versionId: 'v', label: 'x' } })).toBe(false);
            expect(historyOffered({ ...owner, connector: 'drive' })).toBe(false);
        });

        it('greys the entry with a reason only where a share could give history', () => {
            expect(historyRefusal(shared)).toBe('The owner has not shared this file\'s history with you');
            expect(historyRefusal({ ...shared, history: 'SEE' })).toBe('');
            expect(historyRefusal(owner)).toBe('');
            // A device record is the user's own or nobody's to grant.
            expect(historyRefusal(recipient)).toBe('');
        });

        it('restores only with history and Read and write there', () => {
            const seen = { ...shared, history: 'SEE' as const };
            expect(restoreRefusal(seen, { ...file, permission: 'WRITE' })).toBe('');
            expect(restoreRefusal(seen, { ...file, permission: 'FULL' })).toBe('');
            expect(restoreRefusal(seen, { ...file, permission: 'READ' })).toBe('Restoring needs read and write access');
            expect(restoreRefusal({ ...shared, permission: 'READ', history: 'SEE' }, file)).toBe('Restoring needs read and write access');
            expect(restoreRefusal(shared, { ...file, permission: 'FULL' })).toBe('The owner has not shared this file\'s history with you');
            expect(restoreRefusal(owner, file)).toBe('');
        });

        it('deletes a version for good only with the purge choice', () => {
            expect(purgeRefusal({ ...shared, history: 'SEE' }, file)).not.toBe('');
            expect(purgeRefusal({ ...shared, history: 'PURGE' }, file)).toBe('');
            expect(purgeRefusal(owner, file)).toBe('');
        });
    });
});
