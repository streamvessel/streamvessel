import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect } from '@playwright/test';
import { GetObjectCommand, HeadObjectCommand, type S3Client } from '@aws-sdk/client-s3';
import { MINISTACK_DEFAULT_BUCKET } from '../fixtures/ministack';
import { MULTIPART_THRESHOLD_BYTES, planParts } from '../../src/app/sv/storage-manager/service/multipart-plan';

// Tied to the threshold, so a raised floor keeps this a multipart upload rather than turning
// it into a single PUT with the suite still green.
export const MARKED_FILE_SIZE = MULTIPART_THRESHOLD_BYTES + 8 * 1024 * 1024;
const BLOCK = 4096;
/** One marker byte per block, not periodic in the part size: parts assembled in the wrong
 *  order, or a part read from the wrong offset, land the wrong marker at a boundary. */
const marker = (block: number) => ((block >> 8) * 17 + block) & 255;

export type MarkedFile = { file: string; remove(): void };

/** Writes `big.bin` of MARKED_FILE_SIZE into a fresh temp directory. */
export function writeMarkedFile(prefix: string): MarkedFile {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
    const file = path.join(dir, 'big.bin');
    const bytes = Buffer.alloc(MARKED_FILE_SIZE);
    for (let block = 0; block * BLOCK < MARKED_FILE_SIZE; block++) bytes[block * BLOCK] = marker(block);
    fs.writeFileSync(file, bytes);
    return { file, remove: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

/** The length survives a mis-assembly; the bytes either side of the part boundary do not. */
export async function expectAssembled(s3: S3Client, key: string): Promise<void> {
    const head = await s3.send(new HeadObjectCommand({ Bucket: MINISTACK_DEFAULT_BUCKET, Key: key }));
    expect(head.ContentLength).toBe(MARKED_FILE_SIZE);
    const { partSize } = planParts(MARKED_FILE_SIZE);
    for (const at of [partSize - BLOCK, partSize, MARKED_FILE_SIZE - BLOCK]) {
        const part = await s3.send(new GetObjectCommand({
            Bucket: MINISTACK_DEFAULT_BUCKET, Key: key, Range: `bytes=${at}-${at}`,
        }));
        expect.soft((await part.Body!.transformToByteArray())[0], `byte at ${at}`).toBe(marker(at / BLOCK));
    }
}
