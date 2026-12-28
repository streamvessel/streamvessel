package com.streamvessel.be.service.share;

import com.streamvessel.be.repository.entity.SharePermission;

/**
 * The result of changing an existing share's level: the updated grant, the level it held before
 * (so the caller can tell a downgrade from an upgrade without a second read), and the recipient's
 * effective access to the connection immediately before this change — across every scope they
 * hold, not just this one row. {@link ConnectionShareService#describeChangeNotification} compares
 * it against a fresh read to decide whether the change is worth a mail at all.
 */
public record PermissionChange(GrantedShare granted, SharePermission previousPermission, Grant before) {

    public boolean isDowngrade() {
        return !granted.share().getPermission().covers(previousPermission);
    }
}
