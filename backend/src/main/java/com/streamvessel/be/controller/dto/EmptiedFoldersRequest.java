package com.streamvessel.be.controller.dto;

import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Size;
import java.util.List;

/** The folders the files of a move left, each ending in {@code /}. */
public record EmptiedFoldersRequest(
        @NotNull @Size(max = 1000) List<@NotNull String> folders) {}
