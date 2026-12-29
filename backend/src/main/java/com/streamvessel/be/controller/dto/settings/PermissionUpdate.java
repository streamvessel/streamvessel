package com.streamvessel.be.controller.dto.settings;

import com.streamvessel.be.repository.entity.HistoryAccess;
import com.streamvessel.be.repository.entity.SharePermission;
import jakarta.validation.constraints.NotNull;

/**
 * Changes an existing share's level, and its history when {@code history} is given; left out, the
 * history stays, clamped to the level. Changing its scope means granting a new share instead.
 */
public record PermissionUpdate(@NotNull SharePermission permission, HistoryAccess history) {

    public PermissionUpdate(SharePermission permission) {
        this(permission, null);
    }
}
