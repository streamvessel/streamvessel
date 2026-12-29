package com.streamvessel.be.controller.dto;

import com.streamvessel.be.service.storage.ObjectVersionPage;
import com.streamvessel.be.service.storage.StorageGateway;
import java.util.List;

/**
 * One page of history, newest first. Pass both next-markers back as {@code keyMarker} and
 * {@code versionIdMarker} for the next page; both are null on the last page.
 *
 * @param folders the folders one level down, when the listing was asked with a delimiter
 */
public record ObjectVersionPageDto(
        List<ObjectVersionDto> versions, List<String> folders, String nextKeyMarker, String nextVersionIdMarker) {

    public static ObjectVersionPageDto of(ObjectVersionPage page, StorageGateway gw, String bucket) {
        return new ObjectVersionPageDto(
                page.versions().stream()
                        .map(entry -> ObjectVersionDto.of(entry, gw, bucket))
                        .toList(),
                page.commonPrefixes(),
                page.nextKeyMarker(),
                page.nextVersionIdMarker());
    }
}
