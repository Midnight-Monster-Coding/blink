import { useState } from 'react';
import { Home } from './ui/components/Home';
import { RoleSelect } from './ui/components/RoleSelect';
import { LightSender } from './ui/components/LightSender';
import { LightReceiver } from './ui/components/LightReceiver';
import { SoundComingSoon } from './ui/components/SoundComingSoon';

export type Medium = 'light' | 'sound';
type Role = 'sender' | 'receiver';
type View = 'home' | 'role' | 'run';

function App() {
  const [view, setView] = useState<View>('home');
  const [medium, setMedium] = useState<Medium | null>(null);
  const [role, setRole] = useState<Role | null>(null);

  const goHome = () => {
    setView('home');
    setMedium(null);
    setRole(null);
  };

  const chooseMedium = (m: Medium) => {
    setMedium(m);
    setView('role');
  };

  const chooseRole = (r: Role) => {
    setRole(r);
    setView('run');
  };

  return (
    <div className="app-shell">
      <header className="app-header">
        <button className="mark" onClick={goHome}>
          <span className="dot" />
          blink
        </button>
        <span className="tagline">light / sound · zero network</span>
      </header>

      {view === 'home' && <Home onSelect={chooseMedium} />}

      {view === 'role' && medium && (
        <RoleSelect
          mediumLabel={medium === 'light' ? 'Light' : 'Sound'}
          onSelect={chooseRole}
          onBack={goHome}
        />
      )}

      {view === 'run' && medium === 'light' && (
        <div>
          <button
            className="back-link"
            onClick={() => {
              setView('role');
            }}
          >
            ← back
          </button>
          {role === 'sender' ? <LightSender /> : <LightReceiver />}
        </div>
      )}

      {view === 'run' && medium === 'sound' && (
        <div>
          <button className="back-link" onClick={() => setView('role')}>
            ← back
          </button>
          <SoundComingSoon />
        </div>
      )}
    </div>
  );
}

export default App;
