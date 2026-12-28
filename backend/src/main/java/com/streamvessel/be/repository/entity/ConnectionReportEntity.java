package com.streamvessel.be.repository.entity;

import jakarta.persistence.*;
import java.time.Instant;
import java.util.UUID;
import lombok.Getter;
import lombok.Setter;
import org.hibernate.annotations.JdbcTypeCode;
import org.hibernate.type.SqlTypes;

/** One connection-failure report from the extension. The payload is stored whole and opaque. */
@Entity
@Table(name = "connection_reports")
@Getter
@Setter
public class ConnectionReportEntity {

    @Id
    @Column(nullable = false, updatable = false)
    @GeneratedValue(strategy = GenerationType.IDENTITY)
    private Long id;

    @Column(name = "report_id", nullable = false, updatable = false)
    private UUID reportId;

    @Column(name = "schema_version", nullable = false)
    private Integer schemaVersion;

    @Column(name = "contact_email", nullable = false)
    private String contactEmail;

    @Column(name = "client_ip", nullable = false, length = 45)
    private String clientIp;

    /**
     * No columnDefinition: SqlTypes.JSON resolves to jsonb on PostgreSQL and to H2's own JSON type
     * in the unit tier, where ddl-auto generates this table. A literal "jsonb" here would emit DDL
     * H2 cannot parse.
     */
    @JdbcTypeCode(SqlTypes.JSON)
    @Column(nullable = false)
    private String payload;

    @Column(name = "created_at", nullable = false)
    private Instant createdAt;
}
