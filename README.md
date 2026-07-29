# Blink

Air-gapped, zero-internet device-to-device messaging over light and sound.
No accounts, no server, no pairing. Spec: `BLUEPRINT.md` (source of truth —
read it before changing anything here) + `optional-additions.md` (hardening
ideas adapted from bitchat).

## Status: Build Order steps 1–3 of 9 (Light mode only)

Per `BLUEPRINT.md`'s own rule — *"Build Order: do not skip ahead"* — this is
built in sequence, not by feature glamour. What exists right now:

- ✅ **Step 1** — `src/utils/manchester.ts`, `binary.ts`, `checksum.ts`: pure,
  unit-tested encode/decode primitives.
- ✅ **Step 2** — Light mode, phone-to-phone: `src/optical/opticalCodec.ts`
  (pure signal core), `transmitter.ts` + `receiver.ts` (browser glue).
  Torch strobing with a single-block full-screen flash fallback for
  devices with no torch (the *multi-block grid + anchor squares* described
  in Section 3/7 is step 6 — not built yet).
- ✅ **Step 3** — Checksum + basic FEC + explicit state machine, folded
  together: a repetition-code FEC (`utils/repetitionFec.ts`), a structured
  packet header (`utils/packetHeader.ts`, adapted from
  `optional-additions.md` #5), and the full
  `idle → syncing → validating → success/failed` state machine with UI
  feedback and a timeout (`optical/receiver.ts`).

**Not built yet**, in blueprint order:
- Sound mode (OFDM/FFT in a Worker) — step 4
- `crypto/` — passphrase AES-GCM, then ECDH + fingerprint verification,
  then panic wipe — step 5
- Desktop screen-**grid** transmitter + anchor squares + perspective
  correction (today's desktop fallback is a single full-screen flash, not
  the real 4×4/8×8 grid) — step 6
- PWA shell (manifest + service worker, offline boot) — step 7
- Firebase Hosting + GitHub Actions CI — step 8
- Capacitor `.apk` wrapper + native torch bridge — step 9

Each not-yet-built directory (`src/audio/`, `src/crypto/`, `src/workers/`,
`wasm-src/`, `android/`) has its own `README.md` describing exactly what
goes there and which step fills it in.

## Running it

```bash
npm install
npm run dev       # http://localhost:5173
npm test           # unit tests (Manchester, checksum, FEC, and a full
                    # simulated-camera-noise round-trip of the optical codec)
npm run build       # production build
npm run lint
```

### Testing Light mode on real devices

`getUserMedia` (camera) and torch control require a **secure context**.
`localhost` counts, but a phone on your LAN talking to your laptop does
not — you'll need either:

- `npm run dev -- --host` plus a local HTTPS tunnel (e.g. a dev tunnel or
  `mkcert` + a reverse proxy), or
- deploy to Firebase Hosting (step 8) and test against the real HTTPS URL.

Two browser tabs on the same laptop can partially test the receiver's
decode logic (point a webcam at a phone's screen acting as sender), but
the real phone-to-phone / phone-to-laptop test matrix from
`BLUEPRINT.md` Section 6 needs actual hardware over HTTPS.

### Known v1 limitations (by design, not bugs)

- Sample-rate/tuning constants (`HALF_BIT_MS = 100ms` in
  `opticalCodec.ts`) are conservative starting points, not measured
  optimums — the blueprint expects these to be tuned against real-device
  testing.
- The optical receiver's "clock recovery" is phase-search over a few
  fixed offsets, not true edge-triggered PLL tracking. It's validated
  against simulated jitter/dropout in `opticalCodec.test.ts`, but real
  camera/torch drift over a long message may need tighter tracking later.
- No compression, no encryption yet on the Light pipeline — payloads are
  sent as plain UTF-8 inside the framed/FEC'd packet. This is intentional
  per the build order, not an oversight.

## Folder structure

Matches `BLUEPRINT.md` Section 9 exactly:

```
src/
├── audio/       # Sound mode I/O — not built (step 4)
├── optical/     # Light mode — built (steps 2-3)
├── crypto/      # not built (step 5)
├── workers/     # not built (step 4+)
├── ui/
│   ├── components/
│   └── styles/
├── utils/       # manchester, binary, checksum, packetHeader, repetitionFec
├── App.tsx
└── main.tsx
wasm-src/        # not built
android/         # not built (step 9)
```
