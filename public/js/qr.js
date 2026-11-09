// QR コードの読み取り（jsQR）と位置情報の取得
export const QR_PREFIX = 'TSUZUKI-PASS:';

let stream = null;
let rafId = 0;

/** QR の中身からスポットのコードを取り出す */
export function parseQr(text) {
  const t = String(text || '').trim();
  return t.startsWith(QR_PREFIX) ? t.slice(QR_PREFIX.length) : t;
}

export async function startScanner(video, onFound) {
  stopScanner();
  if (!window.isSecureContext || !navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    throw new Error('この環境ではカメラを使えません。コード入力をご利用ください');
  }
  if (typeof window.jsQR !== 'function') throw new Error('QR 読み取りの準備ができていません。コード入力をご利用ください');
  try {
    stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' }, audio: false });
  } catch (e) {
    const denied = e && (e.name === 'NotAllowedError' || e.name === 'SecurityError');
    throw new Error(denied ? 'カメラの使用が許可されていません。コード入力をご利用ください' : 'カメラが見つかりません。コード入力をご利用ください');
  }
  video.srcObject = stream;
  await video.play();
  const canvas = document.createElement('canvas');
  const g = canvas.getContext('2d', { willReadFrequently: true });
  const tick = () => {
    if (!stream) return;
    if (video.readyState === video.HAVE_ENOUGH_DATA && video.videoWidth) {
      canvas.width = video.videoWidth;
      canvas.height = video.videoHeight;
      g.drawImage(video, 0, 0, canvas.width, canvas.height);
      const img = g.getImageData(0, 0, canvas.width, canvas.height);
      const found = window.jsQR(img.data, img.width, img.height, { inversionAttempts: 'dontInvert' });
      if (found && found.data) {
        stopScanner();
        onFound(found.data);
        return;
      }
    }
    rafId = requestAnimationFrame(tick);
  };
  rafId = requestAnimationFrame(tick);
}

export function stopScanner() {
  cancelAnimationFrame(rafId);
  if (stream) {
    stream.getTracks().forEach((t) => t.stop());
    stream = null;
  }
}

/** 位置情報。取れなければ { lat: null, lng: null }（位置不明として記録） */
export function getLocation(timeoutMs = 3000) {
  const unknown = { lat: null, lng: null };
  if (!navigator.geolocation) return Promise.resolve(unknown);
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(unknown), timeoutMs);
    navigator.geolocation.getCurrentPosition(
      (p) => { clearTimeout(timer); resolve({ lat: p.coords.latitude, lng: p.coords.longitude }); },
      () => { clearTimeout(timer); resolve(unknown); },
      { enableHighAccuracy: false, timeout: timeoutMs, maximumAge: 60000 },
    );
  });
}
