import { useEffect, useRef, useState } from 'react';
import { encodeTransmission, HALF_BIT_MS, type Chip } from '../../optical/opticalCodec';
import { acquireTorch, runChipSchedule, type TorchController } from '../../optical/transmitter';
import { ChipPulse } from './ChipPulse';

type SendPhase = 'idle' | 'checking-torch' | 'transmitting' | 'done';

const PULSE_WINDOW = 64;

export function LightSender() {
  const [message, setMessage] = useState('');
  const [phase, setPhase] = useState<SendPhase>('idle');
  const [usingTorch, setUsingTorch] = useState<boolean | null>(null);
  const [screenFlashOn, setScreenFlashOn] = useState(false);
  const [visibleChips, setVisibleChips] = useState<(0 | 1)[]>([]);
  const [progress, setProgress] = useState(0);
  const abortRef = useRef<AbortController | null>(null);
  const torchRef = useRef<TorchController | null>(null);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
      torchRef.current?.stop();
    };
  }, []);

  const handleSend = async () => {
    const text = message.trim();
    if (!text) return;

    setPhase('checking-torch');
    const torch = await acquireTorch();
    torchRef.current = torch;
    setUsingTorch(!!torch);

    const chips: Chip[] = encodeTransmission(text);
    const abortController = new AbortController();
    abortRef.current = abortController;

    setPhase('transmitting');
    setProgress(0);
    setVisibleChips([]);

    await runChipSchedule(
      chips,
      HALF_BIT_MS,
      async (level, index, total) => {
        setVisibleChips((prev) => {
          const next = [...prev, level];
          return next.length > PULSE_WINDOW ? next.slice(next.length - PULSE_WINDOW) : next;
        });
        setProgress(Math.round(((index + 1) / total) * 100));
        if (torch) {
          await torch.setTorch(level === 1);
        } else {
          setScreenFlashOn(level === 1);
        }
      },
      abortController.signal,
    );

    if (torch) {
      await torch.setTorch(false);
      torch.stop();
    } else {
      setScreenFlashOn(false);
    }
    setPhase('done');
  };

  const handleCancel = () => {
    abortRef.current?.abort();
    torchRef.current?.setTorch(false);
    torchRef.current?.stop();
    setScreenFlashOn(false);
    setPhase('idle');
  };

  const isTransmitting = phase === 'transmitting';
  const usesScreenFlash = isTransmitting && usingTorch === false;

  return (
    <div className="panel">
      {usesScreenFlash && <div className={`torch-flash-overlay ${screenFlashOn ? 'on' : ''}`} />}

      <h2 className="section-title">Send with light</h2>
      <p className="section-sub">
        Type a message, then point this device at the receiver. It'll strobe your flashlight — or, on a
        laptop with no torch, flash the screen instead.
      </p>

      <textarea
        className="message-input"
        placeholder="Type your message…"
        value={message}
        onChange={(e) => setMessage(e.target.value)}
        disabled={phase !== 'idle'}
        maxLength={500}
      />

      {phase === 'idle' && (
        <button className="primary-button light-btn" onClick={handleSend} disabled={!message.trim()}>
          Send
        </button>
      )}

      {phase === 'checking-torch' && (
        <button className="primary-button light-btn" disabled>
          Checking for flashlight…
        </button>
      )}

      {isTransmitting && (
        <>
          <button className="secondary-button" onClick={handleCancel}>
            Cancel — {progress}%
          </button>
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
          <button
            className="secondary-button"
            onClick={() => {
              setPhase('idle');
              setMessage('');
              setVisibleChips([]);
            }}
          >
            Send another
          </button>
        </>
      )}
    </div>
  );
}
