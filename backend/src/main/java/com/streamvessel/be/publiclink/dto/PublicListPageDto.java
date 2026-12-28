package com.streamvessel.be.publiclink.dto;

import java.util.List;

public record PublicListPageDto(List<PublicItemDto> items, String nextContinuationToken) {}
