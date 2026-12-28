import { WalkTooLarge } from '../../common/walk-resume-points';

export class WebDavWalkTooLarge extends WalkTooLarge {
    constructor(limit: number) {
        super(limit, `Stopped after ${limit} folders. This server may have a folder that links `
            + 'back into itself, or more folders than can be scanned at once.');
        this.name = 'WebDavWalkTooLarge';
    }
}
