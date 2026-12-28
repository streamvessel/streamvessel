import type { MockedObject } from 'vitest';
import { NgZone } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { lastValueFrom, of, toArray } from 'rxjs';
import { Connector } from '../../connectors/connector';
import { fakeConnector } from '../../connectors/testing/fake-connector';
import { ObjectViewEvent } from './ObjectViewEvent';
import { mediaLoad } from './media-load';

describe('mediaLoad', () => {
    let connector: MockedObject<Connector>;
    let zone: NgZone;

    const makeEvent = (extension: string): ObjectViewEvent => ({ extension, key: 'file.' + extension, storageDescriptor: { connectionId: 'c-1' } } as any);

    beforeEach(() => {
        connector = fakeConnector();
        zone = TestBed.inject(NgZone);
    });

    it('reads nothing until it is subscribed', () => {
        mediaLoad(connector, makeEvent('mp4'), zone);

        expect(connector.streamingUrl).not.toHaveBeenCalled();
        expect(connector.downloadStream).not.toHaveBeenCalled();
    });

    it('hands over the link the connector streams from', async () => {
        connector.streamingUrl.mockReturnValue(of('https://bucket.example/file.mp4?X-Amz-Signature=abc'));

        const loads = await lastValueFrom(mediaLoad(connector, makeEvent('mp4'), zone).pipe(toArray()));

        expect(loads).toEqual([expect.objectContaining({ url: 'https://bucket.example/file.mp4?X-Amz-Signature=abc' })]);
        expect(connector.downloadStream).not.toHaveBeenCalled();
        expect(connector.mediaUrl).not.toHaveBeenCalled();
    });

    // The link expires; the player asks for another when it does.
    it('renews the link through the connector', async () => {
        connector.streamingUrl.mockReturnValueOnce(of('https://bucket.example/first')).mockReturnValueOnce(of('https://bucket.example/second'));
        const [load] = await lastValueFrom(mediaLoad(connector, makeEvent('mp4'), zone).pipe(toArray())) as {
            renew: () => any;
        }[];

        expect(await lastValueFrom(load.renew())).toBe('https://bucket.example/second');
        expect(connector.streamingUrl).toHaveBeenCalledTimes(2);
    });

    it('fails a renewal that brings no link, rather than hand the player undefined', async () => {
        connector.streamingUrl.mockReturnValueOnce(of('https://bucket.example/first')).mockReturnValueOnce(of(undefined));
        const [load] = await lastValueFrom(mediaLoad(connector, makeEvent('mp4'), zone).pipe(toArray())) as {
            renew: () => any;
        }[];

        await expect(lastValueFrom(load.renew())).rejects.toThrow();
    });

    describe('without a streaming link', () => {
        const bodyOf = (...chunks: string[]) => {
            const queue = chunks.map(chunk => new TextEncoder().encode(chunk));
            return new ReadableStream<Uint8Array>({
                pull: controller => queue.length ? controller.enqueue(queue.shift()!) : controller.close(),
            });
        };

        it('buffers the download stream, typed by the file name, when the connector has no link', async () => {
            connector.streamingUrl = undefined;
            connector.downloadStream.mockReturnValue(of(bodyOf('ab', 'cd')));

            const loads = await lastValueFrom(mediaLoad(connector, { ...makeEvent('png'), size: 4 }, zone).pipe(toArray()));
            const last = loads[loads.length - 1] as {
                blob: Blob;
            };

            expect(loads[0]).toEqual({ loaded: 2, total: 4 });
            expect(await last.blob.text()).toBe('abcd');
            expect(last.blob.type).toBe('image/png');
        });

        it('buffers when the connector has no link for this item', async () => {
            connector.streamingUrl.mockReturnValue(of(undefined));
            connector.downloadStream.mockReturnValue(of(bodyOf('x')));

            const loads = await lastValueFrom(mediaLoad(connector, makeEvent('mp4'), zone).pipe(toArray()));

            expect('blob' in loads[loads.length - 1]).toBe(true);
        });

        it('cancels the body when the viewer unsubscribes', async () => {
            connector.streamingUrl.mockReturnValue(of(undefined));
            let cancelled = false;
            // A body that never delivers: the read is still under way when the viewer closes.
            const held = new ReadableStream<Uint8Array>({
                pull: () => new Promise(() => { }),
                cancel: () => { cancelled = true; },
            });
            connector.downloadStream.mockReturnValue(of(held));

            const subscription = mediaLoad(connector, makeEvent('mp4'), zone).subscribe();
            await Promise.resolve();
            subscription.unsubscribe();
            await Promise.resolve();

            expect(cancelled).toBe(true);
        });
    });
});
