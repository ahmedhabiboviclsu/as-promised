// Offline video length from a file the entrant picks. Browser only.
//
// The file is read once, here, by the browser's own media decoder through a temporary object URL.
// Nothing is uploaded, no network request is made, and the File object is not kept: only
// { name, size, type, seconds } is returned. To measure again, the entrant selects the file again.
// The record is only valid for the seconds value it produced; release-panel drops it when the
// seconds field is edited by hand or another file is chosen.

export const MEDIA_TIMEOUT_MS = 15000;

export function isMediaFile(file) {
  return !!file && typeof file.name === 'string' && (/^(video|audio)\//.test(file.type ?? '') || /\.(mp4|m4v|mov|webm|mkv|ogv|ogg|mp3|m4a|wav)$/i.test(file.name));
}

/** Round a measured duration to milliseconds. */
export const roundSeconds = (s) => Math.round(s * 1000) / 1000;

const MAX_MOOV = 64 * 1024 * 1024;
const fourcc = (dv, o) => String.fromCharCode(dv.getUint8(o), dv.getUint8(o + 1), dv.getUint8(o + 2), dv.getUint8(o + 3));
const u64 = (dv, o) => dv.getUint32(o) * 4294967296 + dv.getUint32(o + 4);

/**
 * Length of an MP4/MOV/M4V file from its `moov/mvhd` box, read with Blob.slice. No decoder, no object
 * URL, so it also works under a page policy that forbids blob: media. Returns seconds, or null when the
 * file is not an MP4-family file or has no usable header. Never throws.
 */
export async function readMp4Seconds(file) {
  try {
    let pos = 0;
    for (let n = 0; n < 2000 && pos + 8 <= file.size; n++) {
      const head = new DataView(await file.slice(pos, pos + 16).arrayBuffer());
      if (head.byteLength < 8) return null;
      let size = head.getUint32(0);
      const type = fourcc(head, 4);
      let hdr = 8;
      if (size === 1) { if (head.byteLength < 16) return null; size = u64(head, 8); hdr = 16; } else if (size === 0) size = file.size - pos;
      if (n === 0 && type !== 'ftyp' && type !== 'moov' && type !== 'wide' && type !== 'free') return null;
      if (size < hdr || pos + size > file.size) return null;
      if (type === 'moov') {
        if (size > MAX_MOOV) return null;
        const body = new DataView(await file.slice(pos + hdr, pos + size).arrayBuffer());
        for (let o = 0; o + 8 <= body.byteLength;) {
          const s = body.getUint32(o);
          if (s < 8) return null;
          if (fourcc(body, o + 4) === 'mvhd') {
            const v = body.getUint8(o + 8);
            const scaleAt = o + 8 + (v === 1 ? 20 : 12);
            const scale = body.getUint32(scaleAt);
            const dur = v === 1 ? u64(body, scaleAt + 4) : body.getUint32(scaleAt + 4);
            return scale > 0 && dur > 0 && Number.isFinite(dur / scale) ? roundSeconds(dur / scale) : null;
          }
          o += s;
        }
        return null;
      }
      pos += size;
    }
  } catch { /* unreadable: fall back to the media element */ }
  return null;
}

/**
 * @param {File} file
 * @param {{ createElement?: (tag:string)=>HTMLMediaElement, urlApi?: {createObjectURL:Function, revokeObjectURL:Function}, timeoutMs?: number }} [deps]
 * @returns {Promise<{name:string,size:number,type:string,seconds:number}>} rejects with an Error whose message is shown to the entrant.
 */
export function readMediaMetadata(file, deps = {}) {
  if (!isMediaFile(file)) return Promise.reject(new Error('That does not look like a video or audio file.'));
  const record = (seconds) => ({ name: file.name, size: file.size ?? null, type: file.type ?? '', seconds });
  const mp4 = typeof file.slice === 'function' && /\.(mp4|m4v|mov)$/i.test(file.name) ? readMp4Seconds(file) : Promise.resolve(null);
  return mp4.then((s) => (s ? record(s) : readWithElement(file, deps)));
}

function readWithElement(file, deps) {
  const createElement = deps.createElement ?? ((t) => document.createElement(t));
  const urlApi = deps.urlApi ?? URL;
  const timeoutMs = deps.timeoutMs ?? MEDIA_TIMEOUT_MS;
  return new Promise((resolve, reject) => {
    if (!isMediaFile(file)) { reject(new Error('That does not look like a video or audio file.')); return; }
    const el = createElement(/^audio\//.test(file.type ?? '') ? 'audio' : 'video');
    const href = urlApi.createObjectURL(file);
    let done = false;
    const finish = (fn, v) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      el.removeAttribute?.('src');
      try { el.load?.(); } catch { /* releasing only */ }
      urlApi.revokeObjectURL(href);
      fn(v);
    };
    const timer = setTimeout(() => finish(reject, new Error('The browser could not read the length of this file in time. Type the seconds instead.')), timeoutMs);
    el.preload = 'metadata';
    el.muted = true;
    el.onloadedmetadata = () => {
      const d = el.duration;
      if (!Number.isFinite(d) || d <= 0) finish(reject, new Error('The file does not state a usable length. Type the seconds instead.'));
      else finish(resolve, { name: file.name, size: file.size ?? null, type: file.type ?? '', seconds: roundSeconds(d) });
    };
    el.onerror = () => finish(reject, new Error('The browser cannot decode this file, or this page does not allow local media. Type the seconds instead.'));
    el.src = href;
  });
}
