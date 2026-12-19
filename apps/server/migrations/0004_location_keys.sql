-- Location-key certificates (docs/CRYPTOGRAPHY.md, "Location keys"): the short-lived public
-- X25519 keys that friends encrypt positions to, each signed by its identity's signing key.
-- Public data only: the private keys never leave the devices. Expired rows are deleted by
-- the server; all of an identity's rows go with the identity.
--
-- Rollback (docs/RUNBOOK.md): server versions from before this migration work with the table
-- in place, since they do not read it and deleting an identity cascades. Start them with
-- RUN_MIGRATIONS=false.
CREATE TABLE location_keys (
    identity_id uuid NOT NULL REFERENCES identities (id) ON DELETE CASCADE,
    key_id uuid NOT NULL,
    -- Senders stop using the key at this time (ms since epoch).
    not_after bigint NOT NULL,
    public_key bytea NOT NULL CHECK (octet_length(public_key) = 32),
    -- Ed25519 signature of the identity over the certificate.
    signature bytea NOT NULL CHECK (octet_length(signature) = 64),
    PRIMARY KEY (identity_id, key_id)
);
