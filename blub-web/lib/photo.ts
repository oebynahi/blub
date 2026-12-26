// Rebuild still-image containers without optional metadata before storing or serving them.
// Pixel data stays compressed. These structural checks do not classify the depicted content.
import { RequestProblem } from "./request-limits";

function invalid(): never { throw new RequestProblem(400, "Choose a still JPEG, PNG, or WebP photo."); }
function dimensions(width: number, height: number) {
  if (!width || !height || width * height > 64_000_000)
    throw new RequestProblem(400, "Choose a photo up to 64 megapixels.");
}

function compact(parts: Uint8Array[]) {
  const result = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let offset = 0;
  for (const part of parts) { result.set(part, offset); offset += part.length; }
  return result;
}

export function cleanPhoto(bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tag = (at: number) => String.fromCharCode(...bytes.subarray(at, at+4));
  const pieces: Uint8Array[] = [];
  let segments=0;
  if (bytes.length < 12) invalid();
  if (bytes[0] === 0xff && bytes[1] === 0xd8) {
    pieces.push(bytes.subarray(0,2));
    let offset = 2, sawSize = false, sawScan = false;
    while (offset + 1 < bytes.length) {
      if (++segments>16384) invalid();
      const start = offset;
      if (bytes[offset++] !== 0xff) invalid();
      while (bytes[offset] === 0xff) offset++;
      const marker = bytes[offset++];
      if (marker === 0xd9) {
        if (!sawSize || !sawScan) invalid();
        pieces.push(bytes.subarray(start,offset));
        return {mime:"image/jpeg", bytes:compact(pieces)};
      }
      if (offset+2 > bytes.length) invalid();
      const len = view.getUint16(offset), end = offset + len;
      if (len < 2 || end > bytes.length) invalid();
      if ([0xc0,0xc1,0xc2].includes(marker)) {
        if (len < 8) invalid();
        dimensions(view.getUint16(offset+5),view.getUint16(offset+3)); sawSize = true;
      }
      // Keep compressed-image markers only. APP and comment segments can carry GPS, XMP or thumbnails.
      if (!(marker >= 0xe0 && marker <= 0xef) && marker !== 0xfe) pieces.push(bytes.subarray(start,end));
      offset = end;
      if (marker === 0xda) {
        sawScan = true;
        while (offset < bytes.length) {
          if (bytes[offset] !== 0xff) { offset++; continue; }
          const next = bytes[offset+1];
          if (next === 0 || (next >= 0xd0 && next <= 0xd7)) { offset+=2; continue; }
          break;
        }
        pieces.push(bytes.subarray(end,offset));
      }
    }
    invalid();
  }
  if (view.getUint32(0) === 0x89504e47 && view.getUint32(4) === 0x0d0a1a0a) {
    pieces.push(bytes.subarray(0,8));
    let offset=8, sawData=false;
    while (offset+12 <= bytes.length) {
      if (++segments>16384) invalid();
      const length=view.getUint32(offset), kind=tag(offset+4), end=offset+12+length;
      if (end>bytes.length || (offset===8 && kind!=="IHDR")) invalid();
      if (kind==="IHDR") {
        if (offset!==8 || length!==13) invalid();
        dimensions(view.getUint32(offset+8), view.getUint32(offset+12));
      }
      if (kind==="acTL") invalid();
      if (kind==="IDAT") sawData=true;
      if (["IHDR","PLTE","tRNS","IDAT","IEND"].includes(kind)) pieces.push(bytes.subarray(offset,end));
      if (kind==="IEND") {
        if (!sawData || length!==0) invalid();
        return {mime:"image/png",bytes:compact(pieces)};
      }
      offset=end;
    }
    invalid();
  }
  if (tag(0)==="RIFF" && tag(8)==="WEBP") {
    const end=view.getUint32(4,true)+8;
    if (end>bytes.length) invalid();
    pieces.push(bytes.slice(0,12));
    let offset=12, sawImage=false;
    while (offset+8<=end) {
      if (++segments>16384) invalid();
      const kind=tag(offset), length=view.getUint32(offset+4,true), data=offset+8;
      const next=data+length+(length%2);
      if (next>end || kind==="ANIM" || kind==="ANMF") invalid();
      if (kind==="VP8X") {
        if (length!==10 || offset!==12 || (bytes[data]&2)) invalid();
        const chunk=bytes.slice(offset,next);
        chunk[8]&=0x10; // Only the alpha flag survives metadata removal.
        dimensions(1+(view.getUint32(data+3,true)>>>8),1+(view.getUint32(data+6,true)>>>8));
        pieces.push(chunk);
      } else if (kind==="VP8 " || kind==="VP8L") {
        if (sawImage) invalid();
        if (kind==="VP8 ") {
          if (length<10 || bytes[data+3]!==0x9d || bytes[data+4]!==1 || bytes[data+5]!==0x2a) invalid();
          dimensions(view.getUint16(data+6,true)&0x3fff,view.getUint16(data+8,true)&0x3fff);
        } else {
          if (length<5 || bytes[data]!==0x2f) invalid();
          const size=view.getUint32(data+1,true);
          dimensions(1+(size&0x3fff),1+((size>>>14)&0x3fff));
        }
        sawImage=true; pieces.push(bytes.subarray(offset,next));
      } else if (kind==="ALPH") pieces.push(bytes.subarray(offset,next));
      offset=next;
    }
    if (offset!==end || !sawImage) invalid();
    const result=compact(pieces);
    new DataView(result.buffer).setUint32(4,result.length-8,true);
    return {mime:"image/webp",bytes:result};
  }
  invalid();
}
