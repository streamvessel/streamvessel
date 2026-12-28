import { FileCopiedMoved } from './FileCopiedMoved';
import { StorageRef } from '../../common/connection-scope';

export interface FileTransferResult extends FileCopiedMoved {
    source: StorageRef;
    destination: StorageRef;
}
