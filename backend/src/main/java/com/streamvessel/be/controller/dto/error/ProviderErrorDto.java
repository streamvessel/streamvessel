package com.streamvessel.be.controller.dto.error;

import com.streamvessel.be.service.storage.ProviderError;

/** What the storage provider answered, shown to the user when no clearer explanation is known. */
public record ProviderErrorDto(int status, String message) {

    public static ProviderErrorDto from(ProviderError error) {
        return error == null ? null : new ProviderErrorDto(error.status(), error.message());
    }
}
