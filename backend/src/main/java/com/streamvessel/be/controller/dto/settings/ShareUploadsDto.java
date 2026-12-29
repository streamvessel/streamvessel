package com.streamvessel.be.controller.dto.settings;

import com.streamvessel.be.service.share.upload.ShareUpload;
import com.streamvessel.be.service.share.upload.ShareUploadService.ShareUploads;
import java.time.Instant;
import java.util.List;

/**
 * What an Upload only person sent through one share, as its owner reads it: when the newest file
 * arrived (null when none has) and the newest files, at most {@code ShareUploadService.MAX_FILES_LISTED}.
 */
public record ShareUploadsDto(Instant lastUploadAt, List<UploadedFile> files) {

    /** One file: where it landed, its size (null when the storage reported none) and when it arrived. */
    public record UploadedFile(String bucket, String key, Long size, Instant uploadedAt) {

        static UploadedFile of(ShareUpload upload) {
            return new UploadedFile(
                    upload.getBucket(), upload.getObjectKey(), upload.getSize(), upload.getUploadedAt());
        }
    }

    public static ShareUploadsDto of(ShareUploads uploads) {
        return new ShareUploadsDto(
                uploads.lastUploadAt(),
                uploads.files().stream().map(UploadedFile::of).toList());
    }
}
