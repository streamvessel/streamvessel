package com.streamvessel.be.service.account;

import com.streamvessel.be.repository.entity.S3ConnectionEntity;
import com.streamvessel.be.service.CorsOutcome;
import java.util.List;

/** The persisted connection and the per-bucket CORS outcome of saving it, empty when CORS was not
 *  configured. */
public record SavedConnection(S3ConnectionEntity connection, List<CorsOutcome> corsOutcomes) {}
