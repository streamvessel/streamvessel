package com.streamvessel.be.service.model;

import com.streamvessel.be.repository.entity.SharePermission;
import com.streamvessel.be.service.storage.ObjectMeta;
import java.time.Instant;

/**
 * What one key names in a bucket: an object, a folder (a prefix other keys sit under, written
 * without its slash), or nothing. {@code metadata} is the object's HEAD, null for a folder or
 * nothing. {@code permission} is the caller's level there, the one a listing of the key's folder
 * stamps on its row, and for nothing there the level that would hold for a key written there;
 * null means browse-only.
 */
public record StorageItem(boolean exists, boolean folder, ObjectMeta metadata, SharePermission permission) {

    public static StorageItem object(ObjectMeta metadata, SharePermission permission) {
        return new StorageItem(true, false, metadata, permission);
    }

    public static StorageItem folder(SharePermission permission) {
        return new StorageItem(true, true, null, permission);
    }

    public static StorageItem missing(SharePermission permission) {
        return new StorageItem(false, false, null, permission);
    }

    public Long size() {
        return metadata == null ? null : metadata.contentLength();
    }

    public String etag() {
        return metadata == null ? null : metadata.eTag();
    }

    public Instant lastModified() {
        return metadata == null ? null : metadata.lastModified();
    }

    public String contentType() {
        return metadata == null ? null : metadata.contentType();
    }
}
