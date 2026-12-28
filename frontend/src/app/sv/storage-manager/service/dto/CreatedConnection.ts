import { CorsOutcome } from "./CorsOutcome";
import { S3Connection } from "./S3Connection";

/** The body of POST /api/s3/connections. `connection` carries the id the server minted. */
export interface CreatedConnection {
    connection: S3Connection;
    corsOutcomes: CorsOutcome[];
}

/** The server created the connection but answered in a shape that cannot name it. */
export class ConnectionCreatedUnreportedError extends Error {
    constructor() {
        super('The backend did not report the connection it created');
        this.name = 'ConnectionCreatedUnreported';
    }
}
