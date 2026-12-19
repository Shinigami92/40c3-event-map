-- Revoked identities (docs/CRYPTOGRAPHY.md, "Revoking an identity"): their IDs are never
-- registered again, and friends get the signature to check against the key they pinned.
-- The signature alone names nobody: a dump can only confirm an ID and keys that are
-- already known.
--
-- Rolling back: an older relay ignores this table, so nobody can revoke and friends get no
-- notices. It still refuses a revoked ID through the identity's deletion tombstone, unless
-- that tombstone was written before this version: then it takes the ID back with its own
-- signing key. Do not run one for long (docs/RUNBOOK.md, "Rollback").
CREATE TABLE revoked_identities (
    -- SHA-256("event-map/revoked-id/v1" 0x00 || id)
    id_hash bytea PRIMARY KEY CHECK (length(id_hash) = 32),
    -- Ed25519 signature by the identity over "event-map/revoke/v1" 0x00 || identity bundle
    signature bytea NOT NULL CHECK (length(signature) = 64)
);
