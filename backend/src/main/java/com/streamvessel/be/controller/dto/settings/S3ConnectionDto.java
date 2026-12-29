package com.streamvessel.be.controller.dto.settings;

import com.fasterxml.jackson.annotation.JsonInclude;
import com.fasterxml.jackson.annotation.JsonProperty;
import com.streamvessel.be.repository.entity.ConnectionShareEntity;
import com.streamvessel.be.repository.entity.Connector;
import com.streamvessel.be.repository.entity.CredentialMode;
import com.streamvessel.be.repository.entity.HistoryAccess;
import com.streamvessel.be.repository.entity.S3ConnectionEntity;
import com.streamvessel.be.repository.entity.SharePermission;
import com.streamvessel.be.service.account.ConnectionGrant;
import com.streamvessel.be.service.share.Grant;
import com.streamvessel.be.service.share.SharedConnection;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Pattern;
import jakarta.validation.constraints.Size;
import java.util.List;
import java.util.UUID;
import lombok.Data;
import lombok.ToString;

@Data
public class S3ConnectionDto {

    /** STS's external-ID rule, or empty to clear. Checked here: STS would report it as a bad ARN. */
    private static final String STS_EXTERNAL_ID = "|[\\w+=,.@:/-]{2,1224}";

    /** What a response shows for a stored secret key, the same whatever the key. */
    public static final String SECRET_KEY_MASK = "********";

    private UUID connectionId;

    /**
     * Always sent, and defaulted rather than left null: a client written before this field existed
     * sends none, and reads an absent one as {@code s3}. Only an S3 connection carries an access
     * key and an endpoint, which is why neither is required here any more — which fields a
     * connector needs is decided in {@code S3ConnectionService}, where the connector is known.
     */
    private Connector connector = Connector.S3;

    /**
     * The access key ID. In a response, only the owner's own connection carries it, as typed, so
     * the edit form can show it; a share recipient gets none.
     */
    private String accessKey;

    /**
     * Written only, in a request. A response carries {@link #SECRET_KEY_MASK} to the owner when a
     * secret is stored and nothing to anyone else: never the key, its ciphertext or its length.
     */
    @ToString.Exclude
    private String secretKey;

    private String serviceEndpoint;

    @NotNull
    private String connectionName;

    /** The login the connection belongs to, where the connector has one. */
    @JsonInclude(JsonInclude.Include.NON_NULL)
    private String account;

    private boolean newSecretKey;
    private boolean corsAllowed;

    /**
     * {@code bucket/prefix/} the caller browses from, when the connection resolves to a single
     * root. The web app already parses this to root its explorer at a folder, so a prefix-scoped
     * share needs no new client concept.
     *
     * <p>Writable on an owned connection, where it is the scope the owner restricts their own
     * connection to; on a shared one it is derived from the grant and any value sent is ignored,
     * since a recipient never reaches an update path on someone else's connection. Omitting it on
     * an update keeps the stored scope; sending it empty removes it. Length is checked once
     * normalised, in {@code S3ConnectionService}, because normalising can add a character.
     */
    @JsonInclude(JsonInclude.Include.NON_NULL)
    private String bucketPath;

    /**
     * The signing region the user chose, a plain region name such as {@code eu-cz-1}. Like
     * {@link #bucketPath}, omitting it on an update keeps the stored one and sending it blank
     * removes it.
     */
    @JsonInclude(JsonInclude.Include.NON_NULL)
    private String region;

    /** The assume-role fields: absent keeps the stored value, empty clears it, as for {@link #bucketPath}. */
    @JsonInclude(JsonInclude.Include.NON_NULL)
    private Boolean assumeRole;

    @JsonInclude(JsonInclude.Include.NON_NULL)
    @Size(max = 2048)
    private String roleArn;

    @JsonInclude(JsonInclude.Include.NON_NULL)
    @Size(max = 255)
    private String stsEndpoint;

    @JsonInclude(JsonInclude.Include.NON_NULL)
    @Pattern(regexp = STS_EXTERNAL_ID)
    private String externalId;

    /** Read-only. Absent for a share recipient. */
    @JsonProperty(access = JsonProperty.Access.READ_ONLY)
    @JsonInclude(JsonInclude.Include.NON_NULL)
    private CredentialMode credentialMode;

    // Response-only, and omitted when null: the DTO doubles as the create/update body, these are
    // never caller input, and leaving them out keeps an owned connection's JSON as it was before
    // sharing existed apart from `owned`.
    @JsonProperty(access = JsonProperty.Access.READ_ONLY)
    private boolean owned = true;

    @JsonProperty(access = JsonProperty.Access.READ_ONLY)
    @JsonInclude(JsonInclude.Include.NON_NULL)
    private String ownerEmail;
    /** Highest level held anywhere on the connection — a list-row badge, {@code FULL} for an owner
     *  so it means the same thing as {@code S3ObjectBrief.permission}. Per-path access comes back
     *  on the listing rows, not from reading {@link #scopes}. */
    @JsonProperty(access = JsonProperty.Access.READ_ONLY)
    @JsonInclude(JsonInclude.Include.NON_NULL)
    private SharePermission permission;
    /** The most history held anywhere on the connection, a badge like {@link #permission}; absent for an owner. */
    @JsonProperty(access = JsonProperty.Access.READ_ONLY)
    @JsonInclude(JsonInclude.Include.NON_NULL)
    private HistoryAccess history;
    /** The scopes the caller was granted, for display. Never the basis of an access decision. */
    @JsonProperty(access = JsonProperty.Access.READ_ONLY)
    @JsonInclude(JsonInclude.Include.NON_NULL)
    private List<SharedScopeDto> scopes;

    /** How an OAuth connector's tokens were granted ({@code personal}/{@code company} on Zoom). */
    @JsonProperty(access = JsonProperty.Access.READ_ONLY)
    @JsonInclude(JsonInclude.Include.NON_NULL)
    private String grantKind;

    /** {@code active}, or {@code revoked} until the user signs in to the provider again. */
    @JsonProperty(access = JsonProperty.Access.READ_ONLY)
    @JsonInclude(JsonInclude.Include.NON_NULL)
    private String grantStatus;

    /** Stamps the grant, when there is one. */
    public S3ConnectionDto withGrant(ConnectionGrant grant) {
        if (grant != null) {
            setGrantKind(grant.kind());
            setGrantStatus(grant.status());
        }
        return this;
    }

    public static S3ConnectionDto fromEntityToDto(S3ConnectionEntity s3Connection) {
        S3ConnectionDto s3ConnectionDto = new S3ConnectionDto();
        s3ConnectionDto.setConnectionId(s3Connection.getId());
        s3ConnectionDto.setConnector(Connector.orDefault(s3Connection.getConnector()));
        s3ConnectionDto.setAccessKey(s3Connection.getAccessKey());
        s3ConnectionDto.setSecretKey(mask(s3Connection.getSecretKey()));
        s3ConnectionDto.setServiceEndpoint(s3Connection.getServiceEndpoint());
        s3ConnectionDto.setAccount(s3Connection.getAccount());
        s3ConnectionDto.setConnectionName(s3Connection.getConnectionName());
        s3ConnectionDto.setCorsAllowed(s3Connection.isCorsAllowed());
        s3ConnectionDto.setCredentialMode(s3Connection.getCredentialMode());
        s3ConnectionDto.setBucketPath(s3Connection.getBucketPath());
        s3ConnectionDto.setRegion(s3Connection.getRegion());
        s3ConnectionDto.setAssumeRole(s3Connection.isAssumeRole());
        s3ConnectionDto.setRoleArn(s3Connection.getRoleArn());
        s3ConnectionDto.setStsEndpoint(s3Connection.getStsEndpoint());
        s3ConnectionDto.setExternalId(s3Connection.getExternalId());
        s3ConnectionDto.setPermission(SharePermission.FULL);
        return s3ConnectionDto;
    }

    /** Nothing to mask where nothing is stored: a connector with no credentials has no secret. */
    private static String mask(String storedSecretKey) {
        return storedSecretKey == null ? null : SECRET_KEY_MASK;
    }

    /**
     * A recipient drives the connection through server-signed requests, so the credential fields
     * come back null rather than masked — there is no value here they could ever supply. Only a
     * client that asked for shared connections sees this shape.
     */
    public static S3ConnectionDto fromSharedConnection(SharedConnection shared) {
        S3ConnectionEntity connection = shared.connection();
        List<ConnectionShareEntity> shares = shared.shares();
        Grant grant = shared.grant();
        S3ConnectionDto dto = new S3ConnectionDto();
        dto.setConnectionId(connection.getId());
        dto.setConnector(Connector.orDefault(connection.getConnector()));
        // Azure's endpoint names the owner's account, so it is withheld like the access key.
        if (connection.getConnector() != Connector.AZURE) {
            dto.setServiceEndpoint(connection.getServiceEndpoint());
        }
        dto.setConnectionName(connection.getConnectionName());
        // Reported, not withheld: a recipient's browser talks to S3 directly too, so whether the
        // owner configured bucket CORS decides whether their uploads work. They still cannot
        // change it — every write path on the connection 404s for them.
        dto.setCorsAllowed(connection.isCorsAllowed());
        dto.setBucketPath(grant.bucketPath().orElse(null));
        dto.setOwned(false);
        dto.setOwnerEmail(shared.ownerEmail());
        // From the grant, not the rows: the grant is narrowed to what the connection reaches, and
        // a level read off a row the narrowing dropped badges actions that every request refuses.
        dto.setPermission(grant.highestPermission());
        dto.setHistory(grant.highestHistory());
        dto.setScopes(shares.stream().map(SharedScopeDto::fromEntity).toList());
        // The assume-role fields stay absent: how the owner authenticates is theirs.
        return dto;
    }
}
