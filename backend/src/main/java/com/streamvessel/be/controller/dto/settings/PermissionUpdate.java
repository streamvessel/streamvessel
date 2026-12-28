package com.streamvessel.be.controller.dto.settings;

import com.streamvessel.be.repository.entity.SharePermission;
import jakarta.validation.constraints.NotNull;

/** Changes an existing share's level. Changing its scope means granting a new share instead. */
public record PermissionUpdate(@NotNull SharePermission permission) {}
