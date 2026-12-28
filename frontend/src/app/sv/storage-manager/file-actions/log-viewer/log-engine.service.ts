import { Injectable } from '@angular/core';
import { FileFailure, LoadedFile, LogDatabase, QueryResult } from './log-database';
import { LogColumn, LogFormat } from './log-sql';

/** What the viewer needs of a database: the seam its spec fakes. */
export interface LogStore {
    readonly loadedFormat: LogFormat | undefined;
    readonly schema: LogColumn[];
    /** Answers the files that would not load; throws only for a format the store does not hold. */
    add(format: LogFormat, files: LoadedFile[]): Promise<FileFailure[]>;
    query(sql: string): Promise<QueryResult>;
    close(): Promise<void>;
}

@Injectable({ providedIn: 'root' })
export class LogEngine {

    /** A fresh database in a worker of its own. Call outside the Angular zone (see LogDatabase). */
    open(): Promise<LogStore> {
        return LogDatabase.open();
    }
}
