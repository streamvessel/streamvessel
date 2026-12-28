package com.streamvessel.be.service.storage;

import java.util.Date;

public record MultipartUploadSummary(String key, String uploadId, Date initiatedAt) {}
