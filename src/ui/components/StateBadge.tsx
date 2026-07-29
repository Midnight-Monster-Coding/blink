interface StateBadgeProps {
  phase: string;
  message: string;
}

/** Renders the current transfer-state as a small LED + label, per
 * BLUEPRINT.md Section 6: "Every state has a UI indicator. Never leave the
 * user staring at a blank screen with no feedback." */
export function StateBadge({ phase, message }: StateBadgeProps) {
  return (
    <div className={`state-badge ${phase}`}>
      <span className="led" />
      <span>{message}</span>
    </div>
  );
}
