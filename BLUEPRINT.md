# BLINK — Project Blueprint

**Status:** Pre-build spec. Read this file top to bottom before writing any code.
**Author intent:** Dynamo. This is the single source of truth for what Blink is and how to build it. If a future Claude session picks this up, follow this document exactly — no unrelated changes, no scope creep, no swapping tech choices without asking.

---

## 1. The Vision (one paragraph)

Blink is a cross-platform, **air-gapped, zero-internet, zero-pairing communication app**. Two devices sitting near each other exchange text messages using nothing but **light** (screen/flashlight → camera) or **sound** (speaker → microphone). No Wi-Fi, no Bluetooth, no server round-trip for the actual message. It works entirely inside the browser (later wrapped as a PWA and an `.apk`), runs offline once cached, and encrypts every message end-to-end before it ever becomes a photon or a soundwave.

---

## 2. Core User Flow

```
Index Page
 ├── LIGHT
 │    ├── Sender    → type message → Manchester-encode → strobe flashlight (mobile) or flash screen grid (desktop)
 │    └── Receiver  → point camera → decode blinking pattern → typewriter-effect reveal
 └── SOUND
      ├── Sender    → type message → compress → encrypt → FEC-encode → OFDM-modulate → play via speaker (near-ultrasonic 17–20kHz)
      └── Receiver  → open mic → FFT-demodulate → FEC-repair → decrypt → decompress → typewriter-effect reveal
```

No login. No accounts. No backend database. The two phones (or phone + laptop) are the entire network.

---

## 3. Why Each Medium Works This Way

### Light Mode
- **Mobile sender:** flashlight (torch) strobes ON/OFF.
- **Desktop/laptop sender (no torch):** the **screen itself becomes the transmitter**. Instead of flashing the whole screen (slow, capped at monitor refresh rate), divide the screen into a **grid (4×4 or 8×8)** of blocks. Each block strobes independently → far higher data density than a single flashlight (2D transmission instead of 1D).
  - Add **high-contrast anchor squares** in the corners (QR-code style) so the receiving camera can locate the grid, correct for angle/perspective (OpenCV.js-style homography), and sample it accurately even when held at an angle.
  - Optionally use **color encoding** (Red/Green/Blue/White = 2 bits per block per frame instead of 1 bit) to push more throughput.
- **Receiver (any device with a camera):** `getUserMedia` requests the highest available frame rate (`frameRate: { ideal: 60, max: 120 }`), draws frames to an offscreen `<canvas>`, samples brightness (or color) per block/center pixel.
- **Encoding:** **Manchester encoding** always, on every block. Cameras and screens/flashlights run on different, drifting clocks — Manchester encodes the clock *inside* the data (every bit has a transition), so the receiver never desyncs, regardless of screen refresh rate (60Hz/90Hz/144Hz) vs. camera capture rate.
- **Known browser limitation:** browsers throttle how fast `torch: true` can be toggled and how fast the screen can literally repaint. This is fine for the PWA/browser version (works, just slower). When wrapped in the native `.apk` (Capacitor + a small Kotlin bridge), bypass this throttle for a much faster raw torch strobe rate.

### Sound Mode
- **Why sound over simple beeps:** a single-tone FSK scheme (1000Hz=0, 2000Hz=1) is fast to build but fragile — one loud noise wipes the signal. **OFDM (Orthogonal Frequency-Division Multiplexing)** spreads data across many simultaneous frequencies (e.g. 17.1, 17.2, 17.3 … kHz). Even if a few frequencies get destroyed by background noise, Forward Error Correction reconstructs the missing bits. This is the same family of idea used in real-world modems and Wi-Fi.
- **Frequency band:** near-ultrasonic, 17–20 kHz — inaudible or nearly inaudible to most humans, but well within range of standard phone/laptop mics and speakers.
- **Realistic throughput:** ~10–50 kbps in the near-ultrasonic band under good conditions. A 1KB message (~8000 bits) transmits in well under a second.
- **Full sender pipeline:**
  1. Text → byte array
  2. Compress (lightweight LZ-style compression)
  3. **Encrypt** (see Section 5 — this happens before FEC so the wire format itself is unreadable)
  4. Forward Error Correction — Reed-Solomon or LDPC parity bits added
  5. OFDM modulation:
     - **Constellation mapping**: binary chunks → complex numbers (QPSK/QAM) → these are `X[k]`, one per subcarrier
     - **IFFT**: converts the frequency-domain `X[k]` values into one time-domain waveform the speaker can actually play — `x[n] = (1/N) Σ X[k] · e^(j2πkn/N)`
     - **Cyclic Prefix**: copy the tail of `x[n]` and paste it at the front, to absorb echo/reverb so it doesn't bleed into the next symbol
  6. Output via Web Audio API `AudioBuffer` → phone speaker
- **Full receiver pipeline:**
  1. `getUserMedia` opens mic, listens in the 17–20kHz band
  2. Detects a known **preamble chirp** first — this is how the receiver synchronizes its clock and knows exactly when real data starts
  3. Strips the cyclic prefix
  4. **FFT**: `X[k] = Σ x[n] · e^(−j2πkn/N)` — separates the single waveform back into individual carrier amplitudes/phases
  5. **Equalization**: high frequencies lose energy faster over air than low ones — measure this against a known reference and rescale
  6. **Demapping**: recovered amplitude/phase per frequency → binary
  7. FEC repairs any still-missing bits
  8. **Decrypt**
  9. Decompress → original text → typewriter effect on screen

---

## 4. Recommended Tech Stack

| Layer | Tech | Why |
|---|---|---|
| Core UI / State | React + TypeScript | Clean state machine for Light/Sound × Sender/Receiver toggles |
| Signal processing | **WebAssembly (Rust or C++ compiled to WASM)** | FFT, OFDM, Reed-Solomon/LDPC math runs near-native speed; keeps the JS main thread free |
| Audio I/O | Web Audio API (`AudioContext`, `AnalyserNode`, `AudioWorklet`) | Native oscillator generation + real-time frequency analysis |
| Optical I/O | `getUserMedia` + `<canvas>` (+ optionally OpenCV.js for perspective correction) | Camera capture and pixel-level brightness/color sampling |
| Encryption | **Web Crypto API** (`crypto.subtle`) — AES-256-GCM for payload, PBKDF2 or ECDH for key material | Built into every modern browser, no external crypto library needed, audited primitives |
| Mobile wrapper | Capacitor.js + a thin native Kotlin bridge | Standard WebViews throttle torch strobing; a native bridge removes that limit for a fast flashlight app later |
| Offline shell | Service Worker + Web App Manifest (PWA) | Caches all assets so the app runs with literally zero network after first load |

**Critical architectural rule: never do FFT, OFDM, FEC, or encryption on the main JS thread.** All of it goes into a **Web Worker** or **AudioWorklet**. If this runs on the main thread, the UI stutters, camera frames get dropped, and audio glitches — this is the single most common way this kind of app becomes "laggy and unreliable" instead of "fast and errorless."

---

## 5. Encryption (end-to-end, works with zero network)

Because there is no server and no internet connection during transmission, key exchange has to happen **through the same offline channel** or via a pre-shared secret. Two supported modes, both required:

1. **Passphrase mode (default, simplest):** both users type the same short passphrase/PIN into their apps before connecting. Each device runs it through **PBKDF2** (high iteration count) to derive an AES-256-GCM key. No key ever crosses the air — only ciphertext does. This is the fallback that always works, even air-gapped with strangers.
2. **Ephemeral key-exchange mode (stronger, optional):** the sender's device generates an ECDH keypair, encodes the public key itself as a short optical/acoustic burst (a "handshake" transmission) before the real message. The receiver replies with its own public key the same way. Both derive a shared secret via ECDH. This avoids reusing a passphrase across sessions. Build this after passphrase mode is stable — it's a v2 feature, not a v1 blocker.

**Pipeline placement:** Encrypt **after** compression, **before** FEC. (Compressing ciphertext is wasted effort — ciphertext doesn't compress. Encrypting before adding FEC parity means the parity bits protect the encrypted payload's integrity, which is correct — if you encrypted after FEC, a single bit flip inside decryption would cascade and FEC couldn't help.)

**Non-negotiables:**
- AES-256-GCM only (gives you confidentiality + integrity/auth in one primitive — no separate MAC needed).
- Never store the derived key. Derive it fresh per session, keep it only in memory.
- Never log plaintext or keys to console in production builds.
- All crypto goes through `crypto.subtle` — do not hand-roll or import a third-party JS crypto library; Web Crypto is audited and native.

---

## 6. Making It Fast and (Near) Errorless

This is the part that determines whether the app feels like a toy or a real tool. Concrete rules:

- **Everything heavy off the main thread.** FFT, OFDM (de)modulation, Reed-Solomon/LDPC, and WASM calls all live in Web Workers / AudioWorklets. The main thread only handles UI, canvas painting via `requestAnimationFrame`, and worker message-passing.
- **Chunk and batch.** Don't process one sample at a time across a message boundary — batch fixed-size frames so workers can pipeline without blocking.
- **Preamble + checksum on every transmission.** Every payload starts with a known sync chirp/pattern (for clock alignment) and ends with a checksum/CRC so the receiver can tell "this decoded successfully" from "this is garbage — ask for retry" instead of silently showing corrupted text.
- **Forward Error Correction is mandatory, not optional**, on both Light and Sound modes. Never ship a "decode raw and hope" path to production — noise (real-world lighting flicker, ambient sound, hand shake) is the default condition, not the exception.
- **Feature detection with graceful fallback.** Before offering Light or Sound mode, check `navigator.mediaDevices`, torch capability (`ImageCapture` / track constraints), and `AudioContext` support. If torch isn't available (iOS Safari has historically restricted programmatic torch control from the web), automatically fall back to the screen-grid transmitter and tell the user why.
- **Explicit state machine per transfer:** `idle → syncing (listening for preamble) → receiving → validating (checksum) → success/failed`. Every state has a UI indicator. Never leave the user staring at a blank screen with no feedback — show "Listening…", "Signal found, syncing…", "Decoding…", "Failed — try moving closer" etc.
- **Timeouts everywhere.** If sync isn't found within N seconds, fail loudly with a retry button instead of hanging silently.
- **Test matrix before calling anything "done":** quiet room vs. noisy room (sound), bright room vs. dim room (light), phone-to-phone, phone-to-laptop, laptop-to-phone, and at least 3 physical distances. Errorless doesn't mean "worked once on your desk" — it means it degrades gracefully and tells the user what went wrong.

---

## 7. Cross-Device Support (mobile + desktop, iOS + Android)

| Device | Light — Sender | Light — Receiver | Sound |
|---|---|---|---|
| Android phone | Flashlight strobe | Rear camera | Speaker/mic, full support |
| iPhone | Flashlight strobe (via native bridge in the `.apk`/wrapper equivalent later; browser torch access is limited on iOS Safari — screen-grid fallback in pure PWA mode) | Rear camera | Speaker/mic, full support |
| Desktop/laptop | **No flashlight** → auto-switch to **screen-grid transmitter**. On load, either auto-maximize screen brightness where the OS/browser allows it, or explicitly instruct the user: *"Please set your screen brightness to maximum before sending."* | Webcam | Speaker/mic, full support |

This is why the screen-grid transmitter isn't a "nice to have" — it's what makes desktop participation possible at all, and it's actually higher-bandwidth than a single flashlight LED because it's a 2D grid instead of a 1D blink.

---

## 8. Offline / PWA Behavior

- Build as a **Progressive Web App**. A **Service Worker** caches all HTML/CSS/JS/WASM/icons on first load.
- After first load, the app boots and runs with **zero network** — this is inherent to the design anyway, since the actual message transmission is light/sound, not internet, even when online.
- Add a proper `manifest.json` (name, icons, `display: standalone`) so it installs like a native app on mobile home screens.
- Later: wrap the exact same PWA codebase into an `.apk` using **Capacitor.js**, adding the native Kotlin bridge specifically to unlock fast torch strobing (the one thing the browser sandbox restricts).

---

## 9. Deployment

Client-side only, no backend database needed — this is a static site. Recommended, in order:

1. **Firebase Hosting + GitHub Actions** (chosen setup) — CDN-backed, free tier, automatic SSL (mandatory for camera/mic permissions), CI/CD via GitHub Actions so every push to `main` auto-builds and auto-deploys.
2. Vercel — simplest GitHub-integrated alternative if Firebase CI ever becomes a hassle.
3. Netlify — same category as Vercel, very good static/WASM asset handling.

### Recommended Folder Structure (Firebase + GitHub Actions, Vite + React + TS)

```
/
├── .github/
│   └── workflows/
│       └── firebase-deploy.yml      # CI: build on push to main, deploy to Firebase
├── android/                         # future Capacitor/Kotlin native wrapper lives here
├── public/
│   ├── manifest.json                # PWA manifest
│   ├── sw.js                        # Service Worker (offline caching)
│   └── icons/
├── src/
│   ├── audio/                       # Web Audio API: oscillators, mic capture, AnalyserNode
│   ├── optical/                     # getUserMedia, canvas grid rendering, anchor-square detection
│   ├── crypto/                      # Web Crypto wrappers: key derivation, AES-GCM encrypt/decrypt
│   ├── workers/                     # Web Workers / AudioWorklets: FFT, OFDM, FEC — off the main thread
│   ├── ui/
│   │   ├── components/              # Light/Sound tabs, Sender/Receiver toggles, transfer-state indicators
│   │   └── styles/
│   ├── utils/
│   │   ├── manchester.ts            # Manchester encode/decode
│   │   ├── binary.ts                # string <-> binary helpers
│   │   └── checksum.ts              # CRC/checksum for validating decoded payloads
│   ├── App.tsx
│   └── main.tsx
├── wasm-src/                        # Rust/C++ source for OFDM/FFT/FEC, compiled to WASM
├── firebase.json
├── .firebaserc
├── package.json
└── vite.config.ts
```

**Why this shape:**
- `workers/` is isolated because FFT + FEC on the main thread is the #1 cause of dropped camera frames and audio glitches — never let this leak into `ui/` or `App.tsx`.
- `crypto/` is its own module so the encryption boundary is explicit and auditable — every payload passes through here exactly once on send, once on receive.
- `optical/` owns everything canvas/camera-related, since drawing the transmit grid to `<canvas>` is far faster than manipulating DOM elements per-frame.
- `android/` exists from day one so the future native wrapper never gets tangled with the web frontend.

---

## 10. Build Order (do not skip ahead)

1. Manchester encode/decode + binary utils (`utils/`) — pure functions, unit-testable, no hardware needed yet.
2. Light mode, phone-to-phone only, no FEC, no encryption — prove the flashlight→camera loop works at all.
3. Add checksum + basic FEC to Light mode. Add the state machine + UI feedback.
4. Add Sound mode: OFDM/FFT in a Worker, same checksum/FEC discipline.
5. Add `crypto/` — passphrase-derived AES-GCM — wire into both Light and Sound pipelines.
6. Add the desktop screen-grid transmitter + anchor squares + perspective correction.
7. PWA shell: manifest + service worker + offline test (airplane mode, reload, confirm it still boots).
8. Firebase Hosting + GitHub Actions CI.
9. Only after 1–8 are solid: Capacitor `.apk` wrapper + native torch bridge.

Do not start the `.apk` wrapper before the web version is fully working end-to-end — the native bridge only matters for strobe-speed, and there's nothing to speed up if the core protocol isn't reliable yet.
