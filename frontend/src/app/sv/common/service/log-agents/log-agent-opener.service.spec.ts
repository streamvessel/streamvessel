import type { MockedObject } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { firstValueFrom, of } from 'rxjs';
import { LogAgentOpener } from './log-agent-opener.service';
import { FolderOpener } from '../../../storage-manager/service/folder-opener.service';
import { LogAgent } from '../dto/LogAgent';
import { S3BackendConnectionService } from '../../../storage-manager/connectors/s3/backend/s3-backend-connection.service';
import { ExplorerPanesService } from '../../../storage-manager/service/explorer-panes.service';
import { S3StateService } from '../../../storage-manager/service/s3-state.service';
import { S3Connection } from '../../../storage-manager/service/dto/S3Connection';
import { spyObj } from '../../../../../testing/spy-obj';

describe('LogAgentOpener', () => {

    const agent = { id: 'ag1', connectionId: 'c1', bucket: 'logs', prefix: 'team/agents/' } as LogAgent;

    let opener: LogAgentOpener;
    let connections: MockedObject<S3BackendConnectionService>;
    let panes: MockedObject<ExplorerPanesService>;
    let state: MockedObject<S3StateService>;
    let router: MockedObject<Router>;

    function connection(bucketPath?: string): S3Connection {
        return { connectionId: 'c1', connectionName: 'Prod', owned: true, bucketPath } as S3Connection;
    }

    beforeEach(() => {
        connections = spyObj<S3BackendConnectionService>('S3BackendConnectionService', ['getConnections']);
        panes = spyObj<ExplorerPanesService>('ExplorerPanesService', ['openAt']);
        state = spyObj<S3StateService>('S3StateService', ['whenReady', 'saveActiveView']);
        state.whenReady.mockResolvedValue();
        router = spyObj<Router>('Router', ['navigate']);
        router.navigate.mockResolvedValue(true);

        TestBed.configureTestingModule({
            providers: [
                LogAgentOpener,
                FolderOpener,
                { provide: S3BackendConnectionService, useValue: connections },
                { provide: ExplorerPanesService, useValue: panes },
                { provide: S3StateService, useValue: state },
                { provide: Router, useValue: router }
            ]
        });
        opener = TestBed.inject(LogAgentOpener);
    });

    async function open(): Promise<string> {
        const result = await firstValueFrom(opener.open(agent));
        await vi.mocked(state.whenReady).mock.results.at(-1)!.value;
        return result;
    }

    it('opens the agent folder in one pane, in the Explorer view', async () => {
        connections.getConnections.mockReturnValue(of([connection()]));

        expect(await open()).toBe('opened');

        expect(panes.openAt).toHaveBeenCalledTimes(1);

        expect(panes.openAt).toHaveBeenCalledWith({ connectionId: 'c1', rootId: 'logs', accountConnection: true }, 'team/agents/ag1/');
        expect(state.saveActiveView).toHaveBeenCalledWith('explorer');
    });

    // The URL is mail, not state: no ?path=, no ?open=, nothing a reload would apply again.
    it('navigates to the explorer with no query at all', async () => {
        connections.getConnections.mockReturnValue(of([connection()]));
        await open();
        expect(router.navigate).toHaveBeenCalledTimes(1);
        expect(router.navigate).toHaveBeenCalledWith(['s3-explorer'], { replaceUrl: false });
    });

    // `/open` must not be reached again by Back: the explorer takes its history entry.
    it('puts the explorer in place of the asking page when told to', async () => {
        connections.getConnections.mockReturnValue(of([connection()]));

        await firstValueFrom(TestBed.inject(FolderOpener).open('c1', 'logs', 'a/', { replaceUrl: true }));
        await vi.mocked(state.whenReady).mock.results.at(-1)!.value;

        expect(router.navigate).toHaveBeenCalledExactlyOnceWith(['s3-explorer'], { replaceUrl: true });
    });

    // The bucket selector emits a scoped connection's own root; a pane naming another is
    // a different storage to it, and its folder would be dropped.
    it('carries a scoped connection root, so the pane keeps its folder', async () => {
        connections.getConnections.mockReturnValue(of([connection('logs/team/')]));
        await open();
        expect(panes.openAt).toHaveBeenCalledTimes(1);
        expect(panes.openAt).toHaveBeenCalledWith({ connectionId: 'c1', rootId: 'logs', accountConnection: true, rootPrefix: 'team/' }, 'team/agents/ag1/');
    });

    it('opens nothing when the connection is gone', async () => {
        connections.getConnections.mockReturnValue(of([]));
        expect(await firstValueFrom(opener.open(agent))).toBe('connectionGone');
        expect(panes.openAt).not.toHaveBeenCalled();
        expect(router.navigate).not.toHaveBeenCalled();
    });
});
