# workers/

Not built yet — Build Order step 4 (BLUEPRINT.md), extended in step 6.

Belongs here: everything genuinely heavy that must never touch the main
thread — OFDM modulation/demodulation, FFT/IFFT, and (eventually)
Reed-Solomon/LDPC FEC for Sound mode. Light mode's current FEC
(`src/utils/repetitionFec.ts`) is intentionally simple enough to stay on
the main thread for v1; if it's swapped for a stronger code later, move it
here.

Also belongs here (per optional-additions.md #6): `fragmentation.ts` —
splitting long messages into indexed, individually-FEC'd fragments with a
reassembly buffer + timeout, so one bad fragment doesn't force a full
resend.
