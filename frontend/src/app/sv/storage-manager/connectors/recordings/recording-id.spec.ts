import { areaFolderId, meetingFolderId, meetingIdOf, monthFolderId, parseRecordingId, recordingFileId, yearFolderId, } from './recording-id';

describe('recording-id', () => {

    const UUID = '/ajXp112QmuoKj4854875==';

    it('builds each level from the one above', () => {
        expect(areaFolderId('recordings')).toBe('recordings/');
        expect(yearFolderId('trash', 2026)).toBe('trash/2026/');
        expect(monthFolderId('recordings', 2026, 3)).toBe('recordings/2026/03/');
        expect(meetingFolderId('recordings', 2026, 10, UUID))
            .toBe('recordings/2026/10/%2FajXp112QmuoKj4854875%3D%3D/');
    });

    // A uuid holds '/', '+' and '=': unencoded, its '/' would read as a deeper folder.
    it('reads a meeting back with its uuid intact', () => {
        const meeting = meetingFolderId('trash', 2026, 10, UUID);

        expect(parseRecordingId(meeting)).toEqual({ area: 'trash', year: 2026, month: 10, meeting: UUID });
        expect(parseRecordingId(recordingFileId(meeting, 'Speaker view.mp4')))
            .toEqual({ area: 'trash', year: 2026, month: 10, meeting: UUID, file: 'Speaker view.mp4' });
    });

    it('reads every level above a meeting', () => {
        expect(parseRecordingId('recordings/')).toEqual({ area: 'recordings' });
        expect(parseRecordingId('recordings/2026/')).toEqual({ area: 'recordings', year: 2026 });
        expect(parseRecordingId('recordings/2026/03/')).toEqual({ area: 'recordings', year: 2026, month: 3 });
    });

    it('names nothing for an id this scheme did not make', () => {
        expect(parseRecordingId('')).toBeNull();
        expect(parseRecordingId('code/main/')).toBeNull();
        expect(parseRecordingId('recordings/twenty/')).toBeNull();
        expect(parseRecordingId('recordings/2026/13/')).toBeNull();
        expect(parseRecordingId('recordings/2026/10/%E0%A4%A/')).toBeNull();
    });

    it('keeps a name that held a slash in one segment', () => {
        const meeting = meetingFolderId('recordings', 2026, 10, 'u');

        expect(recordingFileId(meeting, 'a/b.txt')).toBe(`${meeting}a_b.txt`);
    });

    it('finds the meeting folder a file sits in', () => {
        const meeting = meetingFolderId('recordings', 2026, 10, UUID);

        expect(meetingIdOf(parseRecordingId(recordingFileId(meeting, 'Chat.txt')))).toBe(meeting);
        expect(meetingIdOf(parseRecordingId('recordings/2026/'))).toBeNull();
    });
});
