//! Open invitations (SPEC.md §10, docs/CRYPTOGRAPHY.md "Friend connections"), indexed by
//! token hash, short code and participant, so that no request scans all of them under the
//! hub's lock. Changes go through methods that keep the indexes in step.

use std::collections::{HashMap, HashSet};
use tokio::time::Instant;

use uuid::Uuid;

/// An invitation. Read through `Invitations::get`; changed only through `Invitations`.
pub(crate) struct Invitation {
    pub(crate) inviter: Uuid,
    /// SHA-256 of the token; the token itself is never stored.
    pub(crate) token_hash: [u8; 32],
    /// Short code (8 Crockford base32 characters), usable until redeemed.
    pub(crate) code: String,
    pub(crate) redeemer: Option<Uuid>,
    /// Who confirmed, and whether they verified the other's key (QR scan).
    pub(crate) confirmations: HashMap<Uuid, bool>,
    pub(crate) completed: bool,
    /// Before redemption: the end of redeemability. After: when the record is dropped.
    pub(crate) expires_at: Instant,
}

impl Invitation {
    pub(crate) fn new(
        inviter: Uuid,
        token_hash: [u8; 32],
        code: String,
        expires_at: Instant,
    ) -> Self {
        Self {
            inviter,
            token_hash,
            code,
            redeemer: None,
            confirmations: HashMap::new(),
            completed: false,
            expires_at,
        }
    }

    /// Redeemed, and not yet confirmed by both sides.
    fn pending(&self) -> bool {
        self.redeemer.is_some() && !self.completed
    }
}

#[derive(Default)]
pub(crate) struct Invitations {
    by_id: HashMap<Uuid, Invitation>,
    /// Unredeemed invitations only: a token or code names an invitation until it is used.
    by_token: HashMap<[u8; 32], Uuid>,
    by_code: HashMap<String, Uuid>,
    /// Inviter and redeemer → the invitations they take part in.
    by_identity: HashMap<Uuid, HashSet<Uuid>>,
}

impl Invitations {
    pub(crate) fn len(&self) -> usize {
        self.by_id.len()
    }

    pub(crate) fn get(&self, id: Uuid) -> Option<&Invitation> {
        self.by_id.get(&id)
    }

    /// Whether an unredeemed invitation has this code.
    pub(crate) fn code_taken(&self, code: &str) -> bool {
        self.by_code.contains_key(code)
    }

    /// The unredeemed invitation with this token hash or code (perhaps expired).
    pub(crate) fn by_token(&self, token_hash: &[u8; 32]) -> Option<Uuid> {
        self.by_token.get(token_hash).copied()
    }

    pub(crate) fn by_code(&self, code: &str) -> Option<Uuid> {
        self.by_code.get(code).copied()
    }

    /// Adds a new, unredeemed invitation. Its code must not be taken.
    pub(crate) fn insert(&mut self, id: Uuid, invitation: Invitation) {
        debug_assert!(invitation.redeemer.is_none() && !self.code_taken(&invitation.code));
        self.by_token.insert(invitation.token_hash, id);
        self.by_code.insert(invitation.code.clone(), id);
        self.by_identity
            .entry(invitation.inviter)
            .or_default()
            .insert(id);
        self.by_id.insert(id, invitation);
    }

    pub(crate) fn remove(&mut self, id: Uuid) -> Option<Invitation> {
        let invitation = self.by_id.remove(&id)?;
        if invitation.redeemer.is_none() {
            self.by_token.remove(&invitation.token_hash);
            self.by_code.remove(&invitation.code);
        }
        for participant in std::iter::once(invitation.inviter).chain(invitation.redeemer) {
            if let Some(ids) = self.by_identity.get_mut(&participant) {
                ids.remove(&id);
                if ids.is_empty() {
                    self.by_identity.remove(&participant);
                }
            }
        }
        Some(invitation)
    }

    /// Marks an unredeemed invitation as redeemed: its token and code stop naming it.
    pub(crate) fn redeem(&mut self, id: Uuid, redeemer: Uuid, expires_at: Instant) -> bool {
        let Some(invitation) = self.by_id.get_mut(&id) else {
            return false;
        };
        if invitation.redeemer.is_some() {
            return false;
        }
        invitation.redeemer = Some(redeemer);
        invitation.expires_at = expires_at;
        self.by_token.remove(&invitation.token_hash);
        self.by_code.remove(&invitation.code);
        self.by_identity.entry(redeemer).or_default().insert(id);
        true
    }

    /// Records one side's confirmation; completes the invitation once both confirmed.
    /// Returns it afterwards.
    pub(crate) fn confirm(
        &mut self,
        id: Uuid,
        identity: Uuid,
        verified: bool,
    ) -> Option<&Invitation> {
        let invitation = self.by_id.get_mut(&id)?;
        let redeemer = invitation.redeemer?;
        if identity != invitation.inviter && identity != redeemer {
            return None;
        }
        invitation.confirmations.insert(identity, verified);
        invitation.completed = invitation.confirmations.contains_key(&invitation.inviter)
            && invitation.confirmations.contains_key(&redeemer);
        Some(invitation)
    }

    /// The identity's redeemed invitations that are not completed, on either side.
    pub(crate) fn pending_of(&self, identity: Uuid) -> usize {
        self.by_identity.get(&identity).map_or(0, |ids| {
            ids.iter()
                .filter(|id| self.by_id.get(id).is_some_and(Invitation::pending))
                .count()
        })
    }

    /// Removes the identity's invitations for which `remove` holds.
    pub(crate) fn remove_of(&mut self, identity: Uuid, remove: impl Fn(&Invitation) -> bool) {
        let ids: Vec<Uuid> = self
            .by_identity
            .get(&identity)
            .map_or_else(Vec::new, |ids| {
                ids.iter()
                    .copied()
                    .filter(|id| self.by_id.get(id).is_some_and(&remove))
                    .collect()
            });
        for id in ids {
            self.remove(id);
        }
    }

    pub(crate) fn remove_expired(&mut self, now: Instant) {
        let expired: Vec<Uuid> = self
            .by_id
            .iter()
            .filter(|(_, invitation)| invitation.expires_at <= now)
            .map(|(&id, _)| id)
            .collect();
        for id in expired {
            self.remove(id);
        }
    }
}

#[cfg(test)]
mod tests {
    use std::time::Duration;

    use super::*;

    fn invitation(inviter: Uuid, n: u8, expires_at: Instant) -> Invitation {
        Invitation::new(inviter, [n; 32], format!("CODE{n:04}"), expires_at)
    }

    /// Every index entry points at a stored invitation that agrees with it, and every
    /// invitation is indexed.
    fn assert_consistent(all: &Invitations) {
        for (hash, id) in &all.by_token {
            let i = &all.by_id[id];
            assert!(i.redeemer.is_none() && &i.token_hash == hash);
        }
        for (code, id) in &all.by_code {
            let i = &all.by_id[id];
            assert!(i.redeemer.is_none() && &i.code == code);
        }
        for (identity, ids) in &all.by_identity {
            assert!(!ids.is_empty());
            for id in ids {
                let i = &all.by_id[id];
                assert!(i.inviter == *identity || i.redeemer == Some(*identity));
            }
        }
        for (id, i) in &all.by_id {
            assert_eq!(
                all.by_token.get(&i.token_hash) == Some(id),
                i.redeemer.is_none()
            );
            assert_eq!(all.by_code.get(&i.code) == Some(id), i.redeemer.is_none());
            assert!(all.by_identity[&i.inviter].contains(id));
            if let Some(redeemer) = i.redeemer {
                assert!(all.by_identity[&redeemer].contains(id));
            }
        }
    }

    #[test]
    fn indexes_follow_every_change() {
        let now = Instant::now();
        let later = now + Duration::from_secs(60);
        let (alice, bob, carol) = (Uuid::new_v4(), Uuid::new_v4(), Uuid::new_v4());
        let mut all = Invitations::default();
        let (one, two, three) = (Uuid::new_v4(), Uuid::new_v4(), Uuid::new_v4());
        all.insert(one, invitation(alice, 1, later));
        all.insert(two, invitation(alice, 2, now));
        all.insert(three, invitation(carol, 3, later));
        assert_consistent(&all);
        assert_eq!(all.by_token(&[1; 32]), Some(one));
        assert_eq!(all.by_code("CODE0003"), Some(three));

        // Redeemed: no longer found by token or code, but counted for both sides.
        assert!(all.redeem(one, bob, later));
        assert!(!all.redeem(one, carol, later));
        assert_consistent(&all);
        assert_eq!(all.by_token(&[1; 32]), None);
        assert!(!all.code_taken("CODE0001"));
        assert_eq!((all.pending_of(alice), all.pending_of(bob)), (1, 1));

        // Only participants confirm; both make it complete, and no longer pending.
        assert!(all.confirm(one, carol, true).is_none());
        assert!(!all.confirm(one, alice, true).unwrap().completed);
        assert!(all.confirm(one, bob, false).unwrap().completed);
        assert_eq!(all.pending_of(bob), 0);

        all.remove_expired(now);
        assert!(all.get(two).is_none());
        assert_consistent(&all);

        all.remove_of(alice, |_| true);
        assert!(all.get(one).is_none());
        assert_eq!(all.len(), 1);
        assert_consistent(&all);
        assert!(!all.by_identity.contains_key(&bob));
    }
}
