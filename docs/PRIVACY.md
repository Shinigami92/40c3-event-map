# Privacy

What Event Map knows about you, where it keeps it, for how long, and what it cannot protect. The app shows a shorter version under Friends → "What the server and friends can see". This describes the app as it is built today and says so where a part is still planned. The design follows SPEC.md §9–15; the design of the cryptography (`docs/CRYPTOGRAPHY.md`) and the code that encrypts positions, profiles and revocations were reviewed by an independent person in December 2026, with the help of an AI assistant. That is not an audit. Nothing here should be read as a promise that the app is secure or audited.

## In short

- You need no account: no email, phone number, password or name. Your identity is a random ID and a pair of keys that only exist on your device.
- The server knows a random ID per person, their public keys, who is friends with whom, and the sharing settings. It never learns your name or the names you give your friends.
- Your position leaves your device only for friends you verified, and only encrypted for each of them, while you share and the app is open. The server passes these messages on and cannot read them. It keeps at most the last one per friend, encrypted, in memory, for as long as you chose.
- The map, routes and schedule work on your device. No analytics, no trackers, no third-party fonts or scripts, and nothing is sent to c3nav.
- There is no recovery: if your device loses the keys, the identity is gone.
- Encryption cannot protect against everything: whoever controls the app's code could read your keys, and whoever has your unlocked phone has your identity and your friend list. See "What encryption cannot protect".
- You can delete your identity at any time; after the event, all identities and friendships are deleted.

## Status

| Part                                                       | Status                                                   |
| ---------------------------------------------------------- | -------------------------------------------------------- |
| Map, routing, your own position, schedule                  | Built; all on your device                                |
| Identity, sign-in, friends by QR code, link or code        | Built                                                    |
| Sharing settings per friend, global stop                   | Built; decided on your device, enforced by the server    |
| Positions between friends (end-to-end encrypted)           | Built; design and code reviewed                          |
| Display name and avatar for friends (end-to-end encrypted) | Built; optional. Design and code reviewed                |
| Revoking the identity of a lost phone                      | Built; design and code reviewed                          |
| Linked devices                                             | Not at 40C3: one device per identity                     |
| Deployment                                                 | Not yet; this document will name the host when it exists |

Sections below say "planned" for what describes the design rather than the running code.

## What stays on your device

| What                                                                                                                                      | Where                                           | How long                                                      |
| ----------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------- | ------------------------------------------------------------- |
| Your identity: ID, private and public keys                                                                                                | IndexedDB                                       | Until you delete it, or the browser deletes it                |
| Your friends: their ID, public keys, the name you gave them, whether you verified them, your sharing settings for them                    | IndexedDB                                       | Until you remove them or delete your identity                 |
| The name and symbol a friend set for themselves, if they did                                                                              | IndexedDB, with that friend                     | Until you remove them or delete your identity                 |
| The name and symbol you set for your friends, if you did                                                                                  | `localStorage`                                  | Until you delete your identity                                |
| The keys your friends encrypt positions to: a new one every 12 hours                                                                      | IndexedDB                                       | 7 days after a key ran out, or until you delete your identity |
| For each friend, the time and number of the last position accepted from them (not the position), so that an old one cannot be shown again | IndexedDB                                       | Until you remove them or delete your identity                 |
| Your friends' positions                                                                                                                   | Memory only                                     | While the app is open                                         |
| Your position when you set it on the map, or from your phone's location                                                                   | Memory and `sessionStorage`, current value only | Until the tab closes; discarded after 2 hours                 |
| Step counting and compass readings                                                                                                        | Memory only                                     | While the app is open; never stored or sent                   |
| Your phone's location ("Use my location", or while location updates are on)                                                               | Memory only                                     | Until it is turned into a map position; never stored or sent  |
| Route preference (step-free), compass correction, last-known retention choice, whether you stopped sharing                                | `localStorage`                                  | Until you clear the site's data                               |
| The app and the map data, for offline use                                                                                                 | Service worker cache                            | Until a newer version replaces it                             |

Your phone works out its location with its own location service (Apple's or Google's, from satellites, Wi-Fi and cell towers), as for any map app; this app asks for it only when you tap "Use my location", or while you keep location updates on and the app is open, never in the background.

Private keys never leave the device. The names you give friends never leave the device. There is no location history: only the current position is kept. All of this is stored unencrypted in the browser's storage; see "If your phone is stolen or seized".

On iPhone, Safari may delete a website's data after some weeks without use, which deletes the identity. Adding the app to the Home Screen avoids that; the app explains this before you create an identity.

## What the server stores

With a database (PostgreSQL), the server keeps these kinds of record:

- **Identity**: the random ID, the public signing and encryption keys, the key version, whether you share at all (the global switch), when the identity was created, and the day (not the time) it last signed in.
- **Friendship**: the two IDs, whether each side verified the other's key (QR scan, safety code or safety number), each side's sharing settings (share my location, see theirs, only while I share, precise or approximate), and when the friendship was created and last changed.

- **Location key**: the public half of a key your friends encrypt positions to, with the time it runs out and your signature. Your device makes a new one every 12 hours while you use the app; each runs out after 13 hours and is deleted then, and with your identity. The server gives them to friends who verified you and whom you verified. They show the server and those friends roughly when you had the app open.
- **Deleted identity**: a hash of its ID and a hash of its ID with its public keys, so that nobody else can register that ID again. It does not reveal the ID: it can only confirm one that is already known.
- **Revoked identity**: a hash of its ID and the identity's own signature over the revocation, so that the ID is never registered again and your friends' apps can check that it was you who revoked it. It does not reveal the ID either. Kept until all data is deleted after the event.

So the server knows **who is friends with whom**, by random ID, and how each of them chose to share. It does not store names it could read, contact data, IP addresses, positions or location history.

Your sharing settings are decided on your device and kept there. The server gets a copy so that it can enforce them, but the app never takes them from the server: if the server's copy differs, the app sends your settings again and warns you. So a value from the server can never make you share more, or more precisely, than you chose. Settings from an older version of the app, which were kept only on the server, are taken over once, and only as far as the defaults allow.

These records stay until you delete your identity, until the friendship ends (either side removes it), or until all data is deleted after the event. Removing a friendship deletes its record with both sides' settings. An identity that has not signed in for 60 days is deleted as if you had deleted it, with its friendships; the app signs in whenever it is opened. If you open it again later, it registers the same identity again, but you have to connect with your friends again.

The server also holds, in **memory only** (gone when it restarts, never written to the database or logs):

| What                                                  | How long                                                                                                                                                      |
| ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Sign-in sessions (as a hash of the cookie)            | 24 hours, or 2 hours without use; or until you sign out or delete the identity                                                                                |
| Sign-in challenges                                    | 60 seconds, used once                                                                                                                                         |
| Invitations (a hash of the token, and the short code) | 5 minutes, used once; then up to 10 minutes for both sides to confirm                                                                                         |
| Presence: whether one of your devices is connected    | While connected; friends see you as gone 15 seconds after the connection ends. Only friends who may see your position see it; "Stop sharing" hides it at once |
| Last known positions, encrypted                       | Until the time you chose (see below), at most 7 days                                                                                                          |
| Rate limit counters per identity                      | While the server runs                                                                                                                                         |

Your device creates the invitation token and sends the server only its hash. The server sees the token for the first time when your friend redeems it, and keeps only the hash.

## What is transmitted

- To sign in: your ID and public keys (once, when the identity is created) and a signature over a one-time challenge. The private key stays on the device.
- For friends: invitations, confirmations, the friend list and the sharing settings, over HTTPS.
- Map and schedule data are downloaded from the app's own server, like the app itself.
- Positions, each encrypted on your device for one friend at a time, over a WebSocket. With "approximate" chosen for a friend, the position is reduced on your device first (to the room or area, or a 25 m square on the right floor), so the precise one is never sent to that friend. Positions are encrypted to short-lived keys that each friend's device replaces every 12 hours, so a key stolen later cannot decrypt what was sent before. Every encrypted position has the same size, and while you share, updates go out at a steady rate whether or not you move, so the server cannot tell your floor or when you walk. Around the encrypted position, each message says in the clear what the server needs to pass it on: the two IDs, an ID of this start of the app, a counter, the time, which of the friend's keys it is for, and until when the server may keep it.

Invitation QR codes and links contain a single-use token and a check value for your public keys that is different in every invitation, never your private key or your fingerprint; a short code only names the invitation. Someone who sees two of your links cannot tell they come from the same person. Whoever already knows your public keys (your friends, the server) could check whether a link they see is yours. A link sent through a messenger can be seen by that messenger; it expires after 5 minutes or its first use, and afterwards, when you meet, each of you scans a safety code on the other's phone to make sure the right person joined. That code is a check value made from your public keys and your friend's. It names neither of you, and the app takes it only from its own camera scan, never from a link. The part after `#` in a link is never sent to the server by the browser.

## What friends can see

Sharing is set separately in each direction. A friend sees your position only when all of this is true, and the server checks it before relaying anything:

1. You are friends, and both of you verified each other's keys.
2. You share your location with that friend.
3. That friend wants to see yours.
4. You are sharing right now: the app is open and the global switch is on.

Friends see your position, its accuracy, the floor and how old it is, or only the room or area when you chose "approximate" for them. They also see whether you set it by hand, by walking from there, or from your phone's location, and whether you set it more than 30 minutes ago. They never see your history. When you stop sharing, revoke a friend, or remove them, the server stops relaying at once, deletes what it held, and tells their app to forget your position.

You see the same about friends who share with you. Your friends see the ID and keys of your identity, never a name, unless you set one.

## Your name for friends

You can set a display name and pick one of 16 symbols (Friends → "Your name for friends"). Both are optional, and nothing else needs them.

- Your device encrypts them separately for each friend, and only for friends where both of you verified each other's keys. The server cannot read them. Every encrypted copy has the same size, so its size does not show how long your name is.
- The server keeps the latest copy per friend in memory, so that a friend who opens the app later gets it. It is gone when the friendship ends, when you delete your identity, and when the server restarts; your device then sends it again.
- The server sees that you set or changed a name or symbol, when, and for which friends. It does not see what.
- When you take the name back, your friends' devices drop it too, the next time they are online.
- A friend who gave you a name of their own keeps seeing that one; yours is shown with your details in their list.
- A display name is only what a friend says about themselves. The app shows a warning when two of your friends carry names that look alike, and never shows a name from someone whose key you did not check.

A friend's position is what their phone reports. Someone could send a false position about themselves, for example to get you to a certain place. The app checks that it is a valid place on the map, but cannot check that it is true.

## When your location is shared

- Only while the app is open and in the foreground. When you switch apps, lock the phone or the browser suspends the page, sharing stops; nothing runs in the background.
- Friends then see you as gone after about 15 seconds, and see your last known position if you allow it.
- The Friends panel shows whether you share and with whom, and has an obvious "Stop sharing" for everyone at once.

## Last known position

So friends can see where you were last ("last seen 14:32, Hall H") after you close the app:

- **Who**: only friends who could see you live. Revoking or stopping deletes it at once.
- **How long**: your choice in the Friends panel: not kept, 1 hour (default), or until the event ends (at most 7 days ahead). The time is part of the signed, encrypted message, so neither the server nor a friend can extend it. "Only while I share" turns it off for a single friend.
- **Where**: the server keeps only the latest encrypted message per friend, in memory. It cannot read it, never writes it to the database, and loses it when it restarts.

The server still learns that you sent something to a friend and when, as it does for live updates, and holds that timing until the message expires.

## What the server and the network can still see

End-to-end encryption protects what a position says, not the fact that you communicate:

- The server sees which ID sends to which ID, when, and how often, and your IP address while you are connected. It does not write IP addresses to its logs or database. To limit how often one address may sign in or use invitations, it keeps a counter per address in memory for up to a minute, under a scrambled value (a keyed hash that only the running server can compute and that is gone after a restart), not the address itself.
- The hosting provider, the reverse proxy and the networks in between (including the event Wi-Fi) can see IP addresses and connection timing. The deployment must disable or anonymise the proxy's access logs; this document will state what the actual host does once there is one.
- Anyone who learns your random ID cannot sign in as you, but a server operator can link that ID to your friendships and activity times.
- With "last known position" on, the server can see how long you chose to keep it.

## What encryption cannot protect

### The app's code

Event Map is a website. Whoever controls the code that your browser loads from it (the operator, the hosting provider, or someone who broke into either, or into a library the app uses) could ship a version that reads your keys and your friend list. End-to-end encryption protects your positions against a breached database, a recorded connection and a curious operator; it cannot protect against the code itself. This is true of every encrypted web app. Such code could copy the keys that decrypt positions and use them later, unnoticed. The key that proves your identity it could use while it runs, but not copy: the browser does not give it out. The only remedy is a new identity.

What limits it: strict browser security settings (a Content Security Policy with Trusted Types) let the app run only its own scripts, which blocks injected ones; this is in every page already. Planned, before the app is used for real: the app is served from its own address and separately from the server that relays positions; each release publishes checksums of its files, built reproducibly from the public source, and the app shows the checksum of the version you run; and short-lived encryption keys limit what stolen keys reveal.

### If your phone is stolen or seized

Whoever has your unlocked phone, or a copy of its storage, gets your identity keys, your friend list with the names you gave your friends, and your current position. With the identity they can see the positions your friends share with you, and appear to your friends as you, until your friends remove you. The phone also keeps the keys that decrypt your friends' positions for 7 days after each key's use: whoever has the phone and a recording of the encrypted messages could read where your friends were in that time.

**Revoke the identity.** When you create an identity, the app offers a revocation code. Keep it somewhere else than the phone: saved as a file on another device, or in a password manager. You find it again under Friends → Your identity. It holds no key and shows nothing about you; whoever has it can revoke your identity, and nothing else.

If the phone is gone, open the app on any device, choose Friends → "Lost a phone? Revoke its identity" and paste the code. Then:

- The server deletes the identity and ends its friendships. Nobody can sign in with it or register it again, not even with its keys.
- Your friends' apps check that the revocation carries your identity's signature, stop sharing with it, mark it as revoked for good and refuse an invitation from it. An app that is closed learns of it the next time it is opened.
- What it cannot do: take back positions that were already seen, or reach a friend if the server withholds the notice. Tell your friends as well.

Without the code there is no remedy other than asking your friends to remove you: nobody else can revoke your identity, the operator included.

Not at 40C3:

- **App lock:** an optional passphrase that would encrypt your friend list and settings on the phone while the app is locked. It could not encrypt the key that proves your identity: the app itself cannot read that key out of the browser, which keeps a malicious script from copying it, but someone with an image of your phone still has it.

## What friends can do

A friend who received your position can remember it, take a screenshot or record it. The app cannot prevent that. Share only with people you trust, and use "approximate" or "only while I share" when in doubt.

## No recovery

There is no email, phone number, password, administrator or server backup to recover an identity. If the browser data is deleted or the device is lost, the identity is gone: create a new one and connect with your friends again. Nobody can restore it for you. Someone who has the phone itself can still use it; see "If your phone is stolen or seized".

At 40C3 an identity lives on one device: there is no way to link a second device, such as a laptop, to it. On iPhone, Safari and the Home Screen app count as two devices here, so pick one before you create your identity.

## Deleting your identity

Friends → Delete identity → Delete for good. The app first asks the server to delete it: all your friendships end (your friends' apps are told at once), your sessions, invitations, connections and anything held for you are removed, and your database record is deleted with your friendships. Then the app deletes the keys and your friend list on the device. If the server cannot be reached, nothing is deleted and you can try again; "delete on this device only" is offered, but then the server keeps your public keys and friendships until the event data is deleted.

## After the event

The service may be shut down after 40C3. The operator stops the server and deletes every identity, friendship, tombstone and revocation record (`event-map-server delete-all-data`); everything held in memory ends with the server. Database backups made before must be removed as well. The source code stays public; it never contains user data.

## Logs

The server does not log positions, encrypted messages, keys, invitation tokens, cookies, challenges, signatures, identity IDs or IP addresses (with debug logging on, it logs a random ID per connection). It logs only what is needed to run it: start and stop, its configuration, database errors, that an identity was deleted (without which one), and once a minute a line of totals (open connections, identities online, identities, friendships, held positions, open invitations, changes not yet written).
