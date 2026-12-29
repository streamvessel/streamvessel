package com.streamvessel.be.repository.entity;

import com.streamvessel.be.util.BucketPath;
import jakarta.persistence.*;
import java.util.UUID;
import lombok.Getter;
import lombok.Setter;
import org.hibernate.annotations.JdbcTypeCode;
import org.hibernate.type.SqlTypes;

@Entity
@Table(name = "s3_connections")
@Getter
@Setter
public class S3ConnectionEntity {
    @Id
    @Column(nullable = false, updatable = false)
    @GeneratedValue(strategy = GenerationType.UUID)
    private UUID id;

    @Column(nullable = false)
    private Long userId;

    /** Null on a connector that has no access key of its own. */
    @Column
    private String accessKey;

    @Column(length = 4096)
    private String secretKey;

    @Column()
    private String salt;

    @Column
    private String serviceEndpoint;

    @Column
    private String connectionName;

    /** The login this connection belongs to, where the connector has one. Null on an S3 row. */
    @Column
    private String account;

    @Convert(converter = ConnectorConverter.class)
    @Column(nullable = false, length = 16)
    private Connector connector = Connector.S3;

    /** {@code bucket/prefix/} this connection is restricted to; null/blank means unrestricted. */
    @Column(length = BucketPath.MAX_LENGTH)
    private String bucketPath;

    @Column(columnDefinition = "boolean default true")
    private boolean corsAllowed;

    @Convert(converter = CredentialModeConverter.class)
    @Column(nullable = false, length = 16)
    private CredentialMode credentialMode = CredentialMode.STORED_KEY;

    /** The identity provider a federated connection trades the user's token with; null otherwise. */
    @Column(length = 512)
    private String identityIssuer;

    @Column(nullable = false, columnDefinition = "boolean default false")
    private boolean assumeRole;

    @Column(length = 2048)
    private String roleArn;

    @Column(length = 1224)
    private String externalId;

    /** Null: the storage endpoint off AWS, AWS STS in us-east-1 on AWS. */
    @Column
    private String stsEndpoint;

    /** The signing region the user chose; null leaves it to the endpoint and the learned hints. */
    @Column(length = 32)
    private String region;

    /**
     * The signing regions this connection's buckets were found to need; see V031. Read-only here:
     * only {@code S3ConnectionRepository}'s jsonb merges write it, so saving the entity can never
     * put back a stale copy over a region learned meanwhile.
     */
    @JdbcTypeCode(SqlTypes.JSON)
    @Column(insertable = false, updatable = false)
    private String regionHints;

    /** Its keys are traded for the user, never stored, and the user cannot edit or delete it. */
    public boolean isFederated() {
        return credentialMode == CredentialMode.FEDERATED;
    }
}
