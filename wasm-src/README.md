# wasm-src/

Not built yet. BLUEPRINT.md's tech stack table calls for WASM (Rust or
C++) for FFT/OFDM/Reed-Solomon so that math runs near-native speed off the
JS main thread. Nothing in the current build (Light mode, repetition FEC)
needs this yet — it becomes worth the toolchain overhead once Sound mode's
OFDM/FFT (Build Order step 4) or a stronger FEC than plain repetition is
in scope. Until then, keep the logic in `src/workers/` as plain
TypeScript; don't reach for WASM prematurely.
