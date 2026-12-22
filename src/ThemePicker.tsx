import { useState } from 'react';
import type { Theme } from './api';
import { Icon } from './icons';
import { applyTheme, refreshTheme, resolvedTheme, THEMES, useStore } from './store';
import { isEvening, phoneDark, readEvening, saveEvening, type Evening } from './evening';
import { Toggle } from './ui';

export function ThemePicker() {
  const store = useStore();
  const [pending, setPending] = useState<Theme | null>(null);
  const [error, setError] = useState<string | null>(null);
  const saved = resolvedTheme(store.settings.theme);
  const [evening, setEveningState] = useState(readEvening);
  const setEvening = (next: Evening) => { setEveningState(next); saveEvening(next); refreshTheme(); };
  const select = async (theme: Theme) => {
    if (pending || theme === saved) return;
    setPending(theme);
    setError(null);
    applyTheme(theme);
    try {
      await store.saveAppearance({ theme });
      store.toast(evening.on && isEvening(new Date(), phoneDark()) ? 'Tema del giorno salvato: ora vedi quello della sera' : 'Tema salvato');
    } catch (err) {
      applyTheme(saved);
      setError((err as Error).message);
    } finally {
      setPending(null);
    }
  };

  return (
    <div className="stack" style={{ gap: 10 }}>
    {evening.on && <span className="muted" style={{ fontSize: 13 }}>Tema del giorno</span>}
    <div className="theme-picker" role="group" aria-label={evening.on ? 'Tema del giorno' : 'Tema'}>
      {THEMES.map(([theme, name]) => {
        const checked = theme === (pending ?? saved);
        return (
          <button type="button" key={theme} data-preview={theme} aria-pressed={checked} disabled={pending !== null}
            onClick={() => select(theme)}>
            <span className="theme-swatch" aria-hidden="true"><i /><i /></span>
            <span className="theme-name">
              <span>{name}{theme === 'aqua1' && <small> · Classico</small>}</span>
              {checked && <Icon name="check" size={16} />}
            </span>
          </button>
        );
      })}
      {error && <p className="error" role="alert">{error}</p>}
    </div>
    <div className="evening-box">
      <div className="row between">
        <span className="stack" style={{ gap: 2 }}><b>Cambia da solo la sera</b>
          <small className="muted">Dalle 18:30 alle 6:30, oppure quando il telefono passa allo scuro. Vale su questo dispositivo.</small></span>
        <Toggle on={evening.on} label="Cambia tema da solo la sera" onChange={(on) => setEvening({ ...evening, on })} />
      </div>
      {evening.on && (
        <label className="field"><span>Tema della sera</span>
          <select className="input" value={evening.theme} onChange={(e) => setEvening({ ...evening, theme: e.target.value as Theme })}>
            {THEMES.map(([k, name]) => <option key={k} value={k}>{name}</option>)}
          </select>
        </label>
      )}
    </div>
    </div>
  );
}
