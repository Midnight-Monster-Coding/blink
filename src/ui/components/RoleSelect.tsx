interface RoleSelectProps {
  mediumLabel: string;
  onSelect: (role: 'sender' | 'receiver') => void;
  onBack: () => void;
}

export function RoleSelect({ mediumLabel, onSelect, onBack }: RoleSelectProps) {
  return (
    <div>
      <button className="back-link" onClick={onBack}>
        ← back
      </button>
      <h2 className="section-title">{mediumLabel}</h2>
      <p className="section-sub">Is this device sending or receiving?</p>
      <div className="role-grid">
        <button className="role-button" onClick={() => onSelect('sender')}>
          Send
        </button>
        <button className="role-button" onClick={() => onSelect('receiver')}>
          Receive
        </button>
      </div>
    </div>
  );
}
