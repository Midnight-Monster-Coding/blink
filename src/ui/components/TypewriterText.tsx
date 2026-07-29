import { useEffect, useState } from 'react';

interface TypewriterTextProps {
  text: string;
  speedMs?: number;
}

/** Reveals `text` one character at a time, per BLUEPRINT.md's described
 * receive UX. Restarts whenever `text` changes to a new value. */
export function TypewriterText({ text, speedMs = 18 }: TypewriterTextProps) {
  const [shown, setShown] = useState('');

  useEffect(() => {
    setShown('');
    if (!text) return;
    let i = 0;
    const id = setInterval(() => {
      i += 1;
      setShown(text.slice(0, i));
      if (i >= text.length) clearInterval(id);
    }, speedMs);
    return () => clearInterval(id);
  }, [text, speedMs]);

  const done = shown.length === text.length;

  return (
    <div className="typewriter-output">
      {shown}
      {!done && <span className="cursor" />}
    </div>
  );
}
