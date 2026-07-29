# crypto/

Not built yet — Build Order step 5 (BLUEPRINT.md).

Belongs here, in order:
1. `padding.ts` — traffic-length obfuscation (optional-additions.md #1),
   pad ciphertext to a fixed bucket before FEC.
2. Passphrase mode: PBKDF2 -> AES-256-GCM key derivation (BLUEPRINT.md
   Section 5, mode 1 — build this first, it's the always-works fallback).
3. Ephemeral ECDH handshake mode (Section 5, mode 2 — v2, build after
   passphrase mode is stable).
4. `fingerprint.ts` — safety-number verification for the ECDH mode
   (optional-additions.md #2), to close the "third phone joins the
   handshake" gap.
5. `panicWipe.ts` — emergency session/cache wipe (optional-additions.md #3).
   Cheap, standalone, no dependency on 1-4.

Non-negotiables from BLUEPRINT.md Section 5: AES-256-GCM only, never store
the derived key, never log plaintext or keys. Encrypt after compression,
before FEC.
