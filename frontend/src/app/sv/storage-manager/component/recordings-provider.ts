import { Type } from '@angular/core';
import { RecordingsConnectorId } from '../service/dto/connection';
import { RecordingFileKind, RecordingsApiService } from '../connectors/recordings/recordings-api';
import { RecordingsAuthService } from '../connectors/recordings/recordings-auth';
import { ZOOM_FILE_KINDS, ZoomApiService } from '../connectors/zoom/zoom-api.service';
import { ZoomAuthService } from '../connectors/zoom/zoom-auth.service';
import { WEBEX_FILE_KINDS, WebexApiService } from '../connectors/webex/webex-api.service';
import { WebexAuthService } from '../connectors/webex/webex-auth.service';
import { trashNameOf } from '../connectors/connection-types';

/**
 * What the connect and archive dialogs need to know of a recordings provider: its services and
 * the words it uses. The dialogs are otherwise one for Zoom and Webex.
 */
export interface RecordingsProvider {
    connector: RecordingsConnectorId;
    /** 'Zoom' */
    label: string;
    api: Type<RecordingsApiService>;
    auth: Type<RecordingsAuthService>;
    /** The kinds the archive offers, in order. */
    kinds: readonly RecordingFileKind[];
    /** Checked on a new rule. */
    defaultKinds: readonly RecordingFileKind[];
    /** 'the Zoom trash', from the connection type (`trashNameOf`). */
    trashName: string;
    /**
     * The provider moves a whole recording to its trash, never one file (Webex). Then the archive's
     * trash choice needs every kind copied, or it would bin files it never archived; the backend
     * refuses it otherwise.
     */
    trashesWholeRecordings: boolean;
    /** Under the trash choice: how long the provider keeps what is trashed. */
    trashKeeps: string;
    /** The last part of the folder hint's example path: a file name the archive writes. */
    exampleFile: string;
    /** The connect form's opening line. */
    connectBlurb: string;
    personalDetail: string;
    /** What the archive's folder field starts with. */
    defaultPrefix: string;
    /** The folder a recording lands in, as the archive's hint names it. */
    meetingSegment: string;
}

export const RECORDINGS_PROVIDERS: Record<RecordingsConnectorId, RecordingsProvider> = {
    zoom: {
        connector: 'zoom', label: 'Zoom', api: ZoomApiService, auth: ZoomAuthService,
        kinds: ZOOM_FILE_KINDS,
        // A timeline is a JSON of who spoke when, and "other" is anything new.
        defaultKinds: ['VIDEO', 'AUDIO', 'TRANSCRIPT', 'CHAT', 'CAPTIONS'],
        trashName: trashNameOf('zoom'),
        trashesWholeRecordings: false,
        trashKeeps: 'Zoom deletes it permanently 30 days later. Until then it can be restored from the Zoom trash.',
        exampleFile: 'Audio.m4a',
        connectBlurb: 'Sign in to Zoom to browse your cloud recordings here: play a video, read a transcript,'
            + ' copy a file to your own storage, move what you no longer need to the Zoom trash.',
        personalDetail: 'The recordings in your own Zoom account.',
        defaultPrefix: 'zoom/',
        meetingSegment: 'meeting',
    },
    webex: {
        connector: 'webex', label: 'Webex', api: WebexApiService, auth: WebexAuthService,
        kinds: WEBEX_FILE_KINDS,
        defaultKinds: WEBEX_FILE_KINDS,
        trashName: trashNameOf('webex'),
        trashesWholeRecordings: true,
        trashKeeps: 'Webex deletes it permanently 30 days later. Until then it can be restored from the Webex'
            + ' recycle bin.',
        exampleFile: 'Recording.mp4',
        connectBlurb: 'Sign in to Webex to browse your meeting recordings here: play a video, read a'
            + ' transcript, copy a file to your own storage, move what you no longer need to the Webex'
            + ' recycle bin.',
        personalDetail: 'The recordings you hosted in Webex.',
        defaultPrefix: 'webex/',
        meetingSegment: 'recording',
    },
};

export function recordingsProvider(connector: RecordingsConnectorId | undefined): RecordingsProvider {
    return RECORDINGS_PROVIDERS[connector ?? 'zoom'] ?? RECORDINGS_PROVIDERS.zoom;
}

