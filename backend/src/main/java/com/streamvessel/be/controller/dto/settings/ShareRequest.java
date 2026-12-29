package com.streamvessel.be.controller.dto.settings;

import com.streamvessel.be.repository.entity.HistoryAccess;
import com.streamvessel.be.repository.entity.SharePermission;
import jakarta.validation.constraints.Email;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Size;
import java.util.UUID;
import lombok.Data;

/**
 * Grants one scope. Omit {@code bucket} to share the whole connection; omit {@code keyPrefix} to
 * share a whole bucket. A second path for the same recipient is a second request.
 *
 * <p>The size limits match the {@code connection_shares} columns — without them an over-long value
 * reaches Postgres and surfaces as a 500 rather than a 400.
 */
@Data
public class ShareRequest {
    @NotNull
    private UUID connectionId;

    @NotBlank
    @Email
    @Size(max = 255)
    private String recipientEmail;

    @Size(max = 255)
    private String bucket;

    @Size(max = 1024)
    private String keyPrefix;

    @NotNull
    private SharePermission permission;

    /** What the recipient may do with history; left out, none on a new grant and unchanged on a re-grant. */
    private HistoryAccess history;
}
