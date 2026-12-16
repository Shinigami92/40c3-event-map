-- Deleted identities, so that nobody else can register a known ID again with other keys
-- (docs/CRYPTOGRAPHY.md, "Registration (first time)"). Only hashes: a dump does not list deleted IDs,
-- it can only confirm one that is already known.
CREATE TABLE deleted_identities (
    -- SHA-256("event-map/tombstone-id/v1" 0x00 || id)
    id_hash bytea PRIMARY KEY CHECK (length(id_hash) = 32),
    -- SHA-256("event-map/tombstone-key/v1" 0x00 || id || signing key)
    key_hash bytea NOT NULL CHECK (length(key_hash) = 32)
);
