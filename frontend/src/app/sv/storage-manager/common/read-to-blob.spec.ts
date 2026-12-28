import { lastValueFrom } from 'rxjs';
import { readToBlob } from './read-to-blob';

function streamOf(chunks: Uint8Array[]): ReadableStream<Uint8Array> {
    let next = 0;
    return new ReadableStream<Uint8Array>({
        pull(controller) {
            if (next >= chunks.length) {
                controller.close();
                return;
            }
            controller.enqueue(chunks[next++]);
        },
    });
}

describe('readToBlob', () => {

    it('collects the chunks into one Blob, in order', async () => {
        const blob = await lastValueFrom(readToBlob(streamOf([
            new Uint8Array([1, 2]), new Uint8Array([3]), new Uint8Array([4, 5, 6]),
        ])));

        expect(blob instanceof Blob).toBe(true);
        expect([...new Uint8Array(await blob.arrayBuffer())]).toEqual([1, 2, 3, 4, 5, 6]);
    });

    it('reports the running total after every chunk', async () => {
        const totals: number[] = [];
        await lastValueFrom(readToBlob(streamOf([
            new Uint8Array([1, 2]), new Uint8Array([3]), new Uint8Array([4, 5, 6]),
        ]), read => totals.push(read)));

        expect(totals).toEqual([2, 3, 6]);
    });

    // A cancelled transfer must release the body, or it drains to EOF on its own.
    it('cancels the stream when unsubscribed mid-read', async () => {
        let cancelled = false;
        const stalled = new ReadableStream<Uint8Array>({
            pull: () => new Promise<void>(() => undefined),
            cancel: () => { cancelled = true; },
        });

        const reading = readToBlob(stalled).subscribe();
        await Promise.resolve();
        reading.unsubscribe();

        expect(cancelled).toBe(true);
    });

    // Cancelling a stream that already failed rejects a second time with its error, and a
    // handler for that would run inside the zone that tore the read down, one change
    // detection pass per failed part.
    it('reports a failed stream without cancelling it', async () => {
        const failed = new ReadableStream<Uint8Array>({
            pull: controller => controller.error(new Error('gone')),
        });
        let reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
        const getReader = failed.getReader.bind(failed);
        vi.spyOn(failed, 'getReader').mockImplementation((() => {
            reader = getReader();
            vi.spyOn(reader, 'cancel');
            return reader;
        }) as any);

        await expect(lastValueFrom(readToBlob(failed))).rejects.toThrowError('gone');

        expect(reader!.cancel).not.toHaveBeenCalled();
    });
});
