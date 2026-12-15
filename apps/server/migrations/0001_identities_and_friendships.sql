-- SPEC.md §14: only the metadata the application needs. No names, contact data, private
-- keys, positions or location history. Sessions, invitations, presence and held positions
-- live in the server's memory only.

CREATE TABLE identities (
    id uuid PRIMARY KEY,
    -- Public keys (docs/CRYPTOGRAPHY.md, "Public identity bundle"): Ed25519 and X25519.
    signing_key bytea NOT NULL CHECK (octet_length(signing_key) = 32),
    encryption_key bytea NOT NULL CHECK (octet_length(encryption_key) = 32),
    key_version smallint NOT NULL DEFAULT 1,
    -- The global sharing switch (SPEC.md §11).
    sharing boolean NOT NULL DEFAULT true,
    created_at timestamptz NOT NULL DEFAULT now()
);

-- One row per unordered pair, smaller ID first. Each side's key verification and
-- permissions (SPEC.md §11) are columns of the row, so ending a friendship deletes them
-- together.
CREATE TABLE friendships (
    identity_a uuid NOT NULL REFERENCES identities (id) ON DELETE CASCADE,
    identity_b uuid NOT NULL REFERENCES identities (id) ON DELETE CASCADE,
    a_verified_b boolean NOT NULL,
    b_verified_a boolean NOT NULL,
    -- What a allows for b.
    a_shares boolean NOT NULL,
    a_views boolean NOT NULL,
    a_only_while_active boolean NOT NULL,
    a_precision text NOT NULL CHECK (a_precision IN ('precise', 'approximate')),
    -- What b allows for a.
    b_shares boolean NOT NULL,
    b_views boolean NOT NULL,
    b_only_while_active boolean NOT NULL,
    b_precision text NOT NULL CHECK (b_precision IN ('precise', 'approximate')),
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (identity_a, identity_b),
    CHECK (identity_a < identity_b)
);

CREATE INDEX friendships_identity_b ON friendships (identity_b);
