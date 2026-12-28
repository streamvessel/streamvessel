import { ConnectionScope } from '../../common/connection-scope';
import { FileHandle } from '../../../common/directives/file-drop-area/dropped-files';
import { MultipartTransferRequest } from './multipart';

/** How far a multipart transfer got, for the failure report. */
export interface PartTally {
    done: number;
    total: number;
}

export class UploadingFile {
    batchId: string;
    storageDescriptor: ConnectionScope;
    key: string;
    /** The folder the upload was targeted at, e.g. FilesUploadDescriptor.keyPrefix. */
    parentId: string;
    fileHandle: FileHandle;
    /** Set while the latest attempt goes multipart; absent for a single PUT. */
    parts?: PartTally;
}

/**
 * The pipeline callbacks that keep `file.parts` current. They run outside the Angular zone and
 * only count, so tallying a part costs no change detection pass.
 */
export function tallyParts(file: UploadingFile): Pick<MultipartTransferRequest, 'onPlanned' | 'onPartSucceeded'> {
    return {
        onPlanned: total => file.parts = { done: 0, total },
        onPartSucceeded: () => {
            if (file.parts) {
                file.parts.done++;
            }
        },
    };
}
