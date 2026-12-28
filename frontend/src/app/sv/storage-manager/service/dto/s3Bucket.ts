import { CorsStatus } from './CorsOutcome';

export interface S3Bucket {
    name: string;
    creationDate?: string;
    cors?: boolean;            // legacy boolean — true iff corsStatus is CONFIGURED or NOT_SUPPORTED
    corsStatus?: CorsStatus;   // absent from older backends and local mode
    corsError?: string | null;
}
