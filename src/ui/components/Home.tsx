import type { Medium } from '../../App';

interface HomeProps {
  onSelect: (medium: Medium) => void;
}

export function Home({ onSelect }: HomeProps) {
  return (
    <div>
      <h2 className="section-title">Choose a medium</h2>
      <p className="section-sub">No accounts, no network, no server. Two devices near each other, talking with light or sound.</p>
      <div className="mode-grid">
        <button className="mode-card light" onClick={() => onSelect('light')}>
          <span className="icon">◐ Light</span>
          <h3>Flashlight / screen</h3>
          <p>Strobe a message to a nearby camera. Works phone-to-phone or phone-to-laptop.</p>
        </button>
        <button className="mode-card sound" onClick={() => onSelect('sound')}>
          <span className="icon">≈ Sound</span>
          <h3>Near-ultrasonic</h3>
          <p>OFDM-modulated audio, 17–20kHz. Coming in a later build step.</p>
        </button>
      </div>
    </div>
  );
}
