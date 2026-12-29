package com.streamvessel.be.controller.dto;

import java.util.List;

/** @param kept the folders that are still there: something is in them, or the caller may not remove them */
public record EmptiedFoldersDto(List<String> kept) {}
