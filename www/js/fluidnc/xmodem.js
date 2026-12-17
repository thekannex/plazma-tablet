// XMODEM-CRC gönderici (128 baytlık bloklar). DOM kullanmaz, Node'da test edilir.

const SOH = 0x01, EOT = 0x04, ACK = 0x06, NAK = 0x15, CAN = 0x18, CRC_REQ = 0x43; // 'C'
const BLOCK = 128;
const PAD = 0x0a; // yeni satır: G-code'a zararsız dolgu

// XMODEM-CRC: poly 0x1021, başlangıç 0
export function crc16(bytes) {
  let crc = 0;
  for (const b of bytes) {
    crc ^= b << 8;
    for (let i = 0; i < 8; i++) crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
  }
  return crc;
}

function buildBlock(num, data) {
  const body = new Uint8Array(BLOCK).fill(PAD);
  body.set(data);
  const crc = crc16(body);
  const out = new Uint8Array(3 + BLOCK + 2);
  out[0] = SOH; out[1] = num & 0xff; out[2] = 0xff - (num & 0xff);
  out.set(body, 3);
  out[3 + BLOCK] = crc >> 8; out[4 + BLOCK] = crc & 0xff;
  return out;
}

// io: { write(Uint8Array), readByte(timeoutMs) → Promise<number|null> }
export async function xmodemSend(bytes, io, opts = {}) {
  const { onProgress, startTimeoutMs = 10000, ackTimeoutMs = 10000, retries = 10 } = opts;

  // Alıcının 'C' demesini bekle
  const t0 = Date.now();
  for (;;) {
    const left = startTimeoutMs - (Date.now() - t0);
    if (left <= 0) throw new Error('XMODEM: alıcı başlamadı');
    const b = await io.readByte(left);
    if (b === CRC_REQ) break;
    if (b === CAN) throw new Error('XMODEM: alıcı iptal etti');
    if (b === null) throw new Error('XMODEM: alıcı başlamadı');
  }

  // Bir paketi gönder, ACK bekle; NAK/zaman aşımında yeniden dene
  async function sendAcked(packet, what) {
    for (let attempt = 0; attempt < retries; attempt++) {
      await io.write(packet);
      for (;;) {
        const r = await io.readByte(ackTimeoutMs);
        if (r === ACK) return;
        if (r === CAN) throw new Error('XMODEM: alıcı iptal etti');
        if (r === NAK || r === null) break; // yeniden gönder
        // başka bayt (satır artığı vb.): yoksay
      }
    }
    throw new Error('XMODEM: ' + what + ' onaylanmadı');
  }

  const total = bytes.length;
  let sent = 0;
  let num = 1;
  for (let off = 0; off < total; off += BLOCK, num++) {
    const chunk = bytes.subarray(off, Math.min(off + BLOCK, total));
    await sendAcked(buildBlock(num, chunk), 'blok ' + num);
    sent += chunk.length;
    if (onProgress) onProgress(sent, total);
  }
  await sendAcked(new Uint8Array([EOT]), 'EOT');
}
