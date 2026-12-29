// Helpers for the tests, kept out of the build (`*.test.ts`); it holds no test of its own.
import { MessageChannel, MessagePort } from 'worker_threads';
import { openRead } from './disk-reads';
import { chunkPortOf, MainPortLike } from './read-stream';
import { readerOver } from './svfile-protocol';

/** Node's port in the shape of Electron's `MessagePortMain`, whose events carry `data`. */
export function electronLike(port: MessagePort): MainPortLike {
    return {
        postMessage: message => port.postMessage(message),
        on: ((event: 'message' | 'close', listener: (e?: { data: unknown }) => void) =>
            event === 'message' ? port.on('message', data => listener({ data })) : port.on('close', () => listener())) as MainPortLike['on'],
        start: () => port.start(),
        close: () => port.close(),
    };
}

/** The disk process's half of `svfile:`, served here over a real port pair, as the app does across processes. */
export const readInProcess = readerOver(
    () => {
        const { port1, port2 } = new MessageChannel();
        return { mine: chunkPortOf(electronLike(port1)), theirs: chunkPortOf(electronLike(port2)) };
    },
    (request, theirs) => openRead(request, theirs));

