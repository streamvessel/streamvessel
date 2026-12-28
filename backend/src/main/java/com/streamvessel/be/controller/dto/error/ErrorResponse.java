package com.streamvessel.be.controller.dto.error;

import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import lombok.Getter;
import lombok.Setter;

@Getter
@Setter
public class ErrorResponse {
    private Integer httpStatus;
    private String exception;
    private String message;
    /** Set only where the failure is about one storage connection; null on every other error. */
    private UUID connectionId;
    /** Set only on a {@code WrongRegion} refusal; null on every other error. */
    private RegionMismatchDto regionMismatch;
    /** Set when the storage provider answered with an error; null on every other error. */
    private ProviderErrorDto provider;

    private List<FieldError> fieldErrors = new ArrayList<>();
}
