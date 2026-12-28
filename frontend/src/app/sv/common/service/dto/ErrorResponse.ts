import {FieldError} from "./FieldError";
import { RegionMismatch } from '@stream-vessel/s3-endpoint-kit';

export interface ErrorResponse {
    httpStatus: number;
    exception: string;
    message: string;
    fieldErrors: FieldError[];
    /** Set by the server on a `WrongRegion` refusal (422): the region signed for, if named, and the one asked for. */
    regionMismatch?: RegionMismatch;
    /** Set by the server when the storage provider answered with an error: its status and its own message. */
    provider?: ProviderAnswer;
}

interface ProviderAnswer {
    status: number;
    message: string | null;
}
