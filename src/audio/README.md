# audio/

Not built yet — Build Order step 4 (BLUEPRINT.md).

Belongs here: Web Audio API oscillator/AudioContext setup, mic capture via
getUserMedia, AnalyserNode wiring, and the ACK tone burst described in
optional-additions.md #4 (`ack.ts`). The actual OFDM modulation/demodulation
math (constellation mapping, IFFT/FFT, cyclic prefix) belongs in
`src/workers/`, not here — this folder is I/O only, per the blueprint's
"never do FFT/OFDM on the main thread" rule.
