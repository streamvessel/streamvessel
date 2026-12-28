import { HttpContext, HttpErrorResponse, HttpParams } from '@angular/common/http';
import { catchError, EMPTY, expand, map, MonoTypeOperatorFunction, Observable, of, reduce, share, tap, throwError } from 'rxjs';
import { AbstractApiService } from '../../../common/service/abstract-api-service';
import { RecordingGrantKind, RecordingsConnection } from '../../service/dto/connection';
import { ConnectionTypeEnum } from '../../service/dto/S3Connection';
import { noRetry, RECORDINGS_PROVIDER } from '../../../../interceptors/http-context-tokens';
import { userFacing } from '../../../../service/user-facing-error';

/**
 * What a recordings connector (Zoom, Webex) speaks to its backend routes: `/api/zoom` and
 * `/api/webex` answer the same shapes, so one client serves both and each provider names only its
 * route and its re-authorize error. The provider's tokens never reach this side.
 */

export type RecordingFileKind = 'VIDEO' | 'AUDIO' | 'TRANSCRIPT' | 'CHAT' | 'CAPTIONS' | 'TIMELINE' | 'OTHER';

export interface RecordingFile {
    id: string;
    /** 'Speaker view.mp4', unique within the meeting. The backend names it. */
    name: string;
    fileType: string;
    kind: RecordingFileKind;
    recordingType?: string;
    /** 0 where the provider does not say before the download (Webex's audio and transcript). */
    size: number;
    recordingStart?: string;
    recordingEnd?: string;
    /** Only 'completed' files can be viewed or copied. Absent on files in Zoom's trash. */
    status?: string;
}

/** A meeting's recordings: on Webex one recording, since a meeting recorded twice is two. */
export interface RecordingMeeting {
    uuid: string;
    id: number;
    topic: string;
    startTime: string;
    duration: number;
    hostEmail?: string;
    folderName: string;
    totalSize: number;
    files: RecordingFile[];
}

export interface RecordingUser {
    id: string;
    email: string;
    name: string;
}

export interface RecordingAvailability {
    personal: boolean;
    company: boolean;
}

export interface RecordingAuthorization {
    authorizeUrl: string;
    state: string;
}

export interface ArchiveFailure {
    name: string;
    error: string;
    at: string;
}

/** `DELETE` removes a recording permanently once its copy is checked, past the provider's trash. */
export type ArchiveAfterCopy = 'KEEP' | 'TRASH' | 'DELETE';
export type ArchiveRunStatus = 'OK' | 'PARTIAL' | 'FAILED' | 'RUNNING';

/** What a PUT may set. */
export interface ArchiveSettings {
    destinationConnectionId: string;
    destinationBucket: string;
    destinationPrefix: string;
    kinds: RecordingFileKind[];
    /** Company only; null is everyone. Always null on a personal connection. */
    userIds: string[] | null;
    afterCopy: ArchiveAfterCopy;
    trashAfterDays: number;
    intervalHours: number;
    /** An ISO date; recordings that started before it are left alone. */
    archiveFrom: string;
    enabled: boolean;
}

export interface ArchiveRule extends ArchiveSettings {
    nextRunAt?: string;
    lastRunAt?: string;
    lastRunStatus?: ArchiveRunStatus;
    lastError?: string;
    copied: number;
    trashed: number;
    /** Absent from a backend older than permanent delete. */
    deleted?: number;
    failed: number;
    recentFailures: ArchiveFailure[];
}

export interface MeetingsPage {
    meetings: RecordingMeeting[];
    nextPageToken?: string;
}

/** One request's place: the user and the meeting, which always travel as query parameters so a
 *  uuid's '/' survives the proxies on the way. */
export interface RecordingPlace {
    user: string;
    meeting: string;
}

/** The backend's error code, in `load-problem.ts`'s shapes or as a bare `errorCode`; either counts. */
export function recordingErrorCode(error: any): string | undefined {
    const body = error?.error;
    return body?.fieldErrors?.[0]?.errorCode ?? body?.code ?? body?.errorCode;
}

/** A rule as the backend answered it: `userIds`, or `zoomUserIds` from a backend older than Webex. */
export function adoptRule(rule: ArchiveRule & { zoomUserIds?: string[] | null }): ArchiveRule {
    const { zoomUserIds, ...rest } = rule;
    return { ...rest, userIds: rule.userIds !== undefined ? rule.userIds : (zoomUserIds ?? null) };
}

/**
 * The grant behind a recordings connection was revoked, or its refresh refused (the backend's 409
 * `<code>`, e.g. `ZoomReauthorize`). Its name is the code plus `Required`, which is what
 * `RecordingsApiService.isReauthorize` matches, so each provider's is told apart by name.
 */
export class RecordingsReauthorizeRequired extends Error {
    constructor(provider: string, code: string) {
        super(`${provider} needs you to sign in again. Use "Sign in again" on this connection in your`
            + ' connections list.');
        this.name = `${code}Required`;
        userFacing(this);
    }
}

/**
 * A company-wide connection on a server that has them turned off (its 409 `<Provider>CompanyOff`).
 * Signing in again would not help, so it is told apart from a lost grant.
 */
export class RecordingsCompanyOff extends Error {
    constructor(provider: string) {
        super(`Company-wide ${provider} connections are an Enterprise feature, which is not turned on on this server.`);
        this.name = 'RecordingsCompanyOff';
        userFacing(this);
    }
}

export abstract class RecordingsApiService extends AbstractApiService {

    /** The 409 `errorCode` the backend answers when the grant is gone. */
    protected abstract readonly reauthorizeCode: string;
    /** 'Zoom', in the sign-in-again message. */
    protected abstract readonly provider: string;

    /** Requests not answered yet, by what they ask. */
    private readonly inFlight = new Map<string, Observable<unknown>>();

    /** The user-facing error a lost grant becomes. */
    reauthorizeRequired(): Error {
        return new RecordingsReauthorizeRequired(this.provider, this.reauthorizeCode);
    }

    isReauthorize(error: any): boolean {
        // The error's name is the code plus 'Required' (ZoomReauthorizeRequired).
        return (error instanceof Error && error.name === `${this.reauthorizeCode}Required`)
            || (error?.status === 409 && recordingErrorCode(error) === this.reauthorizeCode);
    }

    private reauthorize<T>(): MonoTypeOperatorFunction<T> {
        return catchError(error => throwError(() =>
            this.isReauthorize(error) ? this.reauthorizeRequired()
                : error?.status === 409 && recordingErrorCode(error) === `${this.provider}CompanyOff`
                    ? new RecordingsCompanyOff(this.provider)
                    : error));
    }

    private route(connectionId: string, path: string): string {
        return `${this.getApiRoute()}/${encodeURIComponent(connectionId)}${path}`;
    }

    availability(): Observable<RecordingAvailability> {
        return this.http.get<RecordingAvailability>(`${this.getApiRoute()}/availability`).pipe(
            map(a => ({ personal: !!a?.personal, company: !!a?.company })));
    }

    authorize(kind: RecordingGrantKind, redirectUri: string, connectionId?: string): Observable<RecordingAuthorization> {
        return this.http.post<RecordingAuthorization>(`${this.getApiRoute()}/authorize`,
            connectionId ? { kind, redirectUri, connectionId } : { kind, redirectUri }, noRetry());
    }

    /** noRetry: a code is single-use, so a retry of an exchange that landed fails as expired. */
    complete(code: string, state: string, connectionName?: string): Observable<RecordingsConnection> {
        const body = connectionName ? { code, state, connectionName } : { code, state };
        return this.http.post<RecordingsConnection>(`${this.getApiRoute()}/connections`, body, noRetry()).pipe(
            map(connection => ({ ...connection, type: ConnectionTypeEnum.cloud })));
    }

    users(connectionId: string, pageToken?: string): Observable<{ users: RecordingUser[]; nextPageToken?: string }> {
        return this.http.get<{ users: RecordingUser[]; nextPageToken?: string }>(this.route(connectionId, '/users'),
            { params: params({ pageToken }), context: providerCall() }).pipe(this.reauthorize());
    }

    /** Every page of `users`, in one emission. */
    allUsers(connectionId: string): Observable<RecordingUser[]> {
        return this.users(connectionId).pipe(
            expand(page => page.nextPageToken ? this.users(connectionId, page.nextPageToken) : EMPTY),
            reduce((all, page) => all.concat(page.users ?? []), [] as RecordingUser[]),
        );
    }

    years(connectionId: string, user: string): Observable<number[]> {
        return this.http.get<{ years: number[] }>(this.route(connectionId, '/years'), { params: params({ user }), context: providerCall() })
            .pipe(map(body => body?.years ?? []), this.reauthorize());
    }

    /** Shared: the folder tree and the file list open a year together, and the server probes each month. */
    months(connectionId: string, user: string, year: number, trash: boolean): Observable<{ month: number; count: number }[]> {
        return this.sharedWhileRunning(['months', connectionId, user, year, trash], () =>
            this.http.get<{ months: { month: number; count: number }[] }>(this.route(connectionId, '/months'),
                { params: params({ user, year, trash }), context: providerCall() })
                .pipe(map(body => body?.months ?? []), this.reauthorize()));
    }

    /** Shared: the folder tree and the file list open a month together. */
    meetings(connectionId: string, user: string, year: number, month: number, trash: boolean,
             pageToken?: string): Observable<MeetingsPage> {
        return this.sharedWhileRunning(['meetings', connectionId, user, year, month, trash, pageToken], () =>
            this.http.get<MeetingsPage>(this.route(connectionId, '/meetings'),
                { params: params({ user, year, month, trash, pageToken }), context: providerCall() })
                .pipe(this.reauthorize()));
    }

    /**
     * One request for the callers that ask the same before it answers. Cleared before they see the
     * answer, so asking again from a handler sends a new one.
     */
    private sharedWhileRunning<T>(what: unknown[], request: () => Observable<T>): Observable<T> {
        const key = JSON.stringify(what);
        const running = this.inFlight.get(key) as Observable<T> | undefined;
        if (running) {
            return running;
        }
        // Never a newer request that replaced this one.
        const forget = () => this.inFlight.get(key) === shared && this.inFlight.delete(key);
        const shared: Observable<T> = request().pipe(tap({ next: forget, finalize: forget }), share());
        this.inFlight.set(key, shared);
        return shared;
    }

    meeting(connectionId: string, place: RecordingPlace): Observable<RecordingMeeting> {
        return this.http.get<RecordingMeeting>(this.route(connectionId, '/meeting'),
            { params: params({ user: place.user, meeting: place.meeting }), context: providerCall() }).pipe(this.reauthorize());
    }

    /** A link the backend resolved (Zoom's signed CDN link, Webex's temporary one); no token in it. */
    fileLink(connectionId: string, place: RecordingPlace, file: string): Observable<string> {
        return this.http.get<{ url: string }>(this.route(connectionId, '/file/link'),
            { params: params({ user: place.user, meeting: place.meeting, file }), context: providerCall() })
            .pipe(map(body => body?.url), this.reauthorize());
    }

    /** `maxBytes` asks for the first bytes alone, with a Range header. */
    fileContent(connectionId: string, place: RecordingPlace, file: string, maxBytes?: number): Observable<Blob> {
        return this.http.get(this.route(connectionId, '/file/content'), {
            params: params({ user: place.user, meeting: place.meeting, file }),
            responseType: 'blob',
            context: providerCall(),
            ...(maxBytes ? { headers: { Range: `bytes=0-${maxBytes - 1}` } } : {}),
        }).pipe(this.reauthorize());
    }

    trashFile(connectionId: string, place: RecordingPlace, file: string): Observable<void> {
        return this.http.delete<void>(this.route(connectionId, '/file'),
            { params: params({ user: place.user, meeting: place.meeting, file }), context: providerCall() }).pipe(this.reauthorize());
    }

    trashMeeting(connectionId: string, place: RecordingPlace): Observable<void> {
        return this.http.delete<void>(this.route(connectionId, '/meeting'),
            { params: params({ user: place.user, meeting: place.meeting }), context: providerCall() }).pipe(this.reauthorize());
    }

    /** One file, or with no `file` the whole meeting. */
    restore(connectionId: string, place: RecordingPlace, file?: string): Observable<void> {
        return this.http.post<void>(this.route(connectionId, '/restore'), null,
            { params: params({ user: place.user, meeting: place.meeting, file }), context: providerCall() }).pipe(this.reauthorize());
    }

    /** Null where the connection has no rule yet (404). */
    archive(connectionId: string): Observable<ArchiveRule | null> {
        return this.http.get<ArchiveRule>(this.route(connectionId, '/archive')).pipe(
            map(rule => rule ? adoptRule(rule) : rule),
            catchError(error => error instanceof HttpErrorResponse && error.status === 404
                ? of(null) : throwError(() => error)),
            this.reauthorize());
    }

    /** Sends the users as `userIds` and as `zoomUserIds`, which a backend older than Webex reads. */
    saveArchive(connectionId: string, settings: ArchiveSettings): Observable<ArchiveRule> {
        return this.http.put<ArchiveRule>(this.route(connectionId, '/archive'),
            { ...settings, zoomUserIds: settings.userIds }).pipe(map(adoptRule), this.reauthorize());
    }

    deleteArchive(connectionId: string): Observable<void> {
        return this.http.delete<void>(this.route(connectionId, '/archive')).pipe(this.reauthorize());
    }

    runArchive(connectionId: string): Observable<void> {
        return this.http.post<void>(this.route(connectionId, '/archive/run'), null, noRetry()).pipe(this.reauthorize());
    }
}

function providerCall(): HttpContext {
    return new HttpContext().set(RECORDINGS_PROVIDER, true);
}

/** Drops what is absent, so `pageToken=undefined` never reaches the wire. */
function params(values: Record<string, string | number | boolean | undefined | null>): HttpParams {
    let result = new HttpParams();
    for (const [key, value] of Object.entries(values)) {
        if (value !== undefined && value !== null && value !== '') {
            result = result.set(key, String(value));
        }
    }
    return result;
}
