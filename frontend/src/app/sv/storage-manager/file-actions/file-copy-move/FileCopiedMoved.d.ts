import { S3Object } from "../../service/dto/s3-object";

export interface FileCopiedMoved {
    sourceObject: S3Object;
    destinationObject: S3Object;
    moved: boolean;
    /** Both ends resolved to one object; nothing was written or deleted. */
    skipped?: true;
}
