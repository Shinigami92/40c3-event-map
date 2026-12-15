-- The last day (not time) an identity signed in, so identities nobody uses any more can be
-- deleted (SPEC.md §14). Existing identities count as active today.
ALTER TABLE identities ADD COLUMN last_active_on date NOT NULL DEFAULT current_date;
