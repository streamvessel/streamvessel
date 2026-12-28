package com.streamvessel.be.transfer;

/**
 * One row of {@link TransferJobRepository#findSummaries}. A type of its own because Spring Data fills
 * an interface from a query's columns only when the entity does not implement that interface, and
 * {@link TransferJob} implements {@link TransferJobSummary}.
 */
interface ListedTransferJob extends TransferJobSummary {}
