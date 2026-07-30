import { useEffect, useRef, useState } from 'react';
import { startOpticalReceiver, type ReceiveStatus, type OpticalReceiverHandle } from '../../optical/receiver';
import { StateBadge } from './StateBadge';
import { TypewriterText } from './TypewriterText';

export function LightReceiver() {
  const videoRef = useRef<HTMLVideoElement>(null);
  const handleRef = useRef<OpticalReceiverHandle | null>(null);
  const [status, setStatus] = useState<ReceiveStatus>({ phase: 'idle', message: 'Ready to listen.' });
  const [result, setResult] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let cancelled = false;

    (async () => {
      if (!videoRef.current) return;
      const handle = await startOpticalReceiver(videoRef.current, {
        onStatus: (s) => {
          if (!cancelled) setStatus(s);
        },
        onResult: (r) => {
          if (cancelled) return;
          if (r.status === 'success' && r.text !== undefined) setResult(r.text);
        },
      });
      if (!cancelled) handleRef.current = handle;
      else handle.stop();
    })();

    return () => {
      cancelled = true;
      handleRef.current?.stop();
    };
  }, [attempt]);

  const retry = () => {
    setResult(null);
    setStatus({ phase: 'idle', message: 'Ready to listen.' });
    setAttempt((a) => a + 1);
  };

  const stopListening = () => {
    handleRef.current?.stop();
    setStatus({ phase: 'failed', message: 'Stopped.' });
  };

  const isListening = status.phase === 'requesting-permission' || status.phase === 'syncing' || status.phase === 'validating';

  return (
    <div className="panel">
      <h2 className="section-title">Receive with light</h2>
      <p className="section-sub">Point the camera at the sender's flashlight or screen and hold steady.</p>

      <div className="camera-frame">
        {/* eslint-disable-next-line jsx-a11y/media-has-caption */}
        <video ref={videoRef} autoPlay playsInline muted />
        <div className="aim-box" />
      </div>

      <StateBadge phase={status.phase} message={status.message} />

      {result !== null && <TypewriterText text={result} />}

      {isListening && (
        <button className="secondary-button" onClick={stopListening}>
          Stop
        </button>
      )}

      {status.phase === 'failed' && (
        <button className="secondary-button" onClick={retry}>
          Try again
        </button>
      )}
    </div>
  );
}
