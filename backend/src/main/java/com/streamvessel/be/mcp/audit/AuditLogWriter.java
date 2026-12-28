package com.streamvessel.be.mcp.audit;

import java.time.Instant;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;

/**
 * Persists one audit row.
 *
 * This may throw, and its caller is what keeps a failure from reaching the model: a flush failure
 * marks the transaction rollback-only and surfaces at commit, outside any catch here, and a pool
 * timeout fails before the method body runs at all. {@code McpToolCallRecorder} isolates it; a new
 * caller must do the same.
 */
@Component
@RequiredArgsConstructor
public class AuditLogWriter {

    private final AuditLogRepository repository;

    @Transactional(propagation = Propagation.REQUIRES_NEW)
    public void write(AuditLogEntry entry) {
        entry.setCreatedAt(Instant.now());
        repository.save(entry);
    }
}
