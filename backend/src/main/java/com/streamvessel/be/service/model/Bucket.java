package com.streamvessel.be.service.model;

import com.streamvessel.be.service.CorsStatus;
import java.util.Date;
import lombok.Builder;
import lombok.Data;

@Builder
@Data
public class Bucket {
    private String name;
    private Date creationDate;
    /** Kept for backward compatibility: true when the browser can reach the bucket (configured or provider allows all). */
    private boolean cors;
    /** Richer per-bucket CORS state; {@code corsError} carries the reason when {@link CorsStatus#FAILED}. */
    private CorsStatus corsStatus;

    private String corsError;
}
