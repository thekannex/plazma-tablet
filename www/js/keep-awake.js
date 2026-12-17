// Ekranı açık tutma: tablet makineye (FluidNC kartına) USB ile bağlıyken ya da tabletin kesimi sürerken
// ekran kapanmaz. Kablo çıkınca ve kesim yokken Android'in normal ekran zaman aşımı geri gelir.
// Tablet karta bağlıyken şarj olmadığı için Android'in "şarjdayken uyanık kal" ayarı işe yaramaz.
import { setKeepAwake } from './native.js';

const JOB_STATES = new Set(['uploading', 'starting', 'running', 'pausing']);

// connected: USB portu açık (kart takılı); runnerState: JobRunner durumu
export function wantAwake({ connected, runnerState }) {
  return !!connected || JOB_STATES.has(runnerState);
}

// session 'change' ve runner 'change' olaylarında yeniden bakar; yalnız değer değişince yerel tarafa yazar
export function attachKeepAwake(app, set = setKeepAwake) {
  let cur = null;
  const update = () => {
    const on = wantAwake({ connected: app.session?.connected, runnerState: app.runner?.state });
    if (on === cur) return;
    cur = on;
    set(on);
  };
  app.session?.addEventListener('change', update);
  app.runner?.addEventListener('change', update);
  update();
  return () => {
    app.session?.removeEventListener('change', update);
    app.runner?.removeEventListener('change', update);
  };
}
