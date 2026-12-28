package com.streamvessel.be.mcp.audit;

import com.streamvessel.be.repository.entity.User;
import java.io.BufferedWriter;
import java.io.IOException;
import java.io.OutputStream;
import java.io.OutputStreamWriter;
import java.io.Writer;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Component;

/**
 * Writes one account's log as CSV, newest first, a slice at a time, up to {@link
 * AuditLogProperties#exportMaxRows}. One export per account at a time.
 */
@Component
@RequiredArgsConstructor
public class AuditLogCsvExport {

    private static final int SLICE_SIZE = 500;

    private final AuditLogReader reader;
    private final AuditLogNames names;
    private final AuditLogProperties properties;
    private final Set<Long> running = ConcurrentHashMap.newKeySet();

    /** Whether the export would stop at the cap before the filter's last row. */
    public boolean truncates(Long userId, AuditLogFilter filter) {
        return reader.hasRowBeyond(userId, filter, properties.exportMaxRows());
    }

    /** Claims the account's one export; false when one is already running. */
    public boolean start(Long userId) {
        return running.add(userId);
    }

    /** Releases the claim {@link #start} made. The caller does it in a finally. */
    public void finish(Long userId) {
        running.remove(userId);
    }

    /** Writes the file. Run only under a claim from {@link #start}. */
    public void write(User user, AuditLogFilter filter, OutputStream body) throws IOException {
        Writer out = new BufferedWriter(new OutputStreamWriter(body, StandardCharsets.UTF_8));
        AuditLogCsv.writeHeader(out);
        AuditLogNames.Lookup lookup = names.forUser(user);
        int cap = properties.exportMaxRows();
        int written = 0;
        AuditLogCursor last = null;
        while (written < cap) {
            int want = Math.min(SLICE_SIZE, cap - written);
            List<AuditLogEntry> rows = reader.slice(user.getId(), filter, last, want);
            lookup.load(rows);
            for (AuditLogEntry row : rows) {
                AuditLogCsv.writeRow(out, lookup.describe(row));
            }
            written += rows.size();
            if (rows.size() < want) {
                break;
            }
            last = AuditLogCursor.after(rows.getLast());
            out.flush();
        }
        out.flush();
    }
}
