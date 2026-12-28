/**
 * Ids of a recordings connection (Zoom, Webex), relative to the root, which is the user (`me` on a personal
 * connection, a user id or email on a company one):
 *
 *   recordings/                          the Recordings folder (`trash/` the same, for the trash)
 *   recordings/2026/                     a year
 *   recordings/2026/10/                  a month, always two digits
 *   recordings/2026/10/<enc uuid>/       a meeting: encodeURIComponent(meeting uuid)
 *   recordings/2026/10/<enc uuid>/<name> one recording file, by the name the backend gave it
 *
 * The file is named by its name, not its Zoom file id, because a folder copy names what it writes
 * from the part of each key below the folder (`folderObjectDestination`): a file id there would
 * land as `4f1c…` with no extension. Names are unique within a meeting and hold no '/' (the
 * backend names them, D9), so the connector looks the id up from the meeting.
 */
export type RecordingArea = 'recordings' | 'trash';

export const RECORDING_AREAS: readonly RecordingArea[] = ['recordings', 'trash'];

export interface RecordingId {
    area: RecordingArea;
    year?: number;
    month?: number;
    /** The meeting uuid, decoded. */
    meeting?: string;
    /** The file's name within the meeting. */
    file?: string;
}

export function areaFolderId(area: RecordingArea): string {
    return `${area}/`;
}

export function yearFolderId(area: RecordingArea, year: number): string {
    return `${area}/${year}/`;
}

export function monthFolderId(area: RecordingArea, year: number, month: number): string {
    return `${area}/${year}/${twoDigits(month)}/`;
}

/** UUIDs hold '/', '+' and '=', so only this segment is encoded. */
export function meetingFolderId(area: RecordingArea, year: number, month: number, uuid: string): string {
    return `${monthFolderId(area, year, month)}${encodeURIComponent(uuid)}/`;
}

export function recordingFileId(meetingId: string, name: string): string {
    return meetingId + fileSegment(name);
}

/** What a file's name becomes in its id. The backend never sends a '/', but a name that held one
 *  would otherwise read back as a deeper path. */
export function fileSegment(name: string): string {
    return name.replace(/\//g, '_');
}

export function twoDigits(month: number): string {
    return String(month).padStart(2, '0');
}

export function parseRecordingId(id: string): RecordingId | null {
    const segments = (id ?? '').split('/');
    const area = RECORDING_AREAS.find(a => a === segments[0]);
    if (!area) {
        return null;
    }
    if (!segments[1]) {
        return { area };
    }
    const year = whole(segments[1]);
    if (year === null) {
        return null;
    }
    if (!segments[2]) {
        return { area, year };
    }
    const month = whole(segments[2]);
    if (month === null || month < 1 || month > 12) {
        return null;
    }
    if (!segments[3]) {
        return { area, year, month };
    }
    let meeting: string;
    try {
        meeting = decodeURIComponent(segments[3]);
    } catch {
        return null;
    }
    const file = segments.slice(4).join('/');
    return file ? { area, year, month, meeting, file } : { area, year, month, meeting };
}

/** The meeting folder a meeting or file id sits in, or null above a meeting. */
export function meetingIdOf(id: RecordingId): string | null {
    return id.year !== undefined && id.month !== undefined && id.meeting !== undefined
        ? meetingFolderId(id.area, id.year, id.month, id.meeting)
        : null;
}

function whole(segment: string): number | null {
    return /^\d+$/.test(segment) ? Number(segment) : null;
}
