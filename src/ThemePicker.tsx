import { useState } from 'react';
import { api, type Theme } from './api';
import { Icon } from './icons';
import { applyTheme, resolvedTheme, THEMES, useStore } from './store';

export function ThemePicker() {
  const store = useStore();
  const [pending, setPending] = useState<Theme | null>(null);
  const [error, setError] = useState<string | null>(null);
  const saved = resolvedTheme(store.settings.theme);
  const select = async (theme: Theme) => {
    if (pending || theme === saved) return;
    setPending(theme);
    setError(null);
    applyTheme(theme);
    try {
      await api('/settings', { method: 'PUT', json: { theme } });
      await store.refresh();
      store.toast('Tema salvato');
    } catch (err) {
      applyTheme(saved);
      setError((err as Error).message);
    } finally {
      setPending(null);
    }
  };

  return (
    <div className="theme-picker" role="group" aria-label="Tema">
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
  );
}
