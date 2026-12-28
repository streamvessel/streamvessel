-- Zoom archive items recorded the listing alias 'me' as their Zoom user: every item of a personal
-- connection, and those of a company rule that named 'me'. On either, 'me' is the user who connected,
-- so give them the Zoom user id stored with the connection's grant. Webex items keep 'me': its source
-- reads that alias back as "the connecting user".
UPDATE archive_items AS item
SET zoom_user_id = token.external_user_id
FROM archive_rules AS r
JOIN oauth_connection_tokens AS token ON token.connection_id = r.source_connection_id
WHERE item.rule_id = r.id
  AND item.zoom_user_id = 'me'
  AND token.provider = 'zoom'
  AND token.external_user_id IS NOT NULL;
