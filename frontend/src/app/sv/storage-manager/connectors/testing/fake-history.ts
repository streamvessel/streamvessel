import { MockedObject } from 'vitest';
import { of, throwError } from 'rxjs';
import { Connector } from '../connector';
import { ExpectedCurrent, ObjectVersion, RestoredVersion, VersionCursor, VersionRef } from '../../service/dto/object-version';
import { WriteConflict } from '../../service/dto/stored-file';
import { fakeConnector } from './fake-connector';

/**
 * One versioned file in memory, newest first, behind a fake connector's history methods: listed a
 * page of `pageSize` at a time, read by version, and restored by copying on top as S3 does.
 */
export class FakeHistory {
    /** Newest first; the first is current. */
    versions: (ObjectVersion & { text?: string })[] = [];
    private next = 1;

    constructor(readonly key: string, private pageSize = 100) {
    }

    save(text: string): string {
        const versionId = `v${this.next++}`;
        this.versions.forEach(version => version.latest = false);
        this.versions.unshift({ key: this.key, versionId, latest: true, deleteMarker: false, size: text.length, text,
            etag: `"e-${versionId}"`, lastModified: new Date(Date.UTC(2026, 11, 21, 10, this.next)).toISOString() });
        return versionId;
    }

    /** Deletes the file: a delete marker on top, as S3 adds one. */
    delete(): string {
        const versionId = `m${this.next++}`;
        this.versions.forEach(version => version.latest = false);
        this.versions.unshift({ key: this.key, versionId, latest: true, deleteMarker: true,
            lastModified: new Date(Date.UTC(2026, 11, 21, 10, this.next)).toISOString() });
        return versionId;
    }

    textOf(versionId: string): string | undefined {
        return this.versions.find(version => version.versionId === versionId)?.text;
    }

    get current(): string | undefined {
        return this.versions[0]?.text;
    }

    connector(): MockedObject<Connector> {
        const fake = fakeConnector();
        fake.listVersions!.mockImplementation((_scope, _id, cursor?: VersionCursor) => {
            const start = cursor ? this.versions.findIndex(version => version.versionId === cursor.versionIdMarker) + 1 : 0;
            const page = this.versions.slice(start, start + this.pageSize);
            const last = page[page.length - 1];
            const more = start + this.pageSize < this.versions.length;
            return of({ versions: page.map(({ text, ...version }) => ({ ...version })),
                ...(more ? { next: { keyMarker: this.key, versionIdMarker: last.versionId } } : {}) });
        });
        fake.readVersion!.mockImplementation((_scope, ref: VersionRef) =>
            of({ bytes: new TextEncoder().encode(this.textOf(ref.versionId) ?? '') }));
        fake.restoreVersion!.mockImplementation((_scope, ref: VersionRef, expected?: ExpectedCurrent) => {
            const current = this.versions[0];
            if (expected?.versionId && expected.versionId !== current?.versionId) {
                return throwError(() => new WriteConflict());
            }
            const text = this.textOf(ref.versionId);
            const versionId = this.save(text ?? '');
            return of<RestoredVersion>({ key: this.key, versionId, etag: `"e-${versionId}"`, restoredFromVersionId: ref.versionId,
                ...(current && !current.deleteMarker ? { replacedVersionId: current.versionId } : {}) });
        });
        return fake;
    }
}
