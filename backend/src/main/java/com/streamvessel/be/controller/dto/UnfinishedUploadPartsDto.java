package com.streamvessel.be.controller.dto;

/** What one open upload holds so far: the parts that have landed and their bytes. */
public record UnfinishedUploadPartsDto(int partCount, long bytes) {}
