import { ConnectionActivityEntry } from '../../service/dto/connection-activity';
import { versionMoment } from '../../file-actions/version-history/version-history-model';
import {
    activityDetail, activityDetailTitle, activitySentence, actorDetail, actorLabel, channelLabel, outcomeTag,
} from './connection-activity-wording';

const WRITTEN = '2026-12-20T08:00:00Z';
/** As the history dialog names it, on this machine's clock. */
const MOMENT = versionMoment({ lastModified: WRITTEN });

const entry = (over: Partial<ConnectionActivityEntry>): ConnectionActivityEntry => ({
    id: 1, at: '2026-12-20T10:00:00Z', action: 'RESTORE', outcome: 'COMPLETED', actorKind: 'OWNER', channel: 'WEB',
    bucket: 'acme', key: 'docs/notes.txt', ...over,
});

describe('connection activity wording', () => {

    describe('what was done', () => {

        it('names the version a file was restored to by when it was written, as the history dialog does', () => {
            expect(activitySentence(entry({ versionId: '3HL4kqtJlcpXroDTDmJ.rmSpXd3dIbrHY', versionLastModified: WRITTEN })))
                .toBe(`Restored notes.txt to the ${MOMENT} version`);
        });

        it('falls back to the short id where the row kept no date', () => {
            expect(activitySentence(entry({ versionId: '3HL4kqtJlcpXroDTDmJ.rmSpXd3dIbrHY' })))
                .toBe('Restored notes.txt to version 3HL4kqtJ…');
        });

        it('says no more than is known of a restore without a version id, or to the null version', () => {
            expect(activitySentence(entry({}))).toBe('Restored notes.txt to an older version');
            expect(activitySentence(entry({ versionId: 'null' })))
                .toBe('Restored notes.txt to the version written while versioning was off');
            expect(activitySentence(entry({ versionId: 'null', versionLastModified: WRITTEN })))
                .toBe(`Restored notes.txt to the ${MOMENT} version, written while versioning was off`);
        });

        it('words a brought-back file and a version deleted for good', () => {
            expect(activitySentence(entry({ action: 'UNDELETE' }))).toBe('Brought back notes.txt');
            expect(activitySentence(entry({ action: 'PURGE', versionId: 'abcdefghijkl', versionLastModified: WRITTEN })))
                .toBe(`Deleted the ${MOMENT} version of notes.txt for good`);
            // A delete marker has no date: its id names it.
            expect(activitySentence(entry({ action: 'PURGE', versionId: 'abcdefghijkl' })))
                .toBe('Deleted version abcdefgh… of notes.txt for good');
            expect(activitySentence(entry({ action: 'PURGE' }))).toBe('Deleted a version of notes.txt for good');
        });

        it('names the bucket whose versioning changed, when it is known', () => {
            expect(activitySentence(entry({ action: 'VERSIONING_TURNED_ON', key: undefined })))
                .toBe('Turned versioning on for acme');
            expect(activitySentence(entry({ action: 'VERSIONING_SUSPENDED', key: undefined })))
                .toBe('Suspended versioning for acme');
            expect(activitySentence(entry({ action: 'VERSIONING_SUSPENDED', bucket: undefined, key: undefined })))
                .toBe('Suspended versioning');
        });

        it('says what a share was given, and where', () => {
            const share = (over: Partial<ConnectionActivityEntry>) => entry({
                action: 'SHARE_HISTORY_CHANGED', recipientEmail: 'r@x.com', key: 'team/', ...over,
            });
            expect(activitySentence(share({ history: 'SEE' })))
                .toBe('Let r@x.com see old versions in acme/team/');
            expect(activitySentence(share({ history: 'PURGE', key: undefined })))
                .toBe('Let r@x.com see old versions and delete them for good in acme');
            expect(activitySentence(share({ history: 'NONE', bucket: undefined, key: undefined })))
                .toBe('Stopped r@x.com seeing old versions on the whole connection');
        });
    });

    describe('the line under it', () => {

        it('gives the file\'s full place, and under a dated version its id, whole on hover', () => {
            expect(activityDetail(entry({ action: 'UNDELETE' }))).toBe('acme/docs/notes.txt');
            const purge = entry({ action: 'PURGE', versionId: 'abcdefghijkl', versionLastModified: WRITTEN });
            expect(activityDetail(purge)).toBe('acme/docs/notes.txt · version abcdefgh…');
            expect(activityDetailTitle(purge)).toBe('acme/docs/notes.txt · version abcdefghijkl');
            // Undated, the sentence already gives the id; the null version has none worth showing.
            expect(activityDetail(entry({ action: 'PURGE', versionId: 'abcdefghijkl' }))).toBe('acme/docs/notes.txt');
            expect(activityDetail(entry({ versionId: 'null', versionLastModified: WRITTEN }))).toBe('acme/docs/notes.txt');
        });

        it('is empty where the sentence already says it all', () => {
            expect(activityDetail(entry({ action: 'VERSIONING_TURNED_ON', key: undefined }))).toBe('');
            expect(activityDetail(entry({ action: 'SHARE_HISTORY_CHANGED', key: 'team/' }))).toBe('');
        });
    });

    describe('who', () => {

        it('is You for the owner, on the web or through an AI app\'s key', () => {
            expect(actorLabel(entry({}))).toBe('You');
            expect(channelLabel(entry({}))).toBe('');
            expect(channelLabel(entry({ channel: 'MCP', tokenName: 'Claude' }))).toBe('through Claude');
            expect(channelLabel(entry({ channel: 'MCP' }))).toBe('through an AI app');
        });

        it('is a recipient\'s name with the email beside it, else the email', () => {
            const recipient = entry({ actorKind: 'RECIPIENT', actorName: 'Rita', actorEmail: 'r@x.com' });
            expect(actorLabel(recipient)).toBe('Rita');
            expect(actorDetail(recipient)).toBe('r@x.com');
            const unnamed = entry({ actorKind: 'RECIPIENT', actorEmail: 'r@x.com' });
            expect(actorLabel(unnamed)).toBe('r@x.com');
            expect(actorDetail(unnamed)).toBe('');
        });

        it('says the account is gone when neither is left', () => {
            expect(actorLabel(entry({ actorKind: 'RECIPIENT' }))).toBe('A removed account');
        });
    });

    describe('the outcome', () => {

        it('is shown only when it is not plain success', () => {
            expect(outcomeTag(entry({}))).toBeNull();
            expect(outcomeTag(entry({ outcome: 'FAILED' }))).toEqual(expect.objectContaining({ label: 'Failed', severity: 'danger' }));
            expect(outcomeTag(entry({ outcome: 'ATTEMPTED' })))
                .toEqual(expect.objectContaining({ label: 'Outcome unknown', severity: 'warn' }));
        });

        it('says what an unknown outcome means and what the owner can check', () => {
            expect(outcomeTag(entry({ action: 'PURGE', outcome: 'ATTEMPTED' }))?.hint).toBe(
                'It was sent to the storage, but no answer came back, so the version may still be there. '
                + 'Open the file\'s version history to check.');
        });
    });
});
