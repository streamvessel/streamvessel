package com.streamvessel.be.controller.dto;

import java.util.List;

/**
 * What an undelete did, per file.
 *
 * @param restored brought back: every delete marker above the newest version was removed
 * @param nothingToRestore deleted, but no version is left under the markers (a lifecycle rule
 *     removed them), so nothing was changed
 * @param notDeleted the file exists now, written again since it was deleted, so nothing was changed
 * @param archived the newest version is in an archive tier, which cannot be copied back, so nothing
 *     was changed
 * @param nextKeyMarker with a prefix, where the next call starts; null when the prefix is done
 */
public record UndeleteResultDto(
        List<String> restored,
        List<String> nothingToRestore,
        List<String> notDeleted,
        List<String> archived,
        String nextKeyMarker) {}
