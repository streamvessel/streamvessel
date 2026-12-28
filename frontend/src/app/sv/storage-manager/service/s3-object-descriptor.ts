import { ConnectionScope } from "../common/connection-scope";

export class S3ObjectDescriptor {
    storageDescriptor: ConnectionScope;
    key?: string;

    constructor(storageDescriptor: ConnectionScope, key: string = undefined) {
        this.storageDescriptor = storageDescriptor;
        if (key) {
            this.key = key;
        }
    }
}
