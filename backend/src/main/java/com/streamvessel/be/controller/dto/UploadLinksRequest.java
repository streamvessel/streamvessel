package com.streamvessel.be.controller.dto;

import java.util.List;
import lombok.Data;

/** The keys to sign upload links for, all in the bucket the query names. */
@Data
public class UploadLinksRequest {
    private List<String> keys;
}
