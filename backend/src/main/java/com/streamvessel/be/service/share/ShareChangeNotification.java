package com.streamvessel.be.service.share;

import com.streamvessel.be.repository.entity.SharePermission;
import java.util.UUID;

/**
 * Everything an access-changed mail needs, captured the same way {@link ShareNotification} is: on
 * the request thread, while the entities are still managed.
 *
 * <p>{@code scope} is null exactly when the pair's access to the connection is gone entirely — the
 * mail then names {@code connectionName} instead. Otherwise it is the touched share's own scope
 * (rendered the same way an invitation names one), and {@code newPermission} is what the pair now
 * holds there — null when that scope itself now grants nothing, even though another scope elsewhere
 * still does.
 *
 * <p>{@code narrowerScopeSurvives} is true when some other scope the pair holds sits strictly
 * inside the touched one, was not itself touched by this change, and grants more there than
 * {@code newPermission} — the case a point comparison at the touched path alone cannot see, since a
 * descendant scope never "covers" its ancestor's own key. Revoking {@code s3://bucket/projects/}
 * while {@code s3://bucket/projects/alpha/} is separately shared is the shape: the recipient loses
 * nothing at {@code projects/alpha/}, so a mail that only names {@code projects/} must not read as a
 * loss of everything under it. A descendant that grants no more than {@code newPermission} already
 * leaves nothing beyond it, so it does not flag survival.
 */
public record ShareChangeNotification(
        UUID recipientRowId,
        String recipientEmail,
        String ownerEmail,
        String connectionName,
        String scope,
        SharePermission newPermission,
        boolean narrowerScopeSurvives) {}
