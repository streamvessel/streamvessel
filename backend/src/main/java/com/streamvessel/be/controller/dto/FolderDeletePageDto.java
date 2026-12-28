package com.streamvessel.be.controller.dto;

import java.util.List;

/**
 * {@code deletedKeys} are gone, in listing order; {@code refused} keys still exist; {@code nextContinuationToken} is
 * null once the folder has been walked to the end.
 */
public record FolderDeletePageDto(
        int deleted, List<String> deletedKeys, List<RefusedKey> refused, String nextContinuationToken) {

    public record RefusedKey(String key, String code) {}
}
