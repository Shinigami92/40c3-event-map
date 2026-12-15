# Privacy

What Event Map knows about you, where it keeps it, for how long, and what it cannot protect. The app shows a shorter version under Friends → "What the server and friends can see". This describes the app as it is built today and says so where a part is still planned. The design follows SPEC.md §9–15; the cryptography is a draft (`docs/CRYPTOGRAPHY.md`) that has not been reviewed yet, so nothing here should be read as a promise that the app is secure or audited.

## In short

- You need no account: no email, phone number, password or name. Your identity is a random ID and a pair of keys that only exist on your device.
- The server knows a random ID per person, their public keys, who is friends with whom, and the sharing settings. It never learns your name or the names you give your friends.
- Your position is never sent anywhere today. Sharing positions with friends needs the end-to-end encryption, which waits for its review. When it comes, the server will relay positions it cannot decrypt, and keep at most the last one, encrypted, in memory.
- The map, routes and schedule work on your device. No analytics, no trackers, no third-party fonts or scripts, and nothing is sent to c3nav.
- There is no recovery: if your device loses the keys, the identity is gone.
- You can delete your identity at any time; after the event, all identities and friendships are deleted.

## Status

| Part                                                       | Status                                                   |
| ---------------------------------------------------------- | -------------------------------------------------------- |
| Map, routing, your own position, schedule                  | Built; all on your device                                |
| Identity, sign-in, friends by QR code, link or code        | Built                                                    |
| Sharing settings per friend, global stop                   | Built; enforced by the server                            |
| Positions between friends (end-to-end encrypted)           | Not yet: waits for the review of the cryptography        |
| Display name and avatar for friends (end-to-end encrypted) | Not yet                                                  |
| Linked devices                                             | Not yet                                                  |
| Deployment                                                 | Not yet; this document will name the host when it exists |

Sections below say "planned" for what describes the design rather than the running code.

## What stays on your device

| What                                                                                   | Where                                           | How long                                       |
| -------------------------------------------------------------------------------------- | ----------------------------------------------- | ---------------------------------------------- |
| Your identity: ID, private and public keys                                             | IndexedDB                                       | Until you delete it, or the browser deletes it |
| Your friends: their ID, public keys, the name you gave them, whether you verified them | IndexedDB                                       | Until you remove them or delete your identity  |
| Your position when you set it on the map                                               | Memory and `sessionStorage`, current value only | Until the tab closes; discarded after 2 hours  |
| Step counting and compass readings                                                     | Memory only                                     | While the app is open; never stored or sent    |
| Route preference (step-free), compass correction, last-known retention choice          | `localStorage`                                  | Until you clear the site's data                |
| The app and the map data, for offline use                                              | Service worker cache                            | Until a newer version replaces it              |

Private keys never leave the device. The names you give friends never leave the device. There is no location history: only the current position is kept.

On iPhone, Safari may delete a website's data after some weeks without use, which deletes the identity. Adding the app to the Home Screen avoids that; the app explains this before you create an identity.

## What the server stores

With a database (PostgreSQL), the server keeps two kinds of record:

- **Identity**: the random ID, the public signing and encryption keys, the key version, whether you share at all (the global switch), when the identity was created, and the day (not the time) it last signed in.
- **Friendship**: the two IDs, whether each side verified the other's key (QR scan or safety number), each side's sharing settings (share my location, see theirs, only while I share, precise or approximate), and when the friendship was created and last changed.

So the server knows **who is friends with whom**, by random ID, and how each of them chose to share. It does not store names, contact data, IP addresses, positions or location history.

These records stay until you delete your identity, until the friendship ends (either side removes it), or until all data is deleted after the event. Removing a friendship deletes its record with both sides' settings. An identity that has not signed in for 60 days is deleted as if you had deleted it, with its friendships; the app signs in whenever it is opened. If you open it again later, it registers the same identity again, but you have to connect with your friends again.

The server also holds, in **memory only** (gone when it restarts, never written to the database or logs):

| What                                                  | How long                                                                       |
| ----------------------------------------------------- | ------------------------------------------------------------------------------ |
| Sign-in sessions (as a hash of the cookie)            | 24 hours, or 2 hours without use; or until you sign out or delete the identity |
| Sign-in challenges                                    | 60 seconds, used once                                                          |
| Invitations (a hash of the token, and the short code) | 5 minutes, used once; then up to 10 minutes for both sides to confirm          |
| Presence: whether one of your devices is connected    | While connected; friends see you as gone 15 seconds after the connection ends  |
| Last known positions, encrypted (planned)             | Until the time you chose (see below), at most 7 days                           |
| Rate limit counters per identity                      | While the server runs                                                          |

## What is transmitted

- To sign in: your ID and public keys (once, when the identity is created) and a signature over a one-time challenge. The private key stays on the device.
- For friends: invitations, confirmations, the friend list and the sharing settings, over HTTPS.
- Map and schedule data are downloaded from the app's own server, like the app itself.
- Planned: positions, each encrypted on your device for one friend at a time, over a WebSocket. With "approximate" chosen for a friend, the position is reduced on your device first (to the room or area, or a 25 m square on the right floor), so the precise one is never sent to that friend.

Invitation QR codes and links contain a single-use token and a check value for your public keys that is different in every invitation, never your private key or your fingerprint; a short code only names the invitation. Someone who sees two of your links cannot tell they come from the same person. Whoever already knows your public keys (your friends, the server) could check whether a link they see is yours. A link sent through a messenger can be seen by that messenger; it expires after 5 minutes or its first use, and you compare a safety number afterwards to make sure the right person joined. The part after `#` in a link is never sent to the server by the browser.

## What friends can see

Sharing is set separately in each direction. A friend sees your position only when all of this is true, and the server checks it before relaying anything:

1. You are friends, and both of you verified each other's keys.
2. You share your location with that friend.
3. That friend wants to see yours.
4. You are sharing right now: the app is open and the global switch is on.

Friends see your position, its accuracy, the floor and how old it is, or only the room or area when you chose "approximate" for them. They never see your history. When you stop sharing, revoke a friend, or remove them, the server stops relaying at once, deletes what it held, and tells their app to forget your position.

You see the same about friends who share with you. Your friends see the ID and keys of your identity, never a name, unless you tell them one (planned: a display name you choose, sent to friends end-to-end encrypted).

## When your location is shared

Planned, as designed (SPEC.md §11–17):

- Only while the app is open and in the foreground. When you switch apps, lock the phone or the browser suspends the page, sharing stops; nothing runs in the background.
- Friends then see you as gone after about 15 seconds, and see your last known position if you allow it.
- The Friends panel shows whether you share and with whom, and has an obvious "Stop sharing" for everyone at once.

## Last known position

Planned, as designed. So friends can see where you were last ("last seen 14:32, Hall H") after you close the app:

- **Who**: only friends who could see you live. Revoking or stopping deletes it at once.
- **How long**: your choice in the Friends panel: not kept, 1 hour (default), or until the event ends. The time is part of the signed, encrypted message, so neither the server nor a friend can extend it. "Only while I share" turns it off for a single friend.
- **Where**: the server keeps only the latest encrypted message per friend, in memory. It cannot read it, never writes it to the database, and loses it when it restarts.

The server still learns that you sent something to a friend and when, as it does for live updates, and holds that timing until the message expires.

## What the server and the network can still see

End-to-end encryption protects what a position says, not the fact that you communicate:

- The server sees which ID sends to which ID, when, and how often, and your IP address while you are connected. It does not write IP addresses to its logs or database.
- The hosting provider, the reverse proxy and the networks in between (including the event Wi-Fi) can see IP addresses and connection timing. The deployment must disable or anonymise the proxy's access logs; this document will state what the actual host does once there is one.
- Anyone who learns your random ID cannot sign in as you, but a server operator can link that ID to your friendships and activity times.

## What friends can do

A friend who received your position can remember it, take a screenshot or record it. The app cannot prevent that. Share only with people you trust, and use "approximate" or "only while I share" when in doubt.

## No recovery

There is no email, phone number, password, administrator or server backup to recover an identity. If the browser data is deleted or the device is lost, the identity is gone: create a new one and connect with your friends again. Nobody else can restore it, and nobody else can take it over either.

Planned: linking a second device gives you a second copy of the same keys. A lost or stolen linked device cannot be locked out on its own, because it holds the same keys; the only remedy is a new identity and asking friends to remove the old one.

## Deleting your identity

Friends → Delete identity → Delete for good. The app first asks the server to delete it: all your friendships end (your friends' apps are told at once), your sessions, invitations, connections and anything held for you are removed, and your database record is deleted with your friendships. Then the app deletes the keys and your friend list on the device. If the server cannot be reached, nothing is deleted and you can try again; "delete on this device only" is offered, but then the server keeps your public keys and friendships until the event data is deleted.

## After the event

The service may be shut down after 40C3. The operator stops the server and deletes every identity and friendship (`event-map-server delete-all-data`); everything held in memory ends with the server. Database backups made before must be removed as well. The source code stays public; it never contains user data.

## Logs

The server does not log positions, encrypted messages, keys, invitation tokens, cookies, challenges, signatures, identity IDs or IP addresses (with debug logging on, it logs a random ID per connection). It logs only what is needed to run it: start and stop, its configuration, database errors, and that an identity was deleted (without which one).
