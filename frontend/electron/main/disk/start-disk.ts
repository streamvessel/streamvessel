import type { IpcRegistrar } from '../ipc/caller';
import { registerDiskHandlers } from '../ipc/disk';
import { DiskChild, DiskHost } from './disk-host';
import { locate, placesOf } from './disk-paths';
import { ReadTokens, SVFILE_SCHEME } from './read-tokens';
import { svfileResponse } from './svfile-protocol';

export interface StartDiskDeps {
    ipc: IpcRegistrar;
    protocol: { handle(scheme: string, handler: (request: Request) => Promise<Response>): void };
    fork(): DiskChild;
    getPath(name: string): string;
    platform: string;
}

/** Brings This PC up: the disk process (forked on first use), its channels and `svfile:`. Only while the switch is on. */
export function startDisk(deps: StartDiskDeps): void {
    const host = new DiskHost(deps.fork);
    const tokens = new ReadTokens();
    const places = () => placesOf(deps.getPath);
    registerDiskHandlers(deps.ipc, { host, tokens, places, platform: deps.platform });
    deps.protocol.handle(SVFILE_SCHEME, request => svfileResponse(request, {
        tokens,
        locate: file => locate(file.rootId, file.relPath, places(), deps.platform),
    }));
}
