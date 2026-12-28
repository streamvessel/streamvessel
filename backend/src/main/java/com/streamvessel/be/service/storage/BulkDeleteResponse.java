package com.streamvessel.be.service.storage;

import java.util.List;

/** Keys exactly as the backend named them, which need not match the keys sent. */
public record BulkDeleteResponse(List<String> deletedKeys, List<DeleteFailure> refused) {}
