import { Injectable } from '@angular/core';
import { RecordingFileKind, RecordingsApiService } from '../recordings/recordings-api';

/** What Webex records beside the video; there is no chat, caption or timeline file. */
export const WEBEX_FILE_KINDS: readonly RecordingFileKind[] = ['VIDEO', 'AUDIO', 'TRANSCRIPT'];

/** The backend's `/api/webex` routes. The Webex tokens never reach this side. */
@Injectable({ providedIn: 'root' })
export class WebexApiService extends RecordingsApiService {

    API_ROUTE = '/webex';

    protected readonly reauthorizeCode = 'WebexReauthorize';
    protected readonly provider = 'Webex';
}
