package com.streamvessel.be.controller.dto;

import com.fasterxml.jackson.annotation.JsonInclude;
import com.streamvessel.be.repository.entity.HistoryAccess;
import com.streamvessel.be.repository.entity.SharePermission;
import java.util.Date;
import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Data;

@Data
@Builder
@AllArgsConstructor
public class S3ObjectBrief {
    private String bucket;
    private String key;
    private Long size;
    private Date lastModified;
    /**
     * What the caller may do here: {@code FULL} on their own connections, the granted level on a
     * shared one, and null on a folder they may only browse through. Lets a client gate its
     * actions without knowing how scopes are matched.
     */
    private SharePermission permission;

    /**
     * What the caller may do with the history here: {@code PURGE} on their own connections, what
     * the share's History allows on a shared one, {@code NONE} without it. Set on listing rows only.
     */
    @JsonInclude(JsonInclude.Include.NON_NULL)
    private HistoryAccess history;

    public S3ObjectBrief(String bucket, String key, Long size, Date lastModified) {
        this(bucket, key, size, lastModified, null, null);
    }

    public S3ObjectBrief(String bucket, String key, Long size, Date lastModified, SharePermission permission) {
        this(bucket, key, size, lastModified, permission, null);
    }
}
