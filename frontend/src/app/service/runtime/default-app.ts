import { Observable } from 'rxjs';

/**
 * The system's own program for a file: Photos for an image, the PDF reader for a PDF. Only the
 * desktop app can start one.
 */
export abstract class DefaultApp {
    /** Whether `open` works on this target at all. */
    abstract readonly available: boolean;

    /**
     * Opens a read-only copy of what a link serves, or of a file read here, named `name`, whose
     * type must be one `defaultAppName` allows. Emits once the program was asked; fails with why
     * it was not.
     * Unsubscribing before that stops the copy. `onProgress` hears how many bytes of a link have
     * been copied, outside the zone; a Blob, already here, reports nothing.
     */
    abstract open(source: string | Blob, name: string, onProgress?: (copied: number) => void): Observable<void>;
}
