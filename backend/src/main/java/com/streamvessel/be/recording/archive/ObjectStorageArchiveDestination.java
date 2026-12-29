package com.streamvessel.be.recording.archive;

import com.streamvessel.be.service.storage.MultipartPart;
import com.streamvessel.be.service.storage.ObjectAttributes;
import com.streamvessel.be.service.storage.ObjectMeta;
import com.streamvessel.be.service.storage.StorageException;
import com.streamvessel.be.service.storage.StorageGateway;
import com.streamvessel.be.service.storage.UploadedPart;
import java.io.InputStream;
import java.util.List;
import java.util.Optional;
import java.util.OptionalLong;

/** One bucket of an S3 connection, or container of an Azure one, through the same scoped gateway every request uses. */
class ObjectStorageArchiveDestination implements ArchiveDestination {

    private final StorageGateway gateway;
    private final String bucket;

    ObjectStorageArchiveDestination(StorageGateway gateway, String bucket) {
        this.gateway = gateway;
        this.bucket = bucket;
    }

    @Override
    public void put(String key, InputStream content, long length, String contentType) {
        gateway.putObject(bucket, key, content, ObjectAttributes.ofContentType(contentType), length);
    }

    @Override
    public OptionalLong sizeOf(String key) {
        try {
            ObjectMeta meta = gateway.getObjectMetadata(bucket, key);
            Long length = meta.contentLength();
            return length == null ? OptionalLong.empty() : OptionalLong.of(length);
        } catch (StorageException e) {
            if (e.getStatusCode() == 404) {
                return OptionalLong.empty();
            }
            throw e;
        }
    }

    @Override
    public void delete(String key) {
        gateway.deleteObject(bucket, key);
    }

    @Override
    public String startUpload(String key, String contentType) {
        return gateway.createMultipartUpload(bucket, key, ObjectAttributes.ofContentType(contentType));
    }

    @Override
    public Optional<List<UploadedPart>> uploadedParts(String key, String uploadId) {
        try {
            return Optional.of(gateway.listParts(bucket, key, uploadId));
        } catch (StorageException e) {
            if (e.isNoSuchUpload()) {
                return Optional.empty();
            }
            throw e;
        }
    }

    @Override
    public String uploadPart(String key, String uploadId, int partNumber, byte[] bytes) {
        return gateway.uploadPart(bucket, key, uploadId, partNumber, bytes);
    }

    @Override
    public void completeUpload(String key, String uploadId, List<MultipartPart> parts) {
        gateway.completeMultipartUpload(bucket, key, uploadId, parts);
    }

    @Override
    public void abortUpload(String key, String uploadId) {
        try {
            gateway.abortMultipartUpload(bucket, key, uploadId);
        } catch (StorageException e) {
            if (!e.isNoSuchUpload()) {
                throw e;
            }
        }
    }
}
