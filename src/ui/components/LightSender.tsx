import { useEffect, useMemo, useRef, useState } from 'react';
import { encodeTransmission, estimateDurationMs, HALF_BIT_MS, type Chip } from '../../optical/opticalCodec';
import { acquireTorch, runChipSchedule, type TorchController } from '../../optical/transmitter';
import { ChipPulse } from './ChipPulse';

type SendPhase = 'idle' | 'checking-torch' | 'transmitting' | 'done';

const PULSE_WINDOW = 64;
// How often (in chips) we update the on-screen trace/progress. The flash
// itself is updated on *every* chip via a direct DOM write below — this
// throttle only applies to the decorative React-rendered parts, so a big
// ChipPulse re-render can never delay the actual signal.
const UI_UPDATE_EVERY_N_CHIPS = 2;

export function LightSender() {
  const [message, setMessage] = useState('');
  const [phase, setPhase] = useState<SendPhase>('idle');
  const [usingTorch, setUsingTorch] = useState<boolean | null>(null);
  const [torchWarning, setTorchWarning] = useState(false);
  const [visibleChips, setVisibleChips] = useState<(0 | 1)[]>([]);
  const [progress, setProgress] = useState(0);
  const abortRef = useRef<AbortController | null>(null);
  const torchRef = useRef<TorchController | null>(null);
  // The flash overlay is mutated directly through this ref, bypassing
  // React state entirely. Going through setState + re-render for every
  // single 100ms chip ties the *signal itself* to however fast React
  // happens to reconcile the rest of the tree (progress text, the 64-node
  // chip trace, etc). On slower/mobile hardware that reconciliation can
  // occasionally take long enough to blur or drop a toggle — which reads
  // to the receiving camera as a garbled or missing chip. Writing
  // `style.backgroundColor` straight to the DOM makes each toggle paint
  // as soon as the browser can, independent of anything else re-rendering.
  const flashRef = useRef<HTMLDivElement | null>(null);

  const cleanupTorch = () => {
    torchRef.current?.setTorch(false).catch(() => {});
    torchRef.current?.stop();
    torchRef.current = null;
  };

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
      cleanupTorch();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const setFlash = (on: boolean) => {
    if (flashRef.current) {
      flashRef.current.style.backgroundColor = on ? '#fff' : '#000';
    }
  };

  const estimatedSeconds = useMemo(() => {
    const text = message.trim();
    if (!text) return 0;
    return Math.ceil(estimateDurationMs(encodeTransmission(text)) / 1000);
  }, [message]);

  const handleSend = async () => {
    const text = message.trim();
    if (!text) return;

    setPhase('checking-torch');
    setTorchWarning(false);

    // Watchdog: no matter what goes wrong below (a hung permission prompt,
    // a torch call that never settles, an unexpected exception), this
    // guarantees the transmission is force-stopped and the UI unstuck
    // rather than blinking or sitting "checking…" forever. Duration is the
    // full expected transmit time plus generous slack for the torch
    // self-test and any retries.
    const chips: Chip[] = encodeTransmission(text);
    const expectedMs = chips.length * HALF_BIT_MS;
    const watchdog = setTimeout(
      () => {
        abortRef.current?.abort();
      },
      expectedMs + 8000,
    );

    const abortController = new AbortController();
    abortRef.current = abortController;

    try {
      const torch = await acquireTorch();
      if (abortController.signal.aborted) {
        torch?.stop();
        return;
      }
      torchRef.current = torch;
      setUsingTorch(!!torch);

      setPhase('transmitting');
      setProgress(0);
      setVisibleChips([]);
      setFlash(false);

      await runChipSchedule(
        chips,
        HALF_BIT_MS,
        async (level, index, total) => {
          if (torch) {
            await torch.setTorch(level === 1);
          } else {
            setFlash(level === 1);
          }
          if (index % UI_UPDATE_EVERY_N_CHIPS === 0 || index === total - 1) {
            setVisibleChips((prev) => {
              const next = [...prev, level];
              return next.length > PULSE_WINDOW ? next.slice(next.length - PULSE_WINDOW) : next;
            });
            setProgress(Math.round(((index + 1) / total) * 100));
          }
        },
        abortController.signal,
      );

      if (torch?.hasFailed()) setTorchWarning(true);
    } finally {
      clearTimeout(watchdog);
      setFlash(false);
      cleanupTorch();
      setPhase((p) => (p === 'transmitting' ? 'done' : p === 'checking-torch' ? 'idle' : p));
    }
  };

  const handleCancel = () => {
    abortRef.current?.abort();
    setFlash(false);
    cleanupTorch();
    setPhase('idle');
  };

  const isBusy = phase === 'checking-torch' || phase === 'transmitting';
  const isTransmitting = phase === 'transmitting';
  const usesScreenFlash = isTransmitting && usingTorch === false;

  return (
    <div className="panel">
      <div
        ref={flashRef}
        className="torch-flash-overlay"
        style={{ display: usesScreenFlash ? 'block' : 'none' }}
      />

      <h2 className="section-title">Send with light</h2>
      <p className="section-sub">
        Type a message, then point this device at the receiver. It'll strobe your flashlight — or, on a
        laptop with no torch, flash the screen instead.
      </p>

      <textarea
        className="message-input"
        placeholder="Type your message… (Enter to send, Shift+Enter for a new line)"
        value={message}
        onChange={(e) => setMessage(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault();
            if (phase === 'idle' && message.trim()) handleSend();
          }
        }}
        disabled={phase !== 'idle'}
        maxLength={500}
      />

      {phase === 'idle' && (
        <>
          <button className="primary-button light-btn" onClick={handleSend} disabled={!message.trim()}>
            Send
          </button>
          {estimatedSeconds > 0 && (
            <p className="hint">
              Estimated send time: ~{estimatedSeconds}s (light transmission has fixed protocol overhead,
              so even short messages take a while — hold both devices steady for the whole time).
            </p>
          )}
        </>
      )}

      {isBusy && (
        <>
          <button className="secondary-button" onClick={handleCancel}>
            {phase === 'checking-torch' ? 'Cancel' : `Stop — ${progress}%`}
          </button>
          {phase === 'checking-torch' && <p className="hint">Checking for a flashlight…</p>}
        </>
      )}

      {isTransmitting && (
        <>
          <ChipPulse chips={visibleChips} variant="light" />
          <p className="hint">
            {usingTorch ? 'Strobing flashlight' : 'Flashing screen'} at{' '}
            {Math.round(1000 / HALF_BIT_MS)} chips/sec — hold steady, keep it pointed at the receiver's
            camera.
          </p>
        </>
      )}

      {phase === 'done' && (
        <>
          <div className="state-badge success">
            <span className="led" />
            <span>Transmission finished</span>
          </div>
          {torchWarning && (
            <p className="hint">
              Note: the flashlight stopped responding partway through — if the receiver didn't pick this
              up, try again; it should fall back more reliably next time.
            </p>
          )}
          <button
            className="secondary-button"
            onClick={() => {
              setPhase('idle');
              setMessage('');
              setVisibleChips([]);
              setTorchWarning(false);
            }}
          >
            Send another
          </button>
        </>
      )}
    </div>
  );
}
