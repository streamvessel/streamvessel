package com.streamvessel.be.controller.dto;

import java.util.List;

/**
 * One presigned {@code UploadPart} URL per part number asked for, in the order asked; each lasts
 * {@code expiresInMinutes} from signing. Ask again for a part whose URL expired.
 */
public record PresignedPartsDto(List<PresignedPartDto> parts, int expiresInMinutes) {}
