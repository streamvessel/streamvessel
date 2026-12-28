import { Injectable } from '@angular/core';
import { RecordingFileKind, RecordingsApiService } from '../recordings/recordings-api';

export const ZOOM_FILE_KINDS: readonly RecordingFileKind[] =
    ['VIDEO', 'AUDIO', 'TRANSCRIPT', 'CHAT', 'CAPTIONS', 'TIMELINE', 'OTHER'];

/** The backend's `/api/zoom` routes. The Zoom tokens never reach this side. */
@Injectable({ providedIn: 'root' })
export class ZoomApiService extends RecordingsApiService {

    API_ROUTE = '/zoom';

    protected readonly reauthorizeCode = 'ZoomReauthorize';
    protected readonly provider = 'Zoom';
}
