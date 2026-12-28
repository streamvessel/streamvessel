import { FilePermission, McpScope } from './McpToken';

/** The only response that ever carries plaintext. Deliberately not a full McpToken. */
export interface CreatedMcpToken {
    id: string;
    name: string;
    scope: McpScope | null;
    /** Absent from a backend older than the file permissions. */
    filePermissions?: FilePermission[];
    token: string;
    /** When it stops working. Optional: an older backend does not send it. */
    expiresAt?: string;
}
