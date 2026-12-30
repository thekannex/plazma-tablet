// Kart sürümü: program FluidNC kartının iç hafızasından (index.html.gz) tarayıcıda açılır.
// tools/build-kart.mjs sayfaya PLAZMA_KART = "<sürüm>" yazar; tablet uygulamasında bu değer yoktur.
export const KART_VERSION = globalThis.PLAZMA_KART;

// Sayfanın açıldığı kart (başka makine seçilmez) ya da null (tablet uygulaması).
// FluidNC v4 WebSocket'i sayfayla aynı kapıdan verir.
export function boardMachine(loc = globalThis.location, version = KART_VERSION) {
  if (!version) return null;
  const port = Number(loc.port) || 80;
  return { id: 'kart', name: 'Plazma', hostname: null, lastIp: loc.hostname, port, wsPort: port };
}

// FluidNC hareket sırasında sayfa göndermez: kesimde kapatılan sayfa kesim bitene dek açılmayabilir
// ve ekrandaki DUR'a ulaşılamaz. Bu yüzden iş sürerken kapatma / yenileme onay ister.
export function guardUnload(win, isBusy) {
  win.addEventListener('beforeunload', (e) => {
    if (!isBusy()) return;
    e.preventDefault();
    if ('returnValue' in e) e.returnValue = true;
  });
}
