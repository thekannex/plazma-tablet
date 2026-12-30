// Kesim yürütücü: dosyayı SD'ye yükler, SD'den çalıştırır, 100 ms'lik durum raporlarını kayda
// yazar, kesintileri (USB, kart sıfırlaması, alarm, hata, başka cihaz) anlar; Duraklat ve DUR'da
// makineyi durdurup yumuşak sıfırlamayla SD işini bitirir (torç söner). DOM kullanmaz.
// Olaylar: 'change' (durum değişti), 'sample' (detail: örnek), 'progress' (detail: { done, total }),
//          'logerror' (kayıt depoya yazılamadı),
//          'foreign' (tablet iş yürütmüyorken makinede iş görüldü; detail: { sdFile })
// Uygulama yeniden açıldığında tabletin kendi işi (tablet-is.nc / tablet-devam.nc) sürüyorsa ve en yeni
// bitmemiş kayıt o dosyaya aitse kayda yeniden bağlanılır (reattached = true): kesim 'running' sürer.
import { alarmLine } from '../fluidnc/alarms.js';
import { uploadFile, runCommand, JOB_FILE, RESUME_FILE } from '../fluidnc/sdfile.js';
import { stopCommands, torchOffOnStop, TORCH_OFF_LINE } from '../safety.js';
import { locateStop } from '../gcode/resume.js';
import { interpret } from '../gcode/interp.js';

const RESET_ERROR = 113; // FluidNC 4.1.1: sıfırlama işi kesince $SD/Run'ın ertelenmiş cevabı 'error:113' olur
export const RECONNECT_WAIT_MS = 5000; // USB koptuktan sonra yürüyen işe yeniden bağlanma süresi
export const HALT_TIMEOUT_MS = 3000;   // '!' sonrası tam durmayı (Hold:0) bekleme sınırı
export const START_TIMEOUT_MS = 5000;  // $SD/Run cevabını bekleme sınırı
export const WCO_WAIT_MS = 1500;      // kart iş sıfırını (WCO) bildirmediyse başlamadan önce bekleme
export const DONE_SD_FALLBACK = 95;   // son torç kapatma bulunamazsa "iş bitti" için gereken SD yüzdesi
const DONE_SD_SLACK = 1;              // bayt konumu yaklaşık: yüzde puanı payı

// "İş bitti" için en son görülen SD yüzdesinin ulaşması gereken değer: son kontürün torç kapatma
// satırının dosyadaki (yaklaşık) bayt konumu. Kart dosyayı ileriden okur; yüzde yürüyen satırın önündedir.
export function donePercent(program) {
  const cs = program?.contours;
  if (!cs?.length) return DONE_SD_FALLBACK;
  const lines = program.lines;
  const upto = cs.at(-1).torchOffLine ?? lines.length - 1;
  let off = 0, total = 0;
  for (let i = 0; i < lines.length; i++) { if (i === upto) off = total; total += lines[i].raw.length + 1; }
  if (!(total > 0)) return DONE_SD_FALLBACK;
  return Math.max(0, Math.min(99, (off / total) * 100 - DONE_SD_SLACK));
}

// Programın bittiği iş konumu (son XY'si bilinen satır); bağıl / bilinmeyen XY'de null
export function endXYOf(program) {
  if (!program?.lines || program.xyUnknown) return null;
  for (let i = program.lines.length - 1; i >= 0; i--) {
    const to = program.lines[i].to;
    if (to && Number.isFinite(to[0]) && Number.isFinite(to[1])) return [to[0], to[1]];
  }
  return null;
}
const END_TOL_MM = 1;

const safeInterpret = (text) => { try { return text ? interpret(text) : null; } catch { return null; } };
const RUN_FILES = [JOB_FILE, RESUME_FILE];
// Durum raporuna göre SD işi sürüyor mu (G4 beklemesinde FluidNC Idle + SD bildirebilir)
// Prob sonucu satırı: [PRB:x,y,z:1]. Kart bunu yalnız bellekte tutar; elektrik kesilince :0 olur
const PRB = /^\[PRB:[^\]]*:([01])\]/;

const jobLiveOf = (st) => st?.sd != null && st.state !== 'Alarm';

const FEED_HOLD = 0x21;   // '!'
const SOFT_RESET = 0x18;
const FEED_RESET = 0x90;
const FEED_UP = 0x91;
const FEED_DOWN = 0x92;

const ALARM_RESET = 3; // hareket sürerken sıfırlandı (karşılama satırından önce gelir)
const alarmReason = (c) => (c.code === ALARM_RESET ? 'reset' : 'alarm');
const round3 = (n) => Math.round(n * 1000) / 1000;
const isHold0 = (st) => st?.state === 'Hold' && String(st.subState) === '0';
const ACTIVE = new Set(['running', 'pausing']);
const BUSY = new Set(['uploading', 'starting', 'running', 'pausing']);

export class JobRunner extends EventTarget {
  constructor({ session, log, now = () => Date.now(), reconnectMs = RECONNECT_WAIT_MS,
    haltTimeoutMs = HALT_TIMEOUT_MS, startTimeoutMs = START_TIMEOUT_MS, wcoWaitMs = WCO_WAIT_MS }) {
    super();
    this.session = session;
    this.log = log;
    this.now = now;
    this.reconnectMs = reconnectMs;
    this.haltTimeoutMs = haltTimeoutMs;
    this.startTimeoutMs = startTimeoutMs;
    this.wcoWaitMs = wcoWaitMs;

    this.state = 'idle';
    this.interruption = null; // { reason, at, exact }
    this.linkLost = false;    // USB koptu, yeniden bağlanma bekleniyor (iş hâlâ yürüyor sayılır)
    this.logId = null;
    this.runFile = null;
    this.program = null;
    this.lastSampleAt = null;
    this.reattached = false;  // uygulama yeniden açılınca süren işe bağlanıldı

    this._conn = null;
    this._lastSd = null;        // kesimde görülen son SD yüzdesi
    this._donePct = DONE_SD_FALLBACK;
    this._wco = [0, 0, 0];
    this._idleCount = 0;
    this._foreignSeen = false;
    this._lostTimer = null;
    this._halting = null;       // sürmekte olan durdurma sözü
    this._haltReason = null;
    this._stopRequested = false;
    // Bekleyen 0x18: 'halt' (durdururken bağlantı koptu) ya da 'torch' (iş bizim 0x18'imiz olmadan bitti:
    // hata, erken bitiş, USB kopukken bitiş — M3 açık kalmış olabilir). İlk Idle / Hold:0 raporunda gönderilir.
    this._pendingReset = null;
    // Elektrik kesintisi mi, yalnız bağlantı mı koptu? İşte başarılı prob görüldüyse (_probed) yeniden
    // bağlanınca '$#' ile prob kaydı sorulur; silinmişse kart elektriksiz kalmıştır.
    this._probed = false;
    this._askPower = null; // null | 'ask' (sorulacak) | 'wait' (cevap bekleniyor)
    this._errorPending = false; // 'error:' geldi, sonraki rapor işin sürüp sürmediğini söyleyecek
    this._untrackedHalt = null; // izlenmeyen işi DUR ile bitirme sözü

    // Kayıt depoya yazılamazsa arayüze bildirilir (sessiz kalmaz)
    this._onLogError = () => this.dispatchEvent(new Event('logerror'));
    log.addEventListener?.('writeerror', this._onLogError);

    this._h = {
      status: (e) => this._onStatus(e.target, e.detail),
      line: (e) => this._onLine(e.target, e.detail),
      reset: (e) => this._onReset(e.target),
      close: (e) => this._onClose(e.target),
    };
    this._onSessionChange = () => this._attach();
    session.addEventListener('change', this._onSessionChange);
    this._attach();
  }

  // ---- bağlantı izleme ----

  // Oturum yeniden bağlanınca conn değişir: dinleyiciler yenisine taşınır
  _attach() {
    const conn = this.session.conn;
    if (conn === this._conn) return;
    if (this._conn) for (const [k, fn] of Object.entries(this._h)) this._conn.removeEventListener(k, fn);
    this._conn = conn;
    if (conn) for (const [k, fn] of Object.entries(this._h)) conn.addEventListener(k, fn);
  }

  _emit() { this.dispatchEvent(new Event('change')); }

  _setState(s) {
    if (this.state === s) return;
    this.state = s;
    this._emit();
  }

  _ours(st) {
    if (!st.sdFile || !this.runFile) return true;
    return st.sdFile === this.runFile || st.sdFile.endsWith('/' + this.runFile);
  }

  _onStatus(conn, st) {
    if (conn !== this._conn || !st) return;

    this._pendingCheck(conn, st);

    // Kartın bildirdiği WCO izlenir (her kontürde prob + G10 L20 Z sıfırını yeniden yazar)
    if (st.wcoKnown && st.wco && st.wco.some((v, i) => v !== this._wco[i])) {
      this._wco = st.wco.slice();
      if (ACTIVE.has(this.state)) this.log.note({ t: this.now(), kind: 'wco', wco: this._wco.slice() });
    }

    const jobLive = jobLiveOf(st);
    this._powerCheck(jobLive);

    // Kopan USB'den sonra yeni bağlantının ilk raporu: iş sürüyor mu?
    if (this.linkLost && this.state === 'running') {
      if (jobLive && this._ours(st)) {
        this.linkLost = false;
        clearTimeout(this._lostTimer);
        this._emit();
      } else {
        if (jobLive) this._interrupt('other');
        else { this._interrupt('usb'); this._torchOff(conn, st); }
        return;
      }
    }

    // Kesinti (usb) yazıldıktan sonra geç bağlanıldı ve iş hâlâ yürüyor: kesintiyi geri al
    if (this.state === 'interrupted' && this.interruption?.reason === 'usb' && jobLive && this._ours(st)) {
      this.interruption = null;
      this.log.reopen();
      this._idleCount = 0;
      this._setState('running');
    }

    if (ACTIVE.has(this.state)) {
      this._sample(st);
      if (st.sd != null && this._ours(st)) this._lastSd = st.sd;
      // SD alanı Run sürerken kaybolduysa kart dosyayı sonuna kadar okuyup kapatmıştır (küçük dosyada
      // FluidNC 4.0.3 bitiş 'ok'u da yollamaz): kalan hareket kuyruktadır, makine durunca iş bitmiştir.
      else if (st.sd == null && st.state === 'Run' && this._lastSd != null) this._eof = true;
      if (this.state !== 'running') return;
      if (st.sdFile && !this._ours(st)) { this._interrupt('other'); return; }
      // 'error:' satırından sonraki rapor: iş sürüyorsa hata tabletin kendi satırınındı (yok sayılır)
      if (this._errorPending) {
        const why = this._errorPending;
        this._errorPending = false;
        if (!(jobLive && this._ours(st))) { this._interrupt(why); this._torchOff(conn, st); return; }
      }
      if (st.state === 'Alarm') { this._interrupt('alarm'); return; }
      if (st.state === 'Idle' && st.sd == null) {
        if (++this._idleCount >= 2) {
          // İş ancak dosyanın sonuna (son torç kapatmanın ötesine) gelindiyse bitmiştir. Değilse kart iş
          // ortasında durmuş (ör. THC Nano sıfırladı ama karşılama satırı USB'ye gelmedi): kesinti.
          // SD alanının erken kaybolması tek başına yetmez: kart dosyayı okuma hatasıyla da kapatır
          // (20 Aralık isofix: %10'da kapandı, torç kontür ortasında kaldı, iş "Tamam" sayıldı). Bu yolda
          // makine programın bittiği konumda da olmalı.
          const pctOk = this._lastSd != null && this._lastSd >= this._donePct;
          if (pctOk || (this._eof && this._atEnd(st) !== false)) this._finishDone();
          else { this._interrupt('reset'); this._torchOff(conn, st); }
        }
      } else this._idleCount = 0;
      return;
    }

    // Uygulama yeniden açıldı ve tabletin işi sürüyor: kayda yeniden bağlan
    if (this.state === 'idle' && (st.state === 'Run' || st.state === 'Hold') && jobLiveOf(st) && this._reattach(st)) return;

    // Tablet iş yürütmüyor: makinede iş görüldüyse (başka cihaz) yalnız uyar
    if (this.state === 'uploading' || this.state === 'starting') return;
    if (st.state === 'Run') {
      if (!this._foreignSeen) {
        this._foreignSeen = true;
        this.dispatchEvent(new CustomEvent('foreign', { detail: { sdFile: st.sdFile ?? null } }));
      }
    } else if (st.state !== 'Hold') this._foreignSeen = false;
  }

  // Bekleyen 0x18 (bkz. _pendingReset). Soft reset Idle / Hold:0'da konumu korur.
  _pendingCheck(conn, st) {
    const m = this._pendingReset;
    if (!m) return;
    const live = jobLiveOf(st);
    if (m === 'torch' && live) { this._pendingReset = null; return; } // iş sürüyor (ör. USB geç bağlandı)
    if (isHold0(st) || st.state === 'Idle') { conn.sendRealtime(SOFT_RESET); this._pendingReset = null; }
    else if (m === 'halt' && st.state === 'Run') conn.sendRealtime(FEED_HOLD);
    else if (st.state !== 'Hold') this._pendingReset = null;
  }

  // İş bizim 0x18'imiz olmadan bitti: torç (M3) açık kalmasın diye ilk Idle / Hold:0'da 0x18
  _torchOff(conn, st = null) {
    if (!this._pendingReset) this._pendingReset = 'torch';
    if (conn && st) this._pendingCheck(conn, st);
  }

  // Bağlantı kesintisinden sonraki raporda (iş sürmüyorsa) karta prob kaydı sorulur
  _powerCheck(jobLive) {
    if (this._askPower !== 'ask' || jobLive || this.linkLost) return;
    if (this.state !== 'interrupted' || this.interruption?.reason !== 'usb') { this._askPower = null; return; }
    if (this.session.sendLine('$#')) this._askPower = 'wait';
  }

  _onProbe(ok) {
    if (this._askPower === 'wait') {
      this._askPower = null;
      if (ok || this.state !== 'interrupted' || this.interruption?.reason !== 'usb') return;
      // Kart yeniden açılmış: iş orada bitti, makine son kayıttan sonra kesmeyi sürdürmüş olamaz
      // (yalnız bağlantı elektrikten önce koptuysa; onu kullanıcı parçaya bakarak onaylar)
      if (!this.log.reclassify('power')) return;
      this.interruption = { ...this.interruption, reason: 'power' };
      this.dispatchEvent(new Event('power'));
      this._emit();
    } else if (ok && (this.state === 'running' || this.state === 'starting')) this._probed = true;
  }

  _reattach(st) {
    const f = st.sdFile;
    const runFile = f && RUN_FILES.find((n) => f === n || f.endsWith('/' + n));
    if (!runFile || typeof this.log.attachUnfinished !== 'function') return false;
    const entry = this.log.attachUnfinished(runFile);
    if (!entry) return false;
    this.logId = entry.id;
    this.runFile = runFile;
    this.program = safeInterpret(entry.meta?.text);
    this._donePct = donePercent(this.program);
    this._endXY = endXYOf(this.program);
    if (st.wcoKnown && st.wco) this._wco = st.wco.slice();
    else if (Array.isArray(entry.meta?.wco)) this._wco = entry.meta.wco.slice();
    this.interruption = null;
    this.linkLost = false;
    this.lastSampleAt = null;
    this._lastSd = st.sd;
    this._eof = false;
    this._idleCount = 0;
    this._errorPending = false;
    this._stopRequested = false;
    this._foreignSeen = false;
    this.reattached = true;
    this._probed = false;
    this._askPower = null;
    this._setState('running');
    this._sample(st);
    return true;
  }

  // Makine programın son konumunda mı? true / false; bilinmiyorsa null
  _atEnd(st) {
    const e = this._endXY;
    if (!e) return null;
    const w = st.wcoKnown && st.wpos ? st.wpos : st.mpos ? st.mpos.map((v, i) => v - this._wco[i]) : null;
    if (!w || !Number.isFinite(w[0]) || !Number.isFinite(w[1])) return null;
    return Math.hypot(w[0] - e[0], w[1] - e[1]) <= END_TOL_MM;
  }

  _sample(st) {
    const t = this.now();
    // Bu bağlantıda kart WCO'yu bildirdiyse iş konumu karttan; yoksa (yeniden bağlanınca kart WCO'yu
    // hemen göndermeyebilir) son bilinen WCO ile hesaplanır
    const w = st.wcoKnown && st.wpos ? st.wpos
      : st.mpos ? st.mpos.map((v, i) => round3(v - this._wco[i])) : (st.wpos ?? [null, null, null]);
    const sample = [t, st.state, w[0], w[1], w[2], st.sd ?? null];
    this.lastSampleAt = t;
    this.log.add(sample);
    this.dispatchEvent(new CustomEvent('sample', { detail: sample }));
  }

  _onLine(conn, c) {
    if (conn !== this._conn) return;
    const prb = c.type === 'other' ? PRB.exec(c.text) : null;
    if (prb) this._onProbe(prb[1] === '1');
    // Ertelenmiş 'ok': kart dosyayı sonuna kadar okudu. Son durum raporu (SD %) kaçsa da iş tamamlanmış sayılır.
    if (this._ackPending && (c.type === 'ok' || c.type === 'error')) {
      this._ackPending = false;
      if (c.type === 'ok') this._lastSd = 100;
    }
    if (this.state === 'running') {
      if (c.type === 'alarm') this._interrupt(alarmReason(c));
      else if (c.type === 'error') {
        // Kesinti hemen yazılmaz: sonraki durum raporu işin sürüp sürmediğini söyler
        if (c.code !== RESET_ERROR) this._errorPending = 'error';
        else if (!this._errorPending) this._errorPending = 'reset'; // asıl hata önce geldiyse o kalır
        this.log.note({ t: this.now(), kind: 'error', code: c.code });
      }
    } else if (this.state === 'pausing' && c.type === 'alarm') {
      this._interrupt(alarmReason(c));
    }
  }

  // Karşılama satırı: kart yeniden başladı (THC Nano'nun 0x18'i dahil). Bizim 0x18'imiz
  // gönderildiği anda durum 'interrupted' olduğundan buraya düşmez.
  _onReset(conn) {
    if (conn !== this._conn) return;
    // Kopukluktan sonraki karşılama satırı: nedeni (elektrik mi) prob kaydı söyleyecek
    if (ACTIVE.has(this.state)) this._interrupt(this.linkLost ? 'usb' : 'reset');
  }

  _onClose(conn) {
    if (conn !== this._conn) return;
    if (this._askPower === 'wait') this._askPower = 'ask'; // cevap gelmeden koptu: yeniden sorulur
    this._linkDown();
  }

  // Başka makineye geçildi: önceki makinenin yarım işine ait bekleyen 0x18 ve geri alma kuralı düşer
  // Kullanıcı devam penceresini kapattı ("Kapat / Yok say"): yarım iş artık ekranda tutulmaz
  dismiss() {
    if (this.state === 'interrupted') this._setState('idle');
  }

  // (kesim kaydı ve devam penceresi durur)
  forgetMachine() {
    this._pendingReset = null;
    this._foreignSeen = false;
    this._askPower = null;
    if (this.state === 'interrupted' || this.state === 'done') this._setState('idle');
  }

  _linkDown() {
    if (this.state !== 'running' || this.linkLost) return;
    // Hemen kesinti yazılmaz: kablo yeniden takılabilir, kart işi sürdürüyor olabilir
    this.linkLost = true;
    this._ackPending = false; // cevap kopan bağlantıya gider
    clearTimeout(this._lostTimer);
    this._lostTimer = setTimeout(() => {
      if (this.linkLost && this.state === 'running') this._interrupt('usb');
    }, this.reconnectMs);
    this._emit();
  }

  _interrupt(reason, { exact = false } = {}) {
    clearTimeout(this._lostTimer);
    this.linkLost = false;
    // USB kopukken iş bitmiş olabilir (ör. hatayla): bağlanınca Idle görülürse 0x18
    if (reason === 'usb') this._torchOff();
    this._askPower = reason === 'usb' && this._probed ? 'ask' : null;
    this.interruption = { reason, at: this.lastSampleAt ?? this.now(), exact };
    this.log.finish(reason);
    this._setState('interrupted');
  }

  _finishDone() {
    clearTimeout(this._lostTimer);
    this.linkLost = false;
    this.log.finish('done');
    this._setState('done');
  }

  // ---- başlatma ----

  start({ fileName, text, program = null, meta = {} } = {}) {
    return this._run(JOB_FILE, { fileName, text, program, meta });
  }

  startResume({ text, program = null, meta = {} } = {}) {
    return this._run(RESUME_FILE, { fileName: meta.fileName, text, program, meta });
  }

  async _run(runFile, { fileName, text, program, meta }) {
    if (BUSY.has(this.state)) throw new Error('Kesim sürüyor');
    if (!this.session.settled()) throw new Error('Makine hazır değil');
    // İş sıfırı bilinmeden kayda [0,0,0] yazılmaz: devamda sıfır karşılaştırması anlamsız olurdu.
    // Bu bağlantıda bildirilmediyse kısa süre beklenir; olmazsa son bilinen kullanılır; o da yoksa reddedilir.
    // Önceki bağlantının WCO'su kullanılmaz (kablo değişirken sıfır değişmiş olabilir): bildirilmezse reddedilir.
    if (!this.session.status?.wcoKnown) await this._waitWco();
    if (BUSY.has(this.state)) throw new Error('Kesim sürüyor');
    if (!this.session.settled()) throw new Error('Makine hazır değil'); // beklerken durum değişmiş olabilir
    const st = this.session.status;
    if (!(st?.wcoKnown && st.wco)) throw new Error('İş sıfırı okunamadı (kart WCO bildirmedi)');
    this._wco = st.wco.slice();
    this._errorPending = false;
    this.interruption = null;
    this.linkLost = false;
    this.program = program;
    this.runFile = runFile;
    this.logId = null;
    this.lastSampleAt = null;
    this.reattached = false;
    this._lastSd = null;
    this._eof = false;
    this._donePct = donePercent(program ?? safeInterpret(text));
    this._endXY = endXYOf(safeInterpret(text) ?? program); // karta giden metnin son konumu
    this._pendingReset = null;
    this._idleCount = 0;
    this._probed = false;
    this._askPower = null;
    this._stopRequested = false;
    this._ackPending = false; // $SD/Run'ın ertelenmiş 'ok'u bekleniyor
    this._setState('uploading');

    let started;
    try {
      await uploadFile(this.session, runFile, text, (done, total) => {
        this.dispatchEvent(new CustomEvent('progress', { detail: { done, total } }));
      });
      if (this._stopRequested) throw new Error('Durduruldu');
      this._setState('starting');
      started = await this._sendRun(runCommand(runFile));
    } catch (e) {
      this._setState('idle');
      throw e;
    }

    this.logId = this.log.start({
      ...meta,
      fileName: fileName ?? meta.fileName ?? '',
      runFile,
      text,
      edits: meta.edits ?? [],
      wco: this._wco.slice(),
      startedAt: this.now(),
    });
    this._foreignSeen = false;
    this._setState('running');
    // Komut gitti ama cevap gelmeden bağlantı koptu: iş başlamış sayılır, yeniden bağlanma kuralı işler
    if (started === 'closed') this._linkDown();
    if (this._stopRequested) await this.stop();
  }

  _waitWco() {
    const conn = this.session.conn;
    return new Promise((resolve) => {
      if (!conn) { resolve(); return; }
      const done = () => { clearTimeout(timer); conn.removeEventListener('status', on); resolve(); };
      const on = (e) => { if (e.detail?.wcoKnown) done(); };
      const timer = setTimeout(done, this.wcoWaitMs);
      conn.addEventListener('status', on);
    });
  }

  // $SD/Run gönder, 'ok' bekle ('error:' gelirse ya da süre dolarsa hata).
  // FluidNC 4.1.1 'ok'u iş başlarken değil BİTİNCE yollar: durum raporunda bizim işimiz (SD:) görülünce de başlamıştır.
  // Dönüş: 'ok' ya da 'closed' (gönderildikten sonra bağlantı koptu: iş başlamış olabilir)
  _sendRun(line) {
    const conn = this.session.conn;
    return new Promise((resolve, reject) => {
      let sent = false;
      const done = (err, how = 'ok') => {
        clearTimeout(timer);
        conn?.removeEventListener('line', on);
        conn?.removeEventListener('status', onStatus);
        conn?.removeEventListener('close', onClose);
        if (err) reject(err); else resolve(how);
      };
      const onStatus = (e) => { if (sent && jobLiveOf(e.detail) && e.detail.sdFile && this._ours(e.detail)) { this._ackPending = true; done(null); } };
      const onClose = () => { if (sent) done(null, 'closed'); else done(new Error('Makine hazır değil')); };
      const on = (e) => {
        const c = e.detail;
        if (c.type === 'ok') done();
        else if (c.type === 'error') done(new Error('Kesim başlatılamadı (error:' + c.code + ')'));
        else if (c.type === 'alarm') done(new Error('Kesim başlatılamadı. ' + alarmLine(c.code)));
      };
      const timer = setTimeout(() => done(new Error('Kesim başlatılamadı (cevap yok)')), this.startTimeoutMs);
      conn?.addEventListener('line', on);
      conn?.addEventListener('status', onStatus);
      conn?.addEventListener('close', onClose);
      sent = true;
      if (!conn || !this.session.sendLine(line)) { sent = false; done(new Error('Makine hazır değil')); }
    });
  }

  // ---- durdurma ----

  // '!' gönderildikten sonra makinenin tam durmasını bekle, sonra 0x18 ile SD işini bitir.
  // Dönüş: 'hold0' (durdu, konum kesin) | 'idle' (iş zaten bitmiş) | 'alarm' | 'timeout' | 'closed'
  // shouldReset: 0x18 gönderilmeden hemen önce sorulur (ör. bu arada başka kesinti yazıldıysa gönderme)
  _haltMachine(shouldReset = () => this.state === 'pausing') {
    const conn = this.session.conn;
    return new Promise((resolve) => {
      let timer = null;
      const finish = (how) => {
        clearTimeout(timer);
        conn?.removeEventListener('status', onStatus);
        conn?.removeEventListener('close', onClose);
        if (how === 'closed') this._pendingReset = 'halt';
        // Süre dolsa da 0x18 gönderilir: torç açık kalmamalı (makine kayıyorsa alarm verir)
        else if ((how === 'hold0' || how === 'timeout') && shouldReset()) conn.sendRealtime(SOFT_RESET);
        resolve(how);
      };
      const onStatus = (e) => {
        const st = e.detail;
        if (isHold0(st)) finish('hold0');
        else if (st?.state === 'Idle') finish('idle');
        else if (st?.state === 'Alarm') finish('alarm');
      };
      const onClose = () => finish('closed');
      if (!conn || !conn.connected) { finish('closed'); return; }
      conn.addEventListener('status', onStatus);
      conn.addEventListener('close', onClose);
      timer = setTimeout(() => finish('timeout'), this.haltTimeoutMs);
    });
  }

  async _halt(reason) {
    this._haltReason = reason;
    this._setState('pausing');
    const how = await this._haltMachine();
    if (this.state !== 'pausing') return; // bu arada başka bir kesinti yazıldı (ör. alarm)
    this._interrupt(this._haltReason, { exact: how === 'hold0' || how === 'idle' });
  }

  // Duraklat: yavaşlayarak dur, tam durunca yumuşak sıfırla (torç söner, konum korunur)
  pause() {
    if (this.state === 'pausing') return this._halting;
    if (this.state !== 'running') return Promise.resolve();
    this.session.conn?.sendRealtime(FEED_HOLD);
    this._halting = this._halt('pause');
    return this._halting;
  }

  // DUR: durdurma baytları hemen; iş yürüyorsa tam durunca 0x18 ile iş bitirilir.
  // Karar makinenin durumuna göre de verilir: tabletin izlemediği bir SD işi (başka cihaz, kesinti
  // sonrası süren iş) Run ya da Hold'daysa o da bitirilir, torç Hold'da yanık kalmasın.
  stop() {
    const conn = this.session.conn;
    const st = this.session.status;
    for (const c of stopCommands(st?.state ?? null)) conn?.sendRealtime(c);
    if (this.state === 'pausing') { this._haltReason = 'stop'; return this._halting; }
    if (this.state === 'uploading' || this.state === 'starting') { this._stopRequested = true; return Promise.resolve(); }
    if (this.state === 'running') {
      this._halting = this._halt('stop');
      return this._halting;
    }
    const machineJob = st && this.session.connected
      && (st.state === 'Run' || (st.state === 'Hold' && st.sd != null));
    if (!machineJob) {
      // İş yok (makro / elle M3 ile açılmış torç): DUR torcu da kapatır
      if (torchOffOnStop(st?.state ?? null)) this.session.sendLine(TORCH_OFF_LINE);
      return Promise.resolve();
    }
    if (!this._untrackedHalt) {
      this._untrackedHalt = this._haltMachine(() => true).finally(() => { this._untrackedHalt = null; });
    }
    return this._untrackedHalt;
  }

  // Canlı hız ayarı: +10 / -10 / 0 (100'e dön); yalnız kesim sürerken
  feedOverride(delta) {
    if (this.state !== 'running') return false;
    const code = delta > 0 ? FEED_UP : delta < 0 ? FEED_DOWN : FEED_RESET;
    return !!this.session.conn?.sendRealtime(code);
  }

  // Kalınan yer (Görev 5'in locateStop'u): son kesintinin kaydıyla
  stopPoint(program = this.program) {
    if (!program || !this.interruption) return null;
    return locateStop(program, this.log.samples, { stopAt: this.interruption.at, exact: this.interruption.exact });
  }

  dispose() {
    clearTimeout(this._lostTimer);
    this.session.removeEventListener('change', this._onSessionChange);
    this.log.removeEventListener?.('writeerror', this._onLogError);
    if (this._conn) for (const [k, fn] of Object.entries(this._h)) this._conn.removeEventListener(k, fn);
    this._conn = null;
  }
}
