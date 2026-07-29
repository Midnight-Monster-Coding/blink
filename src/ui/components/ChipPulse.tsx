interface ChipPulseProps {
  chips: (0 | 1)[];
  variant: 'light' | 'sound';
}

/** The signature element: a live strip rendering the *actual* Manchester
 * chip stream as it's transmitted — not a decorative animation, this is
 * literally the bits being blinked or played, scrolling left to right. */
export function ChipPulse({ chips, variant }: ChipPulseProps) {
  return (
    <div className="chip-pulse" aria-hidden="true">
      {chips.map((c, i) => (
        <span key={i} className={`chip ${c ? 'on' : ''} ${variant}-chip`} />
      ))}
    </div>
  );
}
