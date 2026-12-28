package com.streamvessel.be.controller.dto.settings;

import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Size;
import lombok.Data;

@Data
public class AccountDto {
    private Long id;

    @NotNull
    @Size(max = 255)
    private String email;

    private String firstName;
    private String lastName;
    private Boolean acceptedTermsOfService;
}
