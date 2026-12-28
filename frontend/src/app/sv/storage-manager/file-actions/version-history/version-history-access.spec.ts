import { BucketVersioningFacts } from '../../service/dto/object-version';
import { deleteVersionOffered, restorableNote, showDeletedOffered, undeleteOffered } from './version-history-access';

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
});
