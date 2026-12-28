import { compactBytes } from './format-bytes';

/** Null where there is nothing to say: no transfer running, no reading yet, a total still unknown. */
export interface TransferSpeed {
    bytesPerSecond: number | null;
    /** Only where nothing has reported bytes: a copy the storage makes itself, or a relay. */
    objectsPerSecond: number | null;
    secondsLeft: number | null;
}

/** "18.2 MB/s · about 2 min left", or null with no rate. */
export function transferSpeedLabel(speed: TransferSpeed): string | null {
    const rate = speed.bytesPerSecond ? `${compactBytes(speed.bytesPerSecond)}/s`
        : speed.objectsPerSecond ? objectRate(speed.objectsPerSecond) : null;
    if (!rate) {
        return null;
    }
    return speed.secondsLeft === null ? rate : `${rate} · ${timeLeft(speed.secondsLeft)}`;
}

/** Per minute below one a second, where "0.1 objects/s" reads as stuck. */
export function objectRate(perSecond: number): string {
    if (perSecond < 1) {
        return `${Math.max(1, Math.round(perSecond * 60))} objects/min`;
    }
    const tenths = Math.round(perSecond * 10) / 10;
    return `${tenths < 10 ? tenths.toFixed(1) : Math.round(perSecond)} objects/s`;
}

/** Rounded up, and no finer than an estimate can claim. */
export function timeLeft(seconds: number): string {
    const fives = Math.max(5, Math.ceil(seconds / 5) * 5);
    if (fives < 60) {
        return `about ${fives} s left`;
    }
    const minutes = Math.ceil(seconds / 60);
    if (minutes < 60) {
        return `about ${minutes} min left`;
    }
    const hours = Math.floor(minutes / 60);
    return minutes % 60 ? `about ${hours} h ${minutes % 60} min left` : `about ${hours} h left`;
}
