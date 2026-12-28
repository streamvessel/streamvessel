/**
 * The user's own download folder, written to by path with no folder picker: `photos/2024/b.jpg`
 * lands in `Downloads/photos/2024/b.jpg`, its folders made on the way. Only the extension can
 * (`chrome.downloads`). The web has no such API, and Chrome's folder picker refuses the Downloads
 * folder itself, so there the user picks a folder inside it instead.
 */
export abstract class DownloadsFolder {
    /** Whether `save` works on this target at all. */
    abstract readonly available: boolean;

    /** Asks for what `save` needs. Resolves false if refused. MUST be called from a user gesture. */
    abstract prepare(): Promise<boolean>;

    /**
     * Saves what `url` serves at `path`: relative, '/'-separated, every segment already a name
     * the system accepts. A file already there is kept and the new one numbered beside it. Resolves
     * once the file is on disk; rejects with the browser's reason when the download is interrupted.
     */
    abstract save(url: string, path: string): Promise<void>;
}
