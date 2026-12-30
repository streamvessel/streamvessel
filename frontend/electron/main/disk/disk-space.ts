import { promises as fs } from 'fs';
import type { DiskSpace } from '../../shared/disk';

/** How long one drive's answer is waited for before the rest are left unread. */
export const SPACE_TIMEOUT_MS = 2_000;

/** Reads one volume's size and free bytes: Node's `statfs`, which reads no folder. */
export type ReadVolume = (path: string) => Promise<DiskSpace>;

const statfsVolume: ReadVolume = async path => {
    const stats = await fs.statfs(path);
    return { free: stats.bavail * stats.bsize, total: stats.blocks * stats.bsize };
};

const TIMED_OUT = Symbol('timed out');

/**
 * The free space of This PC's drives, for its starting view. A dead network drive can hold a
 * libuv thread for seconds, and the disk process has four, so the drives are read one at a time:
 * the first that does not answer within `timeoutMs` ends the call, and the rest come back unknown.
 * A drive still being read from an earlier call is not asked again until it answers, so a view
 * opened over and over never holds more than one thread per dead drive.
 */
export class DriveSpace {

    private readonly pending = new Set<string>();

    constructor(private readonly read: ReadVolume = statfsVolume,
                private readonly timeoutMs = SPACE_TIMEOUT_MS) {
    }

    /** One answer per path, in order; null where it could not be read. */
    async of(paths: readonly string[]): Promise<(DiskSpace | null)[]> {
        const out: (DiskSpace | null)[] = paths.map((): DiskSpace | null => null);
        for (let i = 0; i < paths.length; i++) {
            const at = paths[i];
            if (this.pending.has(at)) break;
            this.pending.add(at);
            const read = this.read(at).then(
                (space): DiskSpace | null => valid(space) ? space : null,
                (): DiskSpace | null => null,
            ).finally(() => this.pending.delete(at));
            let timer: ReturnType<typeof setTimeout> | undefined;
            const late = new Promise<typeof TIMED_OUT>(resolve => timer = setTimeout(() => resolve(TIMED_OUT), this.timeoutMs));
            const settled = await Promise.race([read, late]);
            clearTimeout(timer);
            if (settled === TIMED_OUT) break;
            out[i] = settled;
        }
        return out;
    }
}

function valid(space: DiskSpace): boolean {
    return Number.isFinite(space.free) && Number.isFinite(space.total) && space.total > 0
        && space.free >= 0 && space.free <= space.total;
}
