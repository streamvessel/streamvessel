package com.streamvessel.be.service.storage;

/**
 * A call refused because the caller's own permissions do not allow {@link #operation()} anywhere:
 * an MCP token without that file permission, as opposed to a key outside a share or a scope.
 * A {@link ScopeDeniedException}, so every place that already handles a gateway refusal handles it.
 */
public class FileOperationDeniedException extends ScopeDeniedException {

    private final FileOperation operation;

    public FileOperationDeniedException(ScopedStorageGateway.Scoping scoping, FileOperation operation) {
        super(scoping, "Not permitted by the token's file permissions");
        this.operation = operation;
    }

    public FileOperation operation() {
        return operation;
    }
}
