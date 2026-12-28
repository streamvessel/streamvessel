import { Injectable } from '@angular/core';
import { Observable } from 'rxjs';
import { LogAgent } from '../dto/LogAgent';
import { agentFolder } from './log-agent-setup';
import { FolderOpener, OpenFolderResult } from '../../../storage-manager/service/folder-opener.service';

export type OpenLogsResult = OpenFolderResult;

/** Opens a log agent's folder in the explorer. Provided by the component that uses it, with FolderOpener. */
@Injectable()
export class LogAgentOpener {

    constructor(private folders: FolderOpener) {
    }

    open(agent: LogAgent): Observable<OpenLogsResult> {
        // Owned only, as the agent is: one shared with the user cannot hold an agent.
        return this.folders.open(agent.connectionId, agent.bucket, agentFolder(agent));
    }
}
