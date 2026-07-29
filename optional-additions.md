# Blink — Optional Additions (sourced from reviewing bitchat)

I read through `bitchat-main` (Jack Dorsey's Bluetooth-mesh chat app — Swift/iOS/macOS). It's a different transport (BLE mesh vs. our light/sound), so most of it doesn't transfer directly — mesh routing, gossip sync, Nostr relay bridging, and BLE-specific fragment scheduling are all solving problems Blink doesn't have. But six of its ideas are genuinely good, portable, and **not currently in `BLUEPRINT.md`**. This file adds them, with real code adapted to Blink's actual stack (TypeScript/Web Crypto, not Swift).

Each section says: what bitchat does, why it's worth stealing, where it plugs into the Blink pipeline from `BLUEPRINT.md`, and the code.

---

## 1. Message Padding (traffic-length obfuscation)

**What bitchat does:** before encrypting a Noise frame, it pads the plaintext up to the next fixed bucket size (256/512/1024/2048 bytes) using PKCS#7-style padding — every pad byte's value equals the pad length, so `unpad` can verify it wasn't accidental. Source: `BitFoundation/MessagePadding.swift`.

**Why Blink wants this:** Blink's whole pitch is "nobody but the two people looking/listening can read this." But message *length* itself leaks information even through an encrypted channel — a 3-symbol OFDM burst vs. a 40-symbol one tells an eavesdropper roughly how long the message was, even without decoding it. Padding to fixed buckets removes that leak, and it's nearly free to add since we already compress+encrypt before FEC.

**Where it plugs in:** `src/crypto/` — insert between "Encrypt" and "Forward Error Correction" in both the Light and Sound sender pipelines (Section 3 of the blueprint).

```ts
// src/crypto/padding.ts

const BLOCK_SIZES = [256, 512, 1024, 2048];

/** Pad ciphertext up to targetSize using PKCS#7-style padding.
 *  Every pad byte equals the pad length (so unpad can verify it). */
export function pad(data: Uint8Array, targetSize: number): Uint8Array {
  if (data.length >= targetSize) return data;
  const paddingNeeded = targetSize - data.length;
  // Pad length must fit in a single byte (0-255). If the gap is bigger than
  // that, emit unpadded rather than pad to a smaller bucket.
  if (paddingNeeded <= 0 || paddingNeeded > 255) return data;

  const padded = new Uint8Array(targetSize);
  padded.set(data, 0);
  padded.fill(paddingNeeded, data.length); // fill tail with the pad length itself
  return padded;
}

export function unpad(data: Uint8Array): Uint8Array {
  if (data.length === 0) return data;
  const padLen = data[data.length - 1];
  if (padLen <= 0 || padLen > data.length) return data;

  const start = data.length - padLen;
  for (let i = start; i < data.length; i++) {
    if (data[i] !== padLen) return data; // tail doesn't match — not real padding
  }
  return data.slice(0, start);
}

/** Pick the smallest bucket that fits this ciphertext + AES-GCM's 16-byte tag. */
export function optimalBlockSize(plaintextLength: number): number {
  const withTagOverhead = plaintextLength + 16;
  for (const size of BLOCK_SIZES) {
    if (withTagOverhead <= size) return size;
  }
  // Larger than the biggest bucket — don't pad, it's getting fragmented
  // anyway (see Section 6 below), and fragment count itself becomes the
  // length signal at that point, which is unavoidable.
  return plaintextLength;
}
```

Call site in the sender pipeline:

```ts
const ciphertext = await encrypt(compressed, sessionKey);       // Section 5 of BLUEPRINT.md
const targetSize = optimalBlockSize(ciphertext.length);
const paddedCiphertext = pad(ciphertext, targetSize);
const fecEncoded = reedSolomonEncode(paddedCiphertext);          // Section 3/6 of BLUEPRINT.md
```

And on the receiver, `unpad()` runs immediately after decrypt, before decompress.

---

## 2. Safety-Number / Fingerprint Verification (MITM protection for the ECDH mode)

**What bitchat does:** every peer-to-peer Noise session is backed by an identity key, and bitchat surfaces a human-comparable fingerprint so two users can verify out-of-band that they're really talking to each other and not a relay-in-the-middle. (See `NoiseSession.swift` / `VerificationService.swift` / `VouchAttestation.swift` for the fuller trust-on-first-use + vouching system — Blink only needs the simple fingerprint-compare piece, not bitchat's full social web-of-trust layer.)

**Why Blink wants this:** `BLUEPRINT.md` Section 5 already proposes an optional ECDH handshake mode. The one gap in that plan: nothing stops a third phone from also picking up the optical/acoustic handshake burst and inserting itself. A short, human-readable fingerprint that both screens display — and that the two users read aloud or glance at before trusting the session — closes that gap almost for free.

**Where it plugs in:** `src/crypto/` — right after ECDH key derivation, before the first real message is allowed to send.

```ts
// src/crypto/fingerprint.ts

/** Derive a short, human-comparable code from a shared ECDH secret.
 *  Both devices compute this independently — if they match, there was no
 *  man-in-the-middle on the handshake. */
export async function computeFingerprint(sharedKey: CryptoKey): Promise<string> {
  const raw = await crypto.subtle.exportKey('raw', sharedKey);
  const hash = await crypto.subtle.digest('SHA-256', raw);
  const bytes = new Uint8Array(hash).slice(0, 6); // 6 bytes -> 3 groups of 3 digits

  const groups: string[] = [];
  for (let i = 0; i < bytes.length; i += 2) {
    const value = (bytes[i] << 8) | bytes[i + 1];
    groups.push(String(value % 1000).padStart(3, '0'));
  }
  return groups.join(' - '); // e.g. "482 - 019 - 733"
}
```

UI requirement to go with it: after the ECDH handshake completes, **both** devices show this code on screen and a "Codes match? [Confirm]" button. Messages stay in a `pending-verification` state (don't render as delivered, don't auto-decrypt future messages) until the user taps confirm. This is the same trust model as Signal's "safety numbers," adapted to a two-device, no-server context.

---

## 3. Panic Wipe (emergency data clear)

**What bitchat does:** a triple-tap gesture instantly wipes session keys, message history, and local caches — `panicClearAllData()` in `ChatViewModel.swift`. It's built for situations where the user needs to destroy evidence of the conversation fast.

**Why Blink wants this:** Blink is explicitly pitched as an air-gapped, no-server communication tool — the kind of thing people reach for specifically because they don't want a message to be traceable. That use case deserves the same "get me out fast" affordance. It's a small addition with an outsized trust payoff.

**Where it plugs in:** `src/crypto/` + a gesture handler in `src/ui/`.

```ts
// src/crypto/panicWipe.ts

interface BlinkSessionState {
  sessionKey: CryptoKey | null;
  derivedSecret: ArrayBuffer | null;
  messageHistory: unknown[];
  transferState: string;
}

export async function panicWipe(state: BlinkSessionState): Promise<void> {
  // 1. Drop everything held in memory first — this is the part that matters
  // most and can't fail.
  state.sessionKey = null;
  state.derivedSecret = null;
  state.messageHistory.length = 0;
  state.transferState = 'idle';

  // 2. Best-effort clear of anything the service worker or IndexedDB cached.
  // Never let a storage error block the in-memory wipe above — that part
  // already succeeded by the time we get here.
  try {
    if ('caches' in window) {
      const names = await caches.keys();
      await Promise.all(names.map((n) => caches.delete(n)));
    }
    if ('databases' in indexedDB) {
      const dbs = await indexedDB.databases();
      dbs.forEach((db) => db.name && indexedDB.deleteDatabase(db.name));
    }
  } catch {
    // swallow — wipe already succeeded where it counts
  }
}
```

```ts
// src/ui/components/PanicTrigger.ts — bind to triple-tap on the header/logo
let tapCount = 0;
let tapTimer: ReturnType<typeof setTimeout> | null = null;

export function registerPanicTrigger(onPanic: () => void, element: HTMLElement) {
  element.addEventListener('click', () => {
    tapCount += 1;
    if (tapTimer) clearTimeout(tapTimer);
    tapTimer = setTimeout(() => { tapCount = 0; }, 600); // 3 taps within 600ms
    if (tapCount >= 3) {
      tapCount = 0;
      onPanic();
    }
  });
}
```

---

## 4. Delivery Confirmation (ACK burst back through the same channel)

**What bitchat does:** a `DeliveryStatus` enum (`sending → sent → delivered → read`) so the sender's UI reflects real confirmation, not just "I transmitted it." Source: `BitFoundation/DeliveryStatus.swift`.

**Why Blink wants this:** `BLUEPRINT.md` Section 6 already has a per-transfer state machine (`idle → syncing → receiving → validating → success/failed`), but that only describes the **receiver's** state. The sender currently has no way to know the message actually arrived intact — it just fires the burst and hopes. Since Sound mode has a speaker *and* a mic on both ends, we can close the loop cheaply: the receiver, immediately after its checksum passes, transmits a tiny fixed ACK burst back, and the sender listens for it right after transmitting.

**Where it plugs in:** `src/audio/` (new: a short, fixed, always-the-same ACK tone/OFDM symbol so it's cheap to detect) + `src/utils/deliveryStatus.ts`.

```ts
// src/utils/deliveryStatus.ts

export type DeliveryStatus =
  | { kind: 'sending' }
  | { kind: 'sent' }               // burst finished transmitting
  | { kind: 'delivered'; at: number } // ACK burst received back
  | { kind: 'failed'; reason: string };
```

```ts
// src/audio/ack.ts
// A fixed, short, single-tone burst used only for ACKs — deliberately NOT
// run through the full OFDM/FEC pipeline, since it just needs to be
// "present or absent," not carry a payload.

const ACK_FREQUENCY_HZ = 19_500; // just above the data band, easy to isolate
const ACK_DURATION_MS = 150;

export function playAckBurst(audioContext: AudioContext): void {
  const osc = audioContext.createOscillator();
  osc.frequency.value = ACK_FREQUENCY_HZ;
  osc.connect(audioContext.destination);
  osc.start();
  osc.stop(audioContext.currentTime + ACK_DURATION_MS / 1000);
}

/** Call right after checksum validation succeeds on the receiver. */
export function sendAckOnSuccess(audioContext: AudioContext, checksumOk: boolean): void {
  if (checksumOk) playAckBurst(audioContext);
}

/** Sender: after transmitting, briefly listen for the ACK tone before
 *  marking the message 'delivered'. Runs in a Worker/AudioWorklet per
 *  BLUEPRINT.md Section 4 — never on the main thread. */
export function listenForAck(
  analyser: AnalyserNode,
  sampleRate: number,
  timeoutMs = 2000,
): Promise<boolean> {
  return new Promise((resolve) => {
    const bufferLength = analyser.frequencyBinCount;
    const data = new Uint8Array(bufferLength);
    const binHz = sampleRate / analyser.fftSize;
    const targetBin = Math.round(ACK_FREQUENCY_HZ / binHz);

    const start = performance.now();
    function poll() {
      analyser.getByteFrequencyData(data);
      if (data[targetBin] > 180) { // strong energy at the ACK bin
        resolve(true);
        return;
      }
      if (performance.now() - start > timeoutMs) {
        resolve(false);
        return;
      }
      requestAnimationFrame(poll);
    }
    poll();
  });
}
```

Light mode gets the same idea with a single "ACK blink" (one full on/off cycle) from the receiver's screen/torch instead of a tone — same principle, different medium.

---

## 5. Structured Packet Header (version, type, TTL/flags, length, checksum)

**What bitchat does:** every packet gets a small fixed binary header before the payload — version, type, TTL, timestamp, flags, payload length — so both sides can parse frames unambiguously and reject malformed ones early. Source: `BitFoundation/BinaryProtocol.swift`.

**Why Blink wants this:** right now `BLUEPRINT.md` treats "the message" as one opaque blob going through compress → encrypt → pad → FEC → modulate. That's fine for v1, but the moment we add ACKs (#4 above) and fragmentation (#6 below), the receiver needs a reliable way to tell "this is a data fragment" from "this is an ACK" from "this is a handshake burst" (#2 above) before it even tries to decode the payload. A tiny structured header solves that cleanly and costs almost nothing in an already-slow channel.

**Where it plugs in:** `src/utils/` — new file, used as the very first stage of encoding, wrapping the padded ciphertext before FEC.

```ts
// src/utils/packetHeader.ts

export enum PacketType {
  DATA = 0x01,
  FRAGMENT = 0x02,
  ACK = 0x03,
  HANDSHAKE = 0x04,
}

export interface BlinkPacket {
  version: number;      // protocol version, currently 1
  type: PacketType;
  flags: number;         // bit 0: compressed, bit 1: fragmented, bit 2: encrypted
  payloadLength: number; // up to 65535
  payload: Uint8Array;
  checksum: number;      // CRC32 of payload, computed after all transforms
}

const HEADER_SIZE = 8; // version(1) + type(1) + flags(1) + length(2) + checksum(3, truncated CRC)

export function encodeHeader(packet: Omit<BlinkPacket, 'payload'>): Uint8Array {
  const header = new Uint8Array(HEADER_SIZE);
  const view = new DataView(header.buffer);
  header[0] = packet.version;
  header[1] = packet.type;
  header[2] = packet.flags;
  view.setUint16(3, packet.payloadLength, false); // big-endian, matches bitchat's network byte order convention
  // Truncated 3-byte checksum is enough for this use case — full 4-byte CRC32
  // is overkill when FEC already handles bit-level corruption; this checksum
  // only needs to catch "wrong packet type got routed here."
  header[5] = (packet.checksum >>> 16) & 0xff;
  header[6] = (packet.checksum >>> 8) & 0xff;
  header[7] = packet.checksum & 0xff;
  return header;
}

export function decodeHeader(bytes: Uint8Array): Omit<BlinkPacket, 'payload'> | null {
  if (bytes.length < HEADER_SIZE) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return {
    version: bytes[0],
    type: bytes[1] as PacketType,
    flags: bytes[2],
    payloadLength: view.getUint16(3, false),
    checksum: (bytes[5] << 16) | (bytes[6] << 8) | bytes[7],
  };
}

export function crc32(data: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < data.length; i++) {
    crc ^= data[i];
    for (let j = 0; j < 8; j++) {
      crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}
```

The receiver reads these 8 bytes first — before running FFT/demod on the rest — to know what kind of burst just arrived and how many bytes to expect, instead of trying to blindly decode everything as a data message.

---

## 6. Fragmentation for Long Messages

**What bitchat does:** large payloads get split into indexed fragments (`index`, `total`, original type, fragment data) and reassembled in a buffer keyed by sender+message ID, with a timeout so incomplete transfers eventually get discarded instead of leaking memory forever. Source: `BLEFragmentAssemblyBuffer.swift`, `BLEOutboundFragmentPlanner.swift`.

**Why Blink wants this:** Light and Sound are both slow, lossy channels — a long text message sent as one giant OFDM/optical burst means one bad moment of noise or hand-shake corrupts the *entire* message, and the whole thing has to be resent from scratch. Splitting into small fragments, each with its own FEC and checksum, means a single bad fragment can be retransmitted alone instead of the whole message — a meaningful reliability win for exactly the noisy, physical-world conditions this app runs in.

**Where it plugs in:** `src/workers/` — sits between FEC/encryption and modulation on send, and between demodulation and decrypt/decompress on receive.

```ts
// src/workers/fragmentation.ts

const MAX_FRAGMENT_BYTES = 64; // tune against real-world Light/Sound throughput from BLUEPRINT.md Section 3

export interface Fragment {
  messageId: number;   // random ID shared by all fragments of one message
  index: number;
  total: number;
  data: Uint8Array;
}

export function splitIntoFragments(payload: Uint8Array, messageId: number): Fragment[] {
  const total = Math.ceil(payload.length / MAX_FRAGMENT_BYTES);
  const fragments: Fragment[] = [];
  for (let index = 0; index < total; index++) {
    const start = index * MAX_FRAGMENT_BYTES;
    const end = Math.min(start + MAX_FRAGMENT_BYTES, payload.length);
    fragments.push({ messageId, index, total, data: payload.slice(start, end) });
  }
  return fragments;
}

/** Reassembles fragments for one in-flight message. One instance per
 *  concurrent transfer; drop it (or let it expire) once done. */
export class FragmentAssemblyBuffer {
  private received = new Map<number, Uint8Array>();
  private total: number | null = null;
  private readonly deadline: number;

  constructor(private readonly timeoutMs = 10_000) {
    this.deadline = performance.now() + timeoutMs;
  }

  /** Returns the reassembled payload once every fragment has arrived, else null. */
  addFragment(fragment: Fragment): Uint8Array | null {
    if (performance.now() > this.deadline) return null; // stale transfer — caller should discard and signal 'failed'
    this.total = fragment.total;
    this.received.set(fragment.index, fragment.data);

    if (this.received.size < this.total) return null;

    const parts: Uint8Array[] = [];
    for (let i = 0; i < this.total; i++) {
      const part = this.received.get(i);
      if (!part) return null; // gap — still waiting on a fragment or a retransmit
      parts.push(part);
    }
    const totalLength = parts.reduce((sum, p) => sum + p.length, 0);
    const result = new Uint8Array(totalLength);
    let offset = 0;
    for (const part of parts) {
      result.set(part, offset);
      offset += part.length;
    }
    return result;
  }

  missingIndices(): number[] {
    if (this.total === null) return [];
    const missing: number[] = [];
    for (let i = 0; i < this.total; i++) {
      if (!this.received.has(i)) missing.push(i);
    }
    return missing;
  }
}
```

Each fragment gets wrapped in its own `BlinkPacket` header (#5 above, `type: PacketType.FRAGMENT`), and each is individually FEC-protected. If `missingIndices()` isn't empty after the sender finishes its burst sequence, the UI can prompt "some parts didn't arrive — retry?" and only re-send the missing fragment indices, not the whole message.

---

## Where This Leaves `BLUEPRINT.md`

Nothing above changes the core architecture, the tech stack, the folder structure, or the build order in `BLUEPRINT.md` — these are additive hardening features, not replacements. Suggested slotting if you want to fold them in later:

- **#1 Padding** and **#5 Packet Header** → fold into Build Order step 3 ("Add checksum + basic FEC") since they live right next to the checksum logic already.
- **#6 Fragmentation** → fold into Build Order step 4 (Sound mode), since long-message reliability matters most there.
- **#4 ACK/Delivery status** → do this after step 4 as well, once both Light and Sound send/receive loops exist.
- **#2 Fingerprint verification** → fold into Build Order step 5 ("Add crypto/"), directly alongside the ECDH handshake mode already planned there.
- **#3 Panic wipe** → cheap, standalone, can be added any time after step 5 (`crypto/` exists) — no dependency on the others.

Nothing here is required for a working v1. Padding, packet headers, and panic wipe are the highest value-for-effort of the six if you only want to add a couple.
