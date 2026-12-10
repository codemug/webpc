// Which files the browser's own <video> cannot play, so the Media Player hands them to libmedia's
// AVPlayer instead. Two cases are known before playing:
//   1. containers browsers do not open at all (AVI, MPEG-TS and MPEG-PS, FLV): <video> fails
//      with a demuxer error, so these go straight to AVPlayer;
//   2. Matroska or MP4 files whose audio is AC-3, E-AC-3 or DTS: browsers open the file and play
//      the picture with no sound and no error, so the header is checked for those codecs.
// Everything else plays in <video> first; a MediaError there also falls back (media.mjs).

/** Extensions of containers browsers never open. */
export const FALLBACK_CONTAINERS = ['avi', 'divx', 'xvid', 'ts', 'm2ts', 'mts', 'm2t', 'tp', 'trp', 'mpg', 'mpeg', 'mpe', 'm1v', 'm2v', 'vob', 'flv', 'f4v'];

// Codec identifiers of audio browsers cannot decode: Matroska CodecID strings, and MP4/MOV sample
// entry types. Matched as whole tokens inside the file's header (Matroska) or moov box (MP4).
const MKV_AUDIO = [['A_EAC3', 'E-AC-3'], ['A_AC3', 'AC-3'], ['A_DTS', 'DTS']];
const MP4_AUDIO = [['ac-3', 'AC-3'], ['ec-3', 'E-AC-3'], ['dtsc', 'DTS'], ['dtsh', 'DTS'], ['dtsl', 'DTS'], ['dtse', 'DTS']];

const extensionOf = name => {
  const dot = String(name).lastIndexOf('.');
  return dot > 0 ? String(name).slice(dot + 1).toLowerCase() : '';
};

/** True when the file's extension is a container browsers never open. */
export const fallbackContainer = name => FALLBACK_CONTAINERS.includes(extensionOf(name));

const ascii = bytes => {
  let text = '';
  for (let i = 0; i < bytes.length; i++) text += String.fromCharCode(bytes[i]);
  return text;
};

/** The first audio codec named in `text` that browsers cannot decode, from `table`, or null. */
function firstCodec(text, table) {
  for (const [token, label] of table) if (text.includes(token)) return label;
  return null;
}

const isMatroska = head => head.length >= 4 && head[0] === 0x1a && head[1] === 0x45 && head[2] === 0xdf && head[3] === 0xa3;

/**
 * Walk the top-level MP4 boxes in `read(offset, length)` (an async byte reader over the file of
 * `size` bytes) and return the moov box's bytes, or null. The walk reads only box headers.
 */
export async function mp4Moov(read, size, maxBoxes = 64) {
  let offset = 0;
  for (let n = 0; n < maxBoxes && offset + 8 <= size; n++) {
    const header = await read(offset, 16);
    const view = new DataView(header.buffer, header.byteOffset, header.byteLength);
    let length = view.getUint32(0);
    const type = ascii(header.subarray(4, 8));
    if (length === 1 && header.length >= 16) length = Number(view.getBigUint64(8));
    else if (length === 0) length = size - offset;
    if (length < 8) return null;
    if (type === 'moov') return read(offset, Math.min(length, 8 << 20));
    offset += length;
  }
  return null;
}

/**
 * Why `file` (a Blob with a name) must play in AVPlayer, or null when the browser should try
 * first: 'container' for an AVI, MPEG-TS, MPEG-PS or FLV file, or the audio codec's name (AC-3,
 * E-AC-3, DTS) for a Matroska or MP4 file whose audio the browser would drop.
 */
export async function fallbackReason(file) {
  if (fallbackContainer(file.name)) return 'container';
  const read = async (offset, length) => new Uint8Array(await file.slice(offset, offset + length).arrayBuffer());
  const head = await read(0, 256 << 10);
  // Matroska keeps its Tracks element near the start of the file.
  if (isMatroska(head)) return firstCodec(ascii(head), MKV_AUDIO);
  if (ascii(head.subarray(4, 8)) === 'ftyp') {
    const moov = await mp4Moov(read, file.size);
    return moov ? firstCodec(ascii(moov), MP4_AUDIO) : null;
  }
  return null;
}
