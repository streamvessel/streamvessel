package com.streamvessel.be.mcp.dto;

/**
 * Outcome of start_multipart_upload — the handle every later step needs.
 *
 * @param uploadId        identifies this upload to the provider. Nothing exists at the key until
 *                        complete_multipart_upload runs, and the parts are billed until then.
 * @param minimumPartBytes S3's floor for every part except the last. A smaller part is refused at
 *                        completion, after all of them have been uploaded.
 * @param maxParts        the most parts one upload may have. With the minimum part size this is
 *                        what caps the whole upload, so both numbers together decide how the file
 *                        is split.
 * @param maxPartsPerCall how many part URLs one presign_upload_parts call will hand back.
 * @param note            plain-language summary the model should relay verbatim.
 */
public record McpMultipartUpload(
        String uploadId, long minimumPartBytes, int maxParts, int maxPartsPerCall, String note) {}
