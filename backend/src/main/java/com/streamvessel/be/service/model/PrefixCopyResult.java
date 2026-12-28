package com.streamvessel.be.service.model;

import com.streamvessel.be.service.storage.DeleteFailure;
import java.util.List;

/**
 * What one prefix-wide copy or move did.
 *
 * @param copied    objects whose copy landed at the destination
 * @param undeleted on a move, sources the provider refused to remove after their copy landed. Those
 *                  objects now exist in both places — not lost, but the move is half done for them.
 *                  Always empty for a copy.
 * @param truncated the ceiling was reached and objects under the prefix were never looked at
 */
public record PrefixCopyResult(int copied, List<DeleteFailure> undeleted, boolean truncated) {}
