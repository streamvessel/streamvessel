package com.streamvessel.be.repository.entity;

import jakarta.persistence.*;
import lombok.Getter;
import lombok.Setter;

@Entity
@Table(name = "users")
@Getter
@Setter
public class User {
    @Id
    @Column(nullable = false, updatable = false)
    @GeneratedValue(strategy = GenerationType.IDENTITY)
    private Long id;

    /** Null for an account created by an identity provider's sign-in. */
    @Column(unique = true)
    private String email;

    @Column
    private String firstName;

    @Column
    private String lastName;

    @Column(nullable = false, columnDefinition = "boolean default false")
    Boolean acceptedTermsOfService;
    /** Whether this account's MCP tool calls are written to {@code audit_log}. On by default. */
    @Column(nullable = false, columnDefinition = "boolean default true")
    private Boolean auditLogEnabled = true;
}
