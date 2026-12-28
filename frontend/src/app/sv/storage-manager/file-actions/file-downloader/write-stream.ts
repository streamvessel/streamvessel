/**
 * Writes the whole stream into the file `open` gives. Rejects when any side fails: a write that
 * stops part-way is a download that failed. What is left of the file is the caller's to clean up.
 */
export async function writeStream(open: () => Promise<FileSystemFileHandle>, stream: ReadableStream): Promise<void> {
    try {
        await stream.pipeTo(await (await open()).createWritable());
    } catch (error) {
        // Unread, the body holds the connection open. Once piped it is locked, and this is a no-op.
        void stream.cancel().catch(() => undefined);
        throw error;
    }
}
