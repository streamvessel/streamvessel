import type { IpcRegistrar } from '../ipc/caller';
import { DiskDeps, registerDiskHandlers } from '../ipc/disk';
import { DiskChild, DiskHost } from './disk-host';
import { locate, placesOf } from './disk-paths';
import { ReadTokens, SVFILE_SCHEME } from './read-tokens';
import { DiskPins } from './disk-pins';
import { FolderWatches, realWatchDeps } from './disk-watch';
import { readerOver, svfileResponse } from './svfile-protocol';
import { chunkPortOf, MainPortLike } from './read-stream';

export interface StartDiskDeps {
    ipc: IpcRegistrar;
    protocol: { handle(scheme: string, handler: (request: Request) => Promise<Response>): void };
    fork(): DiskChild;
    /** A new `MessageChannelMain`: one per `svfile:` response's body. */
    channel(): { port1: MainPortLike; port2: MainPortLike };
    getPath(name: string): string;
    platform: string;
    shell: DiskDeps['shell'];
    ask: DiskDeps['ask'];
    /** Where the pinned folders are kept, under `userData`: never in the page's own store. */
    pinsFile: string;
    pickFolder: DiskDeps['pickFolder'];
    dragOut: DiskDeps['dragOut'];
}

/** Brings This PC up: the disk process (forked on first use), its channels and `svfile:`. Only while the switch is on. */
export function startDisk(deps: StartDiskDeps): void {
    const host = new DiskHost(deps.fork);
    const tokens = new ReadTokens();
    const places = () => placesOf(deps.getPath);
    const pins = new DiskPins(deps.pinsFile, deps.platform);
    const watches = new FolderWatches(realWatchDeps(deps.platform));
    registerDiskHandlers(deps.ipc, {
        host, tokens, places, pins, watches, pickFolder: deps.pickFolder, dragOut: deps.dragOut,
        platform: deps.platform, shell: deps.shell, ask: deps.ask,
    });
    deps.protocol.handle(SVFILE_SCHEME, request => svfileResponse(request, {
        tokens,
        locate: file => locate(file.rootId, file.relPath, [...places(), ...pins.places()], deps.platform),
        read: readerOver(
            () => {
                const { port1, port2 } = deps.channel();
                return { mine: chunkPortOf(port1), theirs: port2 };
            },
            (request, port) => host.start('read.open', request, port ? [port] : undefined).result),
    }));
}
