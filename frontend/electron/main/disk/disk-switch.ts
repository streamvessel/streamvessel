/**
 * The main-process switch for This PC. It decides whether the `disk:*` handlers
 * and the `svfile:` scheme exist at all, which is why it is not the `LOCAL_DISK` flag: the page can
 * override that one (`?features=`), and nothing the page can touch reaches this. On, for Windows
 * only: what the disk does is written for NTFS and the Recycle Bin (spec § 9).
 */
export const DISK_SWITCH = true;

export interface SwitchFacts {
    platform: string;
    isPackaged: boolean;
    env: Readonly<Record<string, string | undefined>>;
}

/**
 * Whether this run serves the disk. An unpackaged app (`electron .`, which is what the e2e suite
 * launches) also serves it for `SV_DISK_FOR_TESTS=1` in its environment, on any platform, so the
 * Linux e2e job can browse a temporary home. A packaged app never reads that variable.
 */
export function diskSwitchOn({ platform, isPackaged, env }: SwitchFacts): boolean {
    if (DISK_SWITCH && platform === 'win32') return true;
    return !isPackaged && env.SV_DISK_FOR_TESTS === '1';
}
