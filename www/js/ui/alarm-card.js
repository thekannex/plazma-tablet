// Alarm kartı: makine ALARM'dayken çizimin üstünde durur; nedenini ve ne yapılacağını söyler.
import { h } from './dom.js';
import { alarmInfo, alarmLine, pressedPins } from '../fluidnc/alarms.js';

export function createAlarmCard(app) {
  const title = h('h3', {});
  const why = h('p', {});
  const pins = h('p', { class: 'al-pins' });
  const fix = h('p', { class: 'al-fix' });
  const reset = h('button', { class: 'btn', onclick: () => app.softReset() }, 'Sıfırla');
  const zero = h('button', { class: 'btn', onclick: () => { app.fb?.press(); app.layout?.select('zero'); } }, 'Home / Kilit aç');
  const hide = h('button', { class: 'btn', onclick: () => { app.fb?.press(); hidden = true; update(); } }, 'Gizle');
  const reboot = h('button', { class: 'btn', hidden: true, onclick: () => { app.fb?.press(); app.session.sendLine('$Bye'); } }, 'Kartı yeniden başlat');
  const el = h('div', { id: 'alarmcard', role: 'alert', hidden: true }, title, why, pins, fix,
    h('div', { class: 'al-btns' }, reboot, reset, zero, hide));
  let hidden = false;
  let sig = '';

  function update() {
    const s = app.session;
    // Kart çöküp ayarsız açıldı: alarmdan önce gelir, gizlenemez
    if (s.live && s.noConfig) {
      el.hidden = false;
      sig = 'noconfig';
      title.textContent = 'Kart çöktü ve ayarsız açıldı';
      why.textContent = 'Makinedeki kart yeniden başladı ve ayar dosyasını yüklemedi. Bu halde komutlara "ok" der ama motorlar, Home ve torç çalışmaz.';
      pins.hidden = true;
      fix.textContent = 'Kartı yeniden başlatın (aşağıdaki tuş ya da gücünü kapatıp açın), sonra Home yapın. Kesim sırasında olduysa iş baştan başlatılır.';
      reset.hidden = true; zero.hidden = true; hide.hidden = true; reboot.hidden = false;
      return;
    }
    reboot.hidden = true; hide.hidden = false;
    const on = s.live && s.status?.state === 'Alarm';
    if (!on) { if (s.live) hidden = false; el.hidden = true; return; }
    el.hidden = hidden;
    const i = alarmInfo(s.alarmCode);
    const p = i.pins ? pressedPins(s.status.pins) : '';
    const next = i.code + '|' + p;
    if (next === sig) return;
    sig = next;
    title.textContent = alarmLine(i.code);
    why.textContent = i.why;
    pins.textContent = p ? `Şu an basılı görünen: ${p}` : '';
    pins.hidden = !p;
    fix.textContent = i.fix;
    reset.hidden = !(i.reset || i.code == null);
    zero.hidden = i.reset; // sıfırlanmadan Home ve Kilit aç yok sayılır
  }

  app.session.addEventListener('change', update);
  app.session.addEventListener('message', (e) => { if (e.detail.type === 'alarm') { hidden = false; update(); } });
  update();
  return { el, update, show() { hidden = false; update(); } };
}
