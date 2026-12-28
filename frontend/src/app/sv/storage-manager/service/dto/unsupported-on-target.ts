/** A contract operation that this build target cannot serve. */
export class UnsupportedOnTarget extends Error {
    constructor(readonly operation: string, readonly target: 'web' | 'extension' | 'desktop') {
        super(`'${operation}' is not supported on the ${target} target`);
        this.name = 'UnsupportedOnTarget';
    }
}
