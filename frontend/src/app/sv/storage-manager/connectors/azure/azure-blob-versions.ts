import { ConnectionScope } from '../../common/connection-scope';
import { FolderHistoryPage } from '../../common/deleted-listing';
import {
    BucketVersioningStatus, ExpectedCurrent, isArchivedClass, NULL_VERSION_ID, ObjectVersion, ObjectVersionPage, RestoredVersion,
    VersionCursor, VersionRef,
} from '../../service/dto/object-version';
import { sameEtag } from '../../service/dto/etag';
import { isWriteConflict, WriteConflict } from '../../service/dto/stored-file';
import { userFacing } from '../../../../service/user-facing-error';
import { noEarlierVersion, stillArchived } from '../deleted-rows';
import { AzureBlobClientService } from './azure-blob-client.service';
import { AzureCopyOptions, copyBlob } from './azure-copy';
import { AzureBlobError } from './azure-errors';
import { headBlob } from './azure-head';
import { BlobVersionListing, parseVersionListing } from './azure-xml';

const PAGE_SIZE = 1000;
/** Pages read by one call that has nothing to answer yet. */
const MAX_EMPTY_PAGES = 100;
/** Azure lists oldest first, so a history is read whole. Microsoft advises under 1000 versions. */
const MAX_VERSIONS_READ = 50_000;
/** A version's id is the time it was written. */
const VERSION_ID = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{1,9}Z$/;
/** Azure keeps no record of a deletion, so it has no id of its own. */
const DELETION_ID = 'deleted';

/**
 * Where a folder's listing goes on. A page of Azure's can end between two versions of one file, so the file is
 * carried over with the newest version seen, or as told already.
 */
interface Position {
    marker?: string;
    key?: string;
    told: boolean;
    newest?: ObjectVersion;
}

function plainError(status: number, code: string, message: string): AzureBlobError {
    return userFacing(new AzureBlobError(status, code, message));
}

function newer(a: ObjectVersion | undefined, b: ObjectVersion): ObjectVersion {
    return !a || b.versionId > a.versionId ? b : a;
}

/** Without a date, which Azure does not tell. */
function deletionAfter(newest: ObjectVersion): ObjectVersion {
    return { key: newest.key, versionId: DELETION_ID, latest: true, deleteMarker: true };
}

/**
 * The blob versions of a device connection, told as S3 tells them: the server's `AzureBlobVersions` against Azure
 * itself. Azure keeps no record of a deletion, only versions with no current one, so the deletion is made up here.
 */
export class AzureBlobVersions {

    constructor(private client: AzureBlobClientService) {
    }

    /** Azure tells no caller whether an account keeps versions, only what rules it out. */
    async status(scope: ConnectionScope): Promise<BucketVersioningStatus> {
        return await this.isHierarchical(scope) ? 'NOT_SUPPORTED' : 'NOT_REPORTED';
    }

    /** One page of a folder: each file's current version, or its deletion and the version it hid. */
    async folderPage(scope: ConnectionScope, prefix: string, delimiter: string | undefined,
                     cursor?: VersionCursor): Promise<FolderHistoryPage> {
        let { marker, key, told, newest }: Position = cursor ? JSON.parse(cursor.keyMarker) : { told: true };
        const entries: ObjectVersion[] = [];
        const addDeletion = () => {
            if (!told && newest) {
                entries.push(deletionAfter(newest), newest);
            }
        };
        for (let read = 1; ; read++) {
            const page = await this.list(scope, prefix, delimiter, marker);
            for (const { version, directory } of page.blobs) {
                if (version.key !== key) {
                    addDeletion();
                    key = version.key;
                    told = directory;
                    newest = undefined;
                }
                if (told) {
                    continue;
                }
                if (version.latest) {
                    entries.push(version);
                    told = true;
                } else {
                    newest = newer(newest, version);
                }
            }
            marker = page.nextMarker;
            if (!marker) {
                addDeletion();
                return { entries, folders: page.prefixes };
            }
            if (entries.length || page.prefixes.length || read === MAX_EMPTY_PAGES) {
                const position: Position = { marker, key, told, ...(told ? {} : { newest }) };
                return { entries, folders: page.prefixes, next: { keyMarker: JSON.stringify(position) } };
            }
        }
    }

    /** One page of a file's history, after the cursor's version, which may have been deleted since. */
    async keyPage(scope: ConnectionScope, key: string, cursor?: VersionCursor): Promise<ObjectVersionPage> {
        const history = await this.historyOf(scope, key);
        const after = cursor?.versionIdMarker;
        const rest = after ? history.filter(entry => !entry.latest && entry.versionId < after) : history;
        const versions = rest.slice(0, PAGE_SIZE);
        return {
            versions,
            ...(rest.length > versions.length
                ? { next: { keyMarker: key, versionIdMarker: versions[versions.length - 1].versionId } } : {}),
        };
    }

    /** Newest first, with the deletion on top where the file is deleted. */
    private async historyOf(scope: ConnectionScope, key: string): Promise<ObjectVersion[]> {
        const history: ObjectVersion[] = [];
        let marker: string | undefined;
        do {
            const page = await this.list(scope, key, undefined, marker);
            marker = page.nextMarker;
            for (const { version, directory } of page.blobs) {
                if (version.key !== key) {
                    marker = undefined; // a longer name, listed after every version of this one
                    break;
                }
                if (!directory) {
                    history.push(version);
                }
            }
            if (history.length > MAX_VERSIONS_READ) {
                throw plainError(400, 'TooManyVersions', `This file has more than ${MAX_VERSIONS_READ} old versions, `
                    + 'too many to list here. Azure advises keeping under 1000.');
            }
        } while (marker);
        history.sort((a, b) => a.latest !== b.latest ? (a.latest ? -1 : 1) : a.versionId < b.versionId ? 1 : -1);
        return history.length && !history[0].latest ? [deletionAfter(history[0]), ...history] : history;
    }

    /** The version's own bytes, never the current file's: see `requireVersion`. */
    async read(scope: ConnectionScope, ref: VersionRef, headers?: Record<string, string>): Promise<Response> {
        const query = versionQuery(ref.versionId);
        const response = await this.client.send(scope.connectionId, {
            method: 'GET', container: scope.rootId, blob: ref.key,
            ...(query ? { query } : {}), ...(headers ? { headers } : {}),
        });
        requireVersion(response, ref);
        return response;
    }

    async head(scope: ConnectionScope, ref: VersionRef): Promise<Response> {
        const response = await headBlob(this.client, scope, ref.key, versionQuery(ref.versionId));
        if (!response) {
            throw noSuchVersion(ref);
        }
        requireVersion(response, ref);
        return response;
    }

    /** Deletes one old version for good. One already gone is done. */
    async purge(scope: ConnectionScope, ref: VersionRef): Promise<void> {
        const { auth, secret } = await this.client.credentials(scope.connectionId);
        const permissions = auth === 'sas' ? new URLSearchParams(secret).get('sp') : null;
        // A token without `sp` leaves its permissions to a stored access policy.
        if (permissions !== null && !permissions.includes('x')) {
            throw plainError(403, 'AuthorizationPermissionMismatch',
                'This connection\'s SAS token does not include the Delete version permission (x).');
        }
        if (ref.versionId === DELETION_ID || ref.versionId === NULL_VERSION_ID) {
            throw notAnOldVersion();
        }
        const query = versionQuery(ref.versionId);
        const [current, version] = await Promise.all([
            headBlob(this.client, scope, ref.key), headBlob(this.client, scope, ref.key, query)]);
        if (current?.headers.get('x-ms-version-id') === ref.versionId) {
            throw notAnOldVersion();
        }
        if (!version) {
            return;
        }
        // Without this a server that ignores the id would delete the current file.
        requireVersion(version, ref);
        try {
            await this.client.send(scope.connectionId, {
                method: 'DELETE', container: scope.rootId, blob: ref.key, query,
            });
        } catch (error) {
            if ((error as AzureBlobError)?.status !== 404) {
                throw error;
            }
        }
    }

    /** Copies the version on top, only while the file is still what the caller saw. */
    async restore(scope: ConnectionScope, ref: VersionRef, expected?: ExpectedCurrent): Promise<RestoredVersion> {
        const [version, current] = await Promise.all([this.head(scope, ref), headBlob(this.client, scope, ref.key)]);
        const currentId = current ? current.headers.get('x-ms-version-id') ?? NULL_VERSION_ID : DELETION_ID;
        if (expected?.versionId && expected.versionId !== currentId) {
            throw new WriteConflict();
        }
        const currentEtag = current?.headers.get('etag') ?? undefined;
        if (expected?.etag && !sameEtag(expected.etag, currentEtag)) {
            throw new WriteConflict();
        }
        const written = await this.copyOnTop(scope, ref, version.headers.get('x-ms-access-tier'),
            currentEtag ? { 'if-match': currentEtag } : current ? {} : { 'if-none-match': '*' });
        const versionId = written.get('x-ms-version-id') ?? undefined;
        const modified = Date.parse(written.get('last-modified') ?? '');
        // With versioning off the copy has no id either, and has replaced the file for good.
        const replaced = current && !(currentId === NULL_VERSION_ID && !versionId) ? currentId : undefined;
        return {
            key: ref.key, versionId, etag: written.get('etag') ?? undefined,
            size: Number(version.headers.get('content-length') ?? 0),
            ...(Number.isNaN(modified) ? {} : { lastModified: new Date(modified).toISOString() }),
            restoredFromVersionId: ref.versionId,
            ...(replaced ? { replacedVersionId: replaced } : {}),
        };
    }

    /** Copies a deleted file's newest version back, and only where there is still no file. */
    async undelete(scope: ConnectionScope, key: string): Promise<void> {
        const [top, newest] = await this.historyOf(scope, key);
        if (!top) { throw noEarlierVersion(); }
        if (!top.deleteMarker) { return; }
        if (isArchivedClass(newest.storageClass)) { throw stillArchived(1, false); }
        await this.bringBack(scope, newest);
    }

    async bringBack(scope: ConnectionScope, newest: ObjectVersion): Promise<void> {
        try {
            const { headers } = await this.head(scope, newest);
            // The account's default tier must not become a choice.
            const inferred = headers.get('x-ms-access-tier-inferred')?.toLowerCase() === 'true';
            await this.copyOnTop(scope, newest, inferred ? null : headers.get('x-ms-access-tier'), { 'if-none-match': '*' });
        } catch (error) {
            // A file made again since then stays.
            if (!(error instanceof WriteConflict)) {
                throw error;
            }
        }
    }

    /** Keeps the version's tier: a copy that names none takes the replaced file's, or the account's. A premium
     *  account names one that no request may set. */
    private async copyOnTop(scope: ConnectionScope, ref: VersionRef, tier: string | null,
                            condition: Record<string, string>): Promise<Headers> {
        const options: AzureCopyOptions = {
            versionId: ref.versionId, headers: { ...condition, ...(tier && tier !== 'Premium' ? { 'x-ms-access-tier': tier } : {}) },
        };
        try {
            return await copyBlob(this.client, scope, ref.key, scope, ref.key, options);
        } catch (error) {
            throw isWriteConflict(error) || (error as AzureBlobError)?.code === 'BlobAlreadyExists' ? new WriteConflict() : error;
        }
    }

    private async list(scope: ConnectionScope, prefix: string, delimiter: string | undefined,
                       marker: string | undefined): Promise<BlobVersionListing> {
        try {
            const response = await this.client.send(scope.connectionId, {
                method: 'GET', container: scope.rootId,
                query: {
                    restype: 'container', comp: 'list', include: 'metadata,versions',
                    prefix: prefix || undefined, delimiter, marker, maxresults: String(PAGE_SIZE),
                },
            });
            return parseVersionListing(await response.text());
        } catch (error) {
            const status = (error as AzureBlobError)?.status;
            // Azure's refusal of the listing itself does not say that this account can never keep versions.
            if ((status === 400 || status === 409) && await this.isHierarchical(scope)) {
                throw plainError(501, 'NotImplemented', 'A storage account with a hierarchical namespace keeps no old versions.');
            }
            throw error;
        }
    }

    private async isHierarchical(scope: ConnectionScope): Promise<boolean> {
        try {
            const response = await this.client.send(scope.connectionId, {
                method: 'GET', container: scope.rootId, query: { restype: 'account', comp: 'properties' },
            });
            return response.headers.get('x-ms-is-hns-enabled')?.toLowerCase() === 'true';
        } catch (error) {
            // Refused to this token: not known, so nothing is ruled out.
            if (error instanceof AzureBlobError && error.status < 500) { return false; }
            throw error;
        }
    }
}

/** What names the version in a URL, or undefined for a blob that has no version id. */
function versionQuery(versionId: string): { versionid: string } | undefined {
    if (versionId === NULL_VERSION_ID) {
        return undefined;
    }
    if (!VERSION_ID.test(versionId)) {
        throw plainError(400, 'InvalidArgument', 'That is not the id of a blob version.');
    }
    return { versionid: versionId };
}

/** A server that does not know versions ignores the id and answers with the current file. */
function requireVersion(response: Response, ref: VersionRef): void {
    const answered = response.headers.get('x-ms-version-id');
    if ((answered ?? NULL_VERSION_ID) === ref.versionId) {
        return;
    }
    void response.body?.cancel();
    throw answered ? noSuchVersion(ref) : plainError(404, 'BlobNotFound',
        'Azure did not say which version it answered with. That version may be gone, or the storage account\'s '
        + 'CORS rule hides the x-ms-version-id header.');
}

function noSuchVersion(ref: VersionRef): AzureBlobError {
    return plainError(404, 'BlobNotFound', `That version of ${ref.key} no longer exists.`);
}

function notAnOldVersion(): AzureBlobError {
    return plainError(409, 'NotAnOldVersion', 'Only an old version can be deleted forever, not the current file or a deletion.');
}
