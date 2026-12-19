//! The shared test vectors of the end-to-end encryption
//! (`packages/crypto/test-vectors/v1.json`, docs/CRYPTOGRAPHY.md "Location keys",
//! "Location envelope" and "Profile"), checked with other implementations than the client's: the server's
//! certificate code, `ed25519-dalek`, and the `hpke` crate. The server never opens an
//! envelope or a profile; the `hpke` crate is a dependency of this test only.

use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use ed25519_dalek::{Signer as _, SigningKey};
use event_map_server::auth::{identity_bundle, revoke_message, verify};
use event_map_server::hub::{IdentityKeys, LocationKey, is_profile};
use event_map_server::location_keys::{self, certificate_bytes, is_low_order};
use event_map_server::protocol::EncryptedProfile;
use hpke::aead::AesGcm128;
use hpke::kdf::HkdfSha256;
use hpke::kem::X25519HkdfSha256;
use hpke::{Deserializable as _, Kem as _, OpModeR, Serializable as _};
use serde_json::Value;
use sha2::{Digest as _, Sha256};
use uuid::Uuid;

type Kem = X25519HkdfSha256;

fn vectors() -> Value {
    serde_json::from_str(include_str!(
        "../../../packages/crypto/test-vectors/v1.json"
    ))
    .unwrap()
}

fn text(value: &Value) -> &str {
    value.as_str().unwrap()
}

fn hex(value: &Value) -> Vec<u8> {
    let text = text(value);
    (0..text.len())
        .step_by(2)
        .map(|i| u8::from_str_radix(&text[i..i + 2], 16).unwrap())
        .collect()
}

fn b64(value: &Value) -> Vec<u8> {
    URL_SAFE_NO_PAD.decode(text(value)).unwrap()
}

fn uuid(value: &Value) -> Uuid {
    text(value).parse().unwrap()
}

struct Identity {
    id: Uuid,
    keys: IdentityKeys,
}

fn identity(value: &Value) -> Identity {
    let signing: [u8; 32] = hex(&value["signingSeed"]).try_into().unwrap();
    Identity {
        id: uuid(&value["identityId"]),
        keys: IdentityKeys {
            signing: SigningKey::from_bytes(&signing).verifying_key().to_bytes(),
            encryption: b64(&value["encryptionKey"]).try_into().unwrap(),
        },
    }
}

/// `SHA-256(identityBundle)` (docs/CRYPTOGRAPHY.md, "Public identity bundle and fingerprint").
fn fingerprint(identity: &Identity) -> [u8; 32] {
    Sha256::digest(identity_bundle(identity.id, &identity.keys)).into()
}

fn location_key(vector: &Value, case: &Value) -> Option<LocationKey> {
    Some(LocationKey {
        key_id: uuid(&vector["keyId"]),
        not_after: case["notAfter"].as_i64().unwrap(),
        public_key: b64(&case["publicKey"]).try_into().ok()?,
        signature: b64(&case["signature"]).try_into().ok()?,
    })
}

#[test]
fn the_location_key_certificate_verifies() {
    let vectors = vectors();
    let bob = identity(&vectors["bob"]);
    let vector = &vectors["locationKey"];
    let key = location_key(vector, vector).unwrap();
    assert_eq!(certificate_bytes(bob.id, &key), hex(&vector["certificate"]));
    assert!(location_keys::verify(bob.id, &bob.keys.signing, &key));
    // The public key belongs to the seed, by another X25519 implementation.
    let private = <Kem as hpke::Kem>::PrivateKey::from_bytes(&hex(&vector["seed"])).unwrap();
    assert_eq!(
        Kem::sk_to_pk(&private).to_bytes().as_slice(),
        key.public_key
    );
}

#[test]
fn a_time_before_1970_is_not_signed_as_zero() {
    let key = SigningKey::from_bytes(&[9; 32]);
    let id = Uuid::new_v4();
    let mut certificate = LocationKey {
        key_id: Uuid::new_v4(),
        not_after: 0,
        public_key: [9; 32],
        signature: [0; 64],
    };
    certificate.signature = key.sign(&certificate_bytes(id, &certificate)).to_bytes();
    let signing_key = key.verifying_key().to_bytes();
    for not_after in [0, -1, i64::MIN] {
        certificate.not_after = not_after;
        assert!(!location_keys::verify(id, &signing_key, &certificate));
    }
}

/// What the server can tell from a certificate alone; the lifetime cases (`expired`,
/// `too-long`) are signed correctly and refused by the clock (`hub` tests).
#[test]
fn negative_certificates_are_refused() {
    let vectors = vectors();
    let bob = identity(&vectors["bob"]);
    let vector = &vectors["locationKey"];
    let cases = vectors["locationNegative"]["certificates"]
        .as_array()
        .unwrap();
    let mut refused = 0;
    for case in cases {
        let key = location_key(vector, case).unwrap();
        let valid = location_keys::verify(bob.id, &bob.keys.signing, &key);
        match text(&case["expect"]) {
            "signature" | "unusable" => {
                assert!(!valid, "{}", case["description"]);
                refused += 1;
            }
            "expired" | "too-long" => assert!(valid, "{}", case["description"]),
            other => panic!("unknown expectation {other}"),
        }
    }
    assert!(refused >= 3);
}

#[test]
fn low_order_keys_are_recognized() {
    let vectors = vectors();
    let points = vectors["locationNegative"]["lowOrderKeys"]
        .as_array()
        .unwrap();
    assert_eq!(points.len(), 7);
    for point in points {
        let mut key: [u8; 32] = hex(point).try_into().unwrap();
        assert!(is_low_order(&key), "{point}");
        // X25519 ignores the top bit.
        key[31] |= 0x80;
        assert!(is_low_order(&key), "{point} with the top bit");
    }
    for honest in [&vectors["alice"], &vectors["bob"]] {
        let key: [u8; 32] = b64(&honest["encryptionKey"]).try_into().unwrap();
        assert!(!is_low_order(&key));
    }
    let key: [u8; 32] = b64(&vectors["locationKey"]["publicKey"])
        .try_into()
        .unwrap();
    assert!(!is_low_order(&key));
}

/// The header as docs/CRYPTOGRAPHY.md defines it, written again here.
fn header(vector: &Value, sender: &Identity, recipient: &Identity) -> Vec<u8> {
    let u64_of = |name: &str| vector[name].as_u64().unwrap().to_be_bytes();
    [
        b"event-map/location/v1\0".as_slice(),
        &u64_of("protocolVersion"),
        uuid(&vector["senderId"]).as_bytes(),
        uuid(&vector["recipientId"]).as_bytes(),
        uuid(&vector["sessionId"]).as_bytes(),
        &u64_of("sequence"),
        &u64_of("timestamp"),
        &vector["retainUntil"].as_u64().unwrap_or(0).to_be_bytes(),
        uuid(&vector["keyId"]).as_bytes(),
        &fingerprint(sender),
        &fingerprint(recipient),
    ]
    .concat()
}

/// The payload as docs/CRYPTOGRAPHY.md defines it, written again here.
fn payload(vector: &Value) -> Vec<u8> {
    let fields = &vector["payload"];
    let int = |name: &str| fields[name].as_i64().unwrap();
    [
        &[1u8][..],
        &u16::try_from(int("floorIndex")).unwrap().to_be_bytes(),
        &i32::try_from(int("xMm")).unwrap().to_be_bytes(),
        &i32::try_from(int("yMm")).unwrap().to_be_bytes(),
        &u32::try_from(int("accuracyCentimetres"))
            .unwrap()
            .to_be_bytes(),
        &[
            u8::try_from(int("source")).unwrap(),
            u8::from(fields["approximate"].as_bool().unwrap())
                | (u8::from(fields["outdated"].as_bool().unwrap()) << 1),
        ],
        &vector["timestamp"].as_u64().unwrap().to_be_bytes(),
        &vector["sequence"].as_u64().unwrap().to_be_bytes(),
        uuid(&vector["sessionId"]).as_bytes(),
    ]
    .concat()
}

fn open(seed: &[u8], ciphertext: &[u8], aad: &[u8]) -> Option<Vec<u8>> {
    open_with(b"event-map/location/v1", seed, ciphertext, aad)
}

fn open_with(info: &[u8], seed: &[u8], ciphertext: &[u8], aad: &[u8]) -> Option<Vec<u8>> {
    let private = <Kem as hpke::Kem>::PrivateKey::from_bytes(seed).ok()?;
    let (enc, sealed) = ciphertext.split_at_checked(32)?;
    let enc = <Kem as hpke::Kem>::EncappedKey::from_bytes(enc).ok()?;
    hpke::single_shot_open::<AesGcm128, HkdfSha256, Kem>(
        &OpModeR::Base,
        &private,
        &enc,
        info,
        sealed,
        aad,
    )
    .ok()
}

#[test]
fn the_location_envelope_opens_with_another_implementation() {
    let vectors = vectors();
    let (alice, bob) = (identity(&vectors["alice"]), identity(&vectors["bob"]));
    let vector = &vectors["location"];
    let seed = hex(&vectors["locationKey"]["seed"]);

    let header = header(vector, &alice, &bob);
    assert_eq!(header.len(), 182);
    assert_eq!(header, hex(&vector["header"]));
    let payload = payload(vector);
    assert_eq!(payload.len(), 49);
    assert_eq!(payload, hex(&vector["payloadBytes"]));

    let ciphertext = b64(&vector["ciphertext"]);
    assert_eq!(ciphertext.len(), 161);
    assert_eq!(text(&vector["ciphertext"]).len(), 215);
    let plaintext = open(&seed, &ciphertext, &header).expect("opens with the header as AAD");
    let (sealed_payload, signature) = plaintext.split_at(49);
    assert_eq!(sealed_payload, payload);
    assert_eq!(signature, b64(&vector["signature"]));
    // The signature inside is Alice's over header || payload, and nobody else's.
    let signature: [u8; 64] = signature.try_into().unwrap();
    let signed = [header.clone(), payload].concat();
    assert!(verify(&alice.keys.signing, &signed, &signature));
    assert!(!verify(&bob.keys.signing, &signed, &signature));
    assert!(!verify(&alice.keys.signing, &signed[1..], &signature));

    // Bound to the header: any other additional data does not open.
    let mut other = header;
    other[100] ^= 1;
    assert!(open(&seed, &ciphertext, &other).is_none());
}

/// The negative envelopes are refused by a recipient for the reason they name; here the
/// same reasons are found with the other implementations.
#[test]
fn negative_envelopes_fail_for_the_reason_they_name() {
    let vectors = vectors();
    let (alice, bob) = (identity(&vectors["alice"]), identity(&vectors["bob"]));
    let vector = &vectors["location"];
    let seed = hex(&vectors["locationKey"]["seed"]);
    let header = header(vector, &alice, &bob);
    let expected_payload = payload(vector);
    let cases = vectors["locationNegative"]["envelopes"].as_array().unwrap();
    assert!(cases.len() >= 8);
    for case in cases {
        let description = &case["description"];
        let ciphertext = b64(&case["ciphertext"]);
        let expect = text(&case["expect"]);
        if expect == "length" {
            assert_ne!(ciphertext.len(), 161, "{description}");
            continue;
        }
        assert_eq!(ciphertext.len(), 161, "{description}");
        let Some(plaintext) = open(&seed, &ciphertext, &header) else {
            assert_eq!(expect, "decrypt", "{description}");
            continue;
        };
        let (payload, signature) = plaintext.split_at(49);
        let signature: [u8; 64] = signature.try_into().unwrap();
        let signed = [header.as_slice(), payload].concat();
        if !verify(&alice.keys.signing, &signed, &signature) {
            assert_eq!(expect, "signature", "{description}");
            continue;
        }
        assert_eq!(expect, "payload", "{description}");
        assert_ne!(payload, expected_payload, "{description}");
    }
}

/// The profile header as docs/CRYPTOGRAPHY.md defines it, written again here.
fn profile_header(vector: &Value, sender: &Identity, recipient: &Identity) -> Vec<u8> {
    [
        b"event-map/profile/v1\0".as_slice(),
        uuid(&vector["senderId"]).as_bytes(),
        uuid(&vector["recipientId"]).as_bytes(),
        &vector["profileVersion"].as_u64().unwrap().to_be_bytes(),
        uuid(&vector["keyId"]).as_bytes(),
        &fingerprint(sender),
        &fingerprint(recipient),
    ]
    .concat()
}

/// The profile payload as docs/CRYPTOGRAPHY.md defines it, written again here.
fn profile_payload(vector: &Value) -> Vec<u8> {
    let name = text(&vector["profile"]["name"]).as_bytes();
    let avatar = u16::try_from(vector["profile"]["avatar"].as_u64().unwrap()).unwrap();
    let mut bytes = vec![1u8];
    bytes.extend(avatar.to_be_bytes());
    bytes.push(u8::try_from(name.len()).unwrap());
    bytes.extend(name);
    bytes.resize(164, 0);
    bytes
}

fn open_profile(seed: &[u8], ciphertext: &[u8], aad: &[u8]) -> Option<Vec<u8>> {
    open_with(b"event-map/profile/v1", seed, ciphertext, aad)
}

#[test]
fn the_profile_opens_with_another_implementation() {
    let vectors = vectors();
    let (alice, bob) = (identity(&vectors["alice"]), identity(&vectors["bob"]));
    let vector = &vectors["profile"];
    let seed = hex(&vectors["locationKey"]["seed"]);

    let header = profile_header(vector, &alice, &bob);
    assert_eq!(header.len(), 141);
    assert_eq!(header, hex(&vector["header"]));
    let payload = profile_payload(vector);
    assert_eq!(payload, hex(&vector["payloadBytes"]));

    let ciphertext = b64(&vector["ciphertext"]);
    assert_eq!(ciphertext.len(), 276);
    let plaintext =
        open_profile(&seed, &ciphertext, &header).expect("opens with the header as AAD");
    let (sealed_payload, signature) = plaintext.split_at(164);
    assert_eq!(sealed_payload, payload);
    assert_eq!(signature, b64(&vector["signature"]));
    let signature: [u8; 64] = signature.try_into().unwrap();
    let signed = [header.clone(), payload].concat();
    assert!(verify(&alice.keys.signing, &signed, &signature));
    assert!(!verify(&bob.keys.signing, &signed, &signature));

    // Bound to the header, and not an envelope: neither other data nor the other context.
    let mut other = header.clone();
    other[60] ^= 1;
    assert!(open_profile(&seed, &ciphertext, &other).is_none());
    assert!(open(&seed, &ciphertext, &header).is_none());

    // The wire form is what the relay takes, and it takes no other length.
    let mut wire = EncryptedProfile {
        profile_version: vector["profileVersion"].as_u64().unwrap(),
        key_id: uuid(&vector["keyId"]),
        ciphertext: text(&vector["ciphertext"]).to_owned(),
    };
    assert_eq!(wire.ciphertext.len(), 368);
    assert!(is_profile(&wire));
    wire.ciphertext.push('A');
    assert!(!is_profile(&wire));
}

/// The negative profiles are refused by a recipient for the reason they name; here the
/// same reasons are found with the other implementations.
#[test]
fn negative_profiles_fail_for_the_reason_they_name() {
    let vectors = vectors();
    let (alice, bob) = (identity(&vectors["alice"]), identity(&vectors["bob"]));
    let vector = &vectors["profile"];
    let seed = hex(&vectors["locationKey"]["seed"]);
    let header = profile_header(vector, &alice, &bob);
    let cases = vectors["profileNegative"]["profiles"].as_array().unwrap();
    assert!(cases.len() >= 6);
    for case in cases {
        let description = &case["description"];
        let ciphertext = b64(&case["ciphertext"]);
        let expect = text(&case["expect"]);
        if expect == "length" {
            assert_ne!(ciphertext.len(), 276, "{description}");
            continue;
        }
        assert_eq!(ciphertext.len(), 276, "{description}");
        let Some(plaintext) = open_profile(&seed, &ciphertext, &header) else {
            assert_eq!(expect, "decrypt", "{description}");
            continue;
        };
        let (payload, signature) = plaintext.split_at(164);
        let signature: [u8; 64] = signature.try_into().unwrap();
        let signed = [header.as_slice(), payload].concat();
        if !verify(&alice.keys.signing, &signed, &signature) {
            assert_eq!(expect, "signature", "{description}");
            continue;
        }
        assert_eq!(expect, "content", "{description}");
        assert_ne!(payload, profile_payload(vector), "{description}");
    }
}

#[test]
fn the_revocation_verifies() {
    let vectors = vectors();
    let vector = &vectors["revocation"];
    let alice = identity(&vectors["alice"]);
    let message = revoke_message(alice.id, &alice.keys);
    assert_eq!(message, hex(&vector["message"]));
    let signature: [u8; 64] = b64(&vector["signature"]).try_into().unwrap();
    assert!(verify(&alice.keys.signing, &message, &signature));
    // The certificate the user keeps is the bundle's parts and the signature.
    let certificate = text(&vector["certificate"])
        .strip_prefix("event-map-revoke-v1:")
        .unwrap();
    let bytes = URL_SAFE_NO_PAD.decode(certificate).unwrap();
    let expected = [
        alice.id.as_bytes().as_slice(),
        &alice.keys.signing,
        &alice.keys.encryption,
        &signature,
    ]
    .concat();
    assert_eq!(bytes, expected);
}

#[test]
fn negative_revocations_are_refused() {
    let vectors = vectors();
    let cases = vectors["revocationNegative"]["cases"].as_array().unwrap();
    assert!(cases.len() >= 7);
    for case in cases {
        let keys = IdentityKeys {
            signing: b64(&case["identity"]["signingKey"]).try_into().unwrap(),
            encryption: b64(&case["identity"]["encryptionKey"]).try_into().unwrap(),
        };
        let id = uuid(&case["identity"]["identityId"]);
        let signature: [u8; 64] = b64(&case["signature"]).try_into().unwrap();
        assert!(
            !verify(&keys.signing, &revoke_message(id, &keys), &signature),
            "{}",
            text(&case["description"])
        );
    }
}
