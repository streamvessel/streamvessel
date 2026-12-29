package com.streamvessel.be.service.storage;

import com.streamvessel.be.repository.entity.SharePermission;
import java.util.EnumSet;
import java.util.Set;

/**
 * What can happen to a file. A caller's token permissions and a share's level both turn into a set
 * of these, so composing the two is a set intersection. See the MCP design note, File permissions.
 */
public enum FileOperation {
    /** Names, sizes and dates; search by name; total a folder. */
    LIST,
    /** Content, metadata and download links. */
    OPEN,
    /** Create a file whose name is free, and discard one's own unfinished upload. */
    WRITE,
    /** Overwrite an existing file, or edit its metadata. */
    REPLACE,
    DELETE,
    /** See a file's old versions: list them, read one, copy one. A share holds it when its History allows. */
    HISTORY,
    /**
     * Permanently delete one version or delete marker. A Full share holds it only with the purge choice. Purging
     * a key's newest entry also needs what that does to the file: see {@link NewestEntryGuard}.
     */
    PURGE;

    /** Every operation: what a caller with no restriction of its own holds. */
    public static Set<FileOperation> all() {
        return EnumSet.allOf(FileOperation.class);
    }

    /** What a file's current object allows: every operation but its history and purge, which a share or key holds only by choice. */
    public static Set<FileOperation> onCurrentFile() {
        return EnumSet.of(LIST, OPEN, WRITE, REPLACE, DELETE);
    }

    /** What a share level allows, or nothing for a path no scope covers. */
    public static Set<FileOperation> allowedBy(SharePermission level) {
        if (level == null) {
            return EnumSet.noneOf(FileOperation.class);
        }
        return switch (level) {
            case READ -> EnumSet.of(LIST, OPEN);
            case WRITE -> EnumSet.of(LIST, OPEN, WRITE, REPLACE);
            case FULL -> onCurrentFile();
            case WRITE_ONLY -> EnumSet.of(WRITE);
        };
    }
}
