/**
 * Copyright (c) 2026 Deltax App
 * Licensed under the MIT License.
 * See LICENSE in the project root for license information.
 */

const XZ_MAGIC = [0xfd, 0x37, 0x7a, 0x58, 0x5a, 0x00];

const CHECK_SIZE_MAP: Partial<Record<number, number>> = {
  0x00: 0, // None
  0x01: 4, // CRC32
  0x04: 8, // CRC64
  0x0a: 32, // SHA-256
};

// --- LZMA1 / LZMA2 Range Decoder & State ---

const K_NUM_POS_STATES_MAX = 16;
const K_NUM_STATES = 12;
const K_LEN_NUM_LOW_BITS = 3;
const K_LEN_NUM_MID_BITS = 3;
const K_LEN_NUM_HIGH_BITS = 8;
const K_LEN_NUM_LOW_SYMBOLS = 1 << K_LEN_NUM_LOW_BITS;
const K_LEN_NUM_MID_SYMBOLS = 1 << K_LEN_NUM_MID_BITS;
const K_LEN_NUM_HIGH_SYMBOLS = 1 << K_LEN_NUM_HIGH_BITS;
const K_NUM_LEN_TO_POS_STATES = 4;
const K_MATCH_MIN_LEN = 2;
const K_NUM_ALIGN_BITS = 4;
const K_ALIGN_TABLE_SIZE = 1 << K_NUM_ALIGN_BITS;
const K_START_POS_MODEL_INDEX = 4;
const K_END_POS_MODEL_INDEX = 14;
const K_NUM_FULL_DISTANCES = 1 << (K_END_POS_MODEL_INDEX >> 1);
const K_NUM_BIT_MODEL_TOTAL_BITS = 11;
const K_BIT_MODEL_TOTAL = 1 << K_NUM_BIT_MODEL_TOTAL_BITS;
const K_NUM_MOVE_BITS = 5;
const K_TOP_VALUE = 1 << 24;

function initProbs(probs: Uint16Array) {
  probs.fill(K_BIT_MODEL_TOTAL >>> 1);
}

class RangeDecoder {
  pos = 0;
  range = 0xffffffff;
  code = 0;
  buf: Uint8Array;

  constructor(buf: Uint8Array) {
    this.buf = buf;
  }

  init() {
    if (this.pos + 5 > this.buf.length) {
      throw new Error('Truncated LZMA range coder header');
    }
    if (this.buf[this.pos] !== 0) {
      throw new Error('Invalid LZMA range coder leading byte');
    }
    this.pos++;
    this.code =
      ((this.buf[this.pos] << 24) |
        (this.buf[this.pos + 1] << 16) |
        (this.buf[this.pos + 2] << 8) |
        this.buf[this.pos + 3]) >>>
      0;
    this.pos += 4;
    this.range = 0xffffffff;
  }

  normalize() {
    if (this.range < K_TOP_VALUE) {
      this.range = (this.range << 8) >>> 0;
      this.code =
        ((this.code << 8) | (this.pos < this.buf.length ? this.buf[this.pos++] : 0)) >>> 0;
    }
  }

  decodeBit(probs: Uint16Array, index: number) {
    const prob = probs[index];
    const bound = (this.range >>> K_NUM_BIT_MODEL_TOTAL_BITS) * prob;
    if (this.code < bound) {
      this.range = bound >>> 0;
      probs[index] = prob + ((K_BIT_MODEL_TOTAL - prob) >>> K_NUM_MOVE_BITS);
      this.normalize();
      return 0;
    }
    this.range = (this.range - bound) >>> 0;
    this.code = (this.code - bound) >>> 0;
    probs[index] = prob - (prob >>> K_NUM_MOVE_BITS);
    this.normalize();
    return 1;
  }

  decodeDirectBits(numBits: number) {
    let res = 0;
    for (let i = numBits; i > 0; i--) {
      this.range >>>= 1;
      const t = (this.code - this.range) >>> 31;
      this.code = (this.code - (this.range & (t - 1))) >>> 0;
      res = (res << 1) | (1 - t);
      this.normalize();
    }
    return res;
  }

  bitTreeDecode(probs: Uint16Array, offset: number, numBits: number) {
    let m = 1;
    for (let i = 0; i < numBits; i++) {
      m = (m << 1) | this.decodeBit(probs, offset + m);
    }
    return m - (1 << numBits);
  }

  reverseBitTreeDecode(probs: Uint16Array, offset: number, numBits: number) {
    let m = 1;
    let symbol = 0;
    for (let i = 0; i < numBits; i++) {
      const bit = this.decodeBit(probs, offset + m);
      m = (m << 1) | bit;
      symbol |= bit << i;
    }
    return symbol;
  }
}

class LenDecoder {
  choice = new Uint16Array(2);
  low = new Uint16Array(K_NUM_POS_STATES_MAX * K_LEN_NUM_LOW_SYMBOLS);
  mid = new Uint16Array(K_NUM_POS_STATES_MAX * K_LEN_NUM_MID_SYMBOLS);
  high = new Uint16Array(K_LEN_NUM_HIGH_SYMBOLS);

  reset() {
    initProbs(this.choice);
    initProbs(this.low);
    initProbs(this.mid);
    initProbs(this.high);
  }

  decode(rc: RangeDecoder, posState: number) {
    if (rc.decodeBit(this.choice, 0) === 0) {
      return rc.bitTreeDecode(this.low, posState * K_LEN_NUM_LOW_SYMBOLS, K_LEN_NUM_LOW_BITS);
    }
    if (rc.decodeBit(this.choice, 1) === 0) {
      return (
        K_LEN_NUM_LOW_SYMBOLS +
        rc.bitTreeDecode(this.mid, posState * K_LEN_NUM_MID_SYMBOLS, K_LEN_NUM_MID_BITS)
      );
    }
    return (
      K_LEN_NUM_LOW_SYMBOLS +
      K_LEN_NUM_MID_SYMBOLS +
      rc.bitTreeDecode(this.high, 0, K_LEN_NUM_HIGH_BITS)
    );
  }
}

let sharedXzDict: Uint8Array | null = null;
let sharedXzOut: Uint8Array | null = null;

function getSharedXzDict(size: number) {
  if (!sharedXzDict || sharedXzDict.length < size) {
    sharedXzDict = new Uint8Array(size);
  } else {
    sharedXzDict.fill(0, 0, size);
  }
  return sharedXzDict.subarray(0, size);
}

function getSharedXzOut(size: number) {
  if (!sharedXzOut || sharedXzOut.length < size) {
    sharedXzOut = new Uint8Array(size);
  }
  return sharedXzOut.subarray(0, size);
}

class Lzma2Decoder {
  dict: Uint8Array;
  dictPos = 0;
  dictFull = false;

  lc = 3;
  lp = 0;
  pb = 2;

  state = 0;
  rep0 = 0;
  rep1 = 0;
  rep2 = 0;
  rep3 = 0;

  isMatch = new Uint16Array(K_NUM_STATES * K_NUM_POS_STATES_MAX);
  isRep = new Uint16Array(K_NUM_STATES);
  isRepG0 = new Uint16Array(K_NUM_STATES);
  isRepG1 = new Uint16Array(K_NUM_STATES);
  isRepG2 = new Uint16Array(K_NUM_STATES);
  isRep0Long = new Uint16Array(K_NUM_STATES * K_NUM_POS_STATES_MAX);

  posSlot = new Uint16Array(K_NUM_LEN_TO_POS_STATES * 64);
  posDecoders = new Uint16Array(K_NUM_FULL_DISTANCES - K_END_POS_MODEL_INDEX + 1);
  posAlign = new Uint16Array(K_ALIGN_TABLE_SIZE);

  lenDecoder = new LenDecoder();
  repLenDecoder = new LenDecoder();
  litProbs = new Uint16Array(0x300 << 3);

  constructor(dictSize: number) {
    this.dict = getSharedXzDict(Math.max(4096, dictSize));
    this.resetState();
  }

  resetState() {
    this.state = 0;
    this.rep0 = 0;
    this.rep1 = 0;
    this.rep2 = 0;
    this.rep3 = 0;
    initProbs(this.isMatch);
    initProbs(this.isRep);
    initProbs(this.isRepG0);
    initProbs(this.isRepG1);
    initProbs(this.isRepG2);
    initProbs(this.isRep0Long);
    initProbs(this.posSlot);
    initProbs(this.posDecoders);
    initProbs(this.posAlign);
    this.lenDecoder.reset();
    this.repLenDecoder.reset();
    initProbs(this.litProbs);
  }

  setProps(propByte: number) {
    if (propByte >= 225) {
      throw new Error(`Invalid LZMA2 properties byte: ${propByte}`);
    }
    const pb = Math.floor(propByte / 45);
    const rem = propByte - pb * 45;
    const lp = Math.floor(rem / 9);
    const lc = rem - lp * 9;
    if (lc + lp > 4) {
      throw new Error(`Invalid LZMA lc+lp: ${lc}+${lp}`);
    }
    this.lc = lc;
    this.lp = lp;
    this.pb = pb;
    const litSize = 0x300 << (lc + lp);
    if (this.litProbs.length !== litSize) {
      this.litProbs = new Uint16Array(litSize);
    }
    initProbs(this.litProbs);
  }

  getDictByte(dist: number) {
    const idx = this.dictPos - dist - 1;
    return this.dict[idx >= 0 ? idx : idx + this.dict.length];
  }

  putByte(b: number, out: Uint8Array, outPos: number) {
    this.dict[this.dictPos++] = b;
    if (this.dictPos === this.dict.length) {
      this.dictPos = 0;
      this.dictFull = true;
    }
    out[outPos] = b;
    return outPos + 1;
  }

  decodeLiteral(rc: RangeDecoder, totalOut: number, prevByte: number) {
    const litState = ((totalOut & ((1 << this.lp) - 1)) << this.lc) | (prevByte >>> (8 - this.lc));
    const base = litState * 0x300;
    let symbol = 1;

    if (this.state >= 7) {
      let matchByte = this.getDictByte(this.rep0);
      do {
        const matchBit = (matchByte >>> 7) & 1;
        matchByte = (matchByte << 1) & 0xff;
        const bit = rc.decodeBit(this.litProbs, base + ((1 + matchBit) << 8) + symbol);
        symbol = (symbol << 1) | bit;
        if (matchBit !== bit) {
          break;
        }
      } while (symbol < 0x100);
    }

    while (symbol < 0x100) {
      symbol = (symbol << 1) | rc.decodeBit(this.litProbs, base + symbol);
    }
    return symbol & 0xff;
  }

  decodeDistance(rc: RangeDecoder, len: number) {
    const lenState = Math.min(len - K_MATCH_MIN_LEN, K_NUM_LEN_TO_POS_STATES - 1);
    const slot = rc.bitTreeDecode(this.posSlot, lenState * 64, 6);
    if (slot < K_START_POS_MODEL_INDEX) {
      return slot;
    }

    const numDirectBits = (slot >> 1) - 1;
    let dist = (2 | (slot & 1)) << numDirectBits;

    if (slot < K_END_POS_MODEL_INDEX) {
      dist += rc.reverseBitTreeDecode(this.posDecoders, dist - slot, numDirectBits);
    } else {
      dist += rc.decodeDirectBits(numDirectBits - K_NUM_ALIGN_BITS) << K_NUM_ALIGN_BITS;
      dist += rc.reverseBitTreeDecode(this.posAlign, 0, K_NUM_ALIGN_BITS);
    }
    return dist >>> 0;
  }

  decodeBlock(input: Uint8Array, startOffset: number) {
    let pos = startOffset;
    const chunks = [];
    let totalLen = 0;

    while (pos < input.length) {
      const ctrl = input[pos++];
      if (ctrl === 0x00) {
        break;
      }

      if (ctrl === 0x01 || ctrl === 0x02) {
        if (ctrl === 0x01) {
          this.dictPos = 0;
          this.dictFull = false;
        }
        const uncompSize = ((input[pos] << 8) | input[pos + 1]) + 1;
        pos += 2;
        const slice = input.subarray(pos, pos + uncompSize);
        pos += uncompSize;
        for (let i = 0; i < slice.length; i++) {
          this.dict[this.dictPos++] = slice[i];
          if (this.dictPos === this.dict.length) {
            this.dictPos = 0;
            this.dictFull = true;
          }
        }
        chunks.push(slice);
        totalLen += slice.length;
        continue;
      }

      if ((ctrl & 0x80) === 0) {
        throw new Error(`Invalid LZMA2 chunk control byte: 0x${ctrl.toString(16)}`);
      }

      const resetMode = (ctrl >> 5) & 0x03;
      const uncompSize = (((ctrl & 0x1f) << 16) | (input[pos] << 8) | input[pos + 1]) + 1;
      const compSize = ((input[pos + 2] << 8) | input[pos + 3]) + 1;
      pos += 4;

      if (resetMode >= 2) {
        const propByte = input[pos++];
        if (resetMode === 3) {
          this.dictPos = 0;
          this.dictFull = false;
        }
        this.resetState();
        this.setProps(propByte);
      } else if (resetMode === 1) {
        this.resetState();
      }

      const rc = new RangeDecoder(input.subarray(pos, pos + compSize));
      pos += compSize;
      rc.init();

      const out: Uint8Array =
        chunks.length === 0 ? getSharedXzOut(uncompSize) : new Uint8Array(uncompSize);
      let outPos = 0;
      const posMask = (1 << this.pb) - 1;

      while (outPos < uncompSize) {
        const totalOut = totalLen + outPos;
        const posState = totalOut & posMask;

        if (rc.decodeBit(this.isMatch, (this.state << 4) + posState) === 0) {
          const prevByte = totalOut === 0 && !this.dictFull ? 0 : this.getDictByte(0);
          const b = this.decodeLiteral(rc, totalOut, prevByte);
          outPos = this.putByte(b, out, outPos);
          this.state = this.state < 4 ? 0 : this.state < 10 ? this.state - 3 : this.state - 6;
        } else {
          let len;
          if (rc.decodeBit(this.isRep, this.state) === 1) {
            if (rc.decodeBit(this.isRepG0, this.state) === 0) {
              if (rc.decodeBit(this.isRep0Long, (this.state << 4) + posState) === 0) {
                this.state = this.state < 7 ? 9 : 11;
                outPos = this.putByte(this.getDictByte(this.rep0), out, outPos);
                continue;
              }
            } else {
              let dist;
              if (rc.decodeBit(this.isRepG1, this.state) === 0) {
                dist = this.rep1;
              } else {
                if (rc.decodeBit(this.isRepG2, this.state) === 0) {
                  dist = this.rep2;
                } else {
                  dist = this.rep3;
                  this.rep3 = this.rep2;
                }
                this.rep2 = this.rep1;
              }
              this.rep1 = this.rep0;
              this.rep0 = dist;
            }
            len = K_MATCH_MIN_LEN + this.repLenDecoder.decode(rc, posState);
            this.state = this.state < 7 ? 8 : 11;
          } else {
            this.rep3 = this.rep2;
            this.rep2 = this.rep1;
            this.rep1 = this.rep0;
            len = K_MATCH_MIN_LEN + this.lenDecoder.decode(rc, posState);
            this.state = this.state < 7 ? 7 : 10;
            this.rep0 = this.decodeDistance(rc, len);
            if (this.rep0 === 0xffffffff) {
              break;
            }
          }

          for (let i = 0; i < len && outPos < uncompSize; i++) {
            outPos = this.putByte(this.getDictByte(this.rep0), out, outPos);
          }
        }
      }

      chunks.push(out);
      totalLen += out.length;
    }

    if (chunks.length === 1) {
      return { output: chunks[0].slice(), bytesRead: pos - startOffset };
    }
    const result = new Uint8Array(totalLen);
    let off = 0;
    for (let i = 0; i < chunks.length; i++) {
      const c = chunks[i];
      result.set(c, off);
      off += c.length;
    }
    return { output: result, bytesRead: pos - startOffset };
  }
}

function readXzVarint(buf: Uint8Array, pos: number) {
  let val = 0;
  let shift = 0;
  let i = pos;
  while (i < buf.length) {
    const b = buf[i++];
    val += (b & 0x7f) * 2 ** shift;
    if ((b & 0x80) === 0) {
      return [val, i];
    }
    shift += 7;
  }
  throw new Error('Truncated XZ varint');
}

function decodeLzma2DictSize(propByte: number) {
  const bits = propByte & 0x3f;
  if (bits > 40) throw new Error(`Invalid LZMA2 dict prop: ${bits}`);
  if (bits === 40) return 0xffffffff;
  return (2 | (bits & 1)) << (Math.floor(bits / 2) + 11);
}

/**
 * JavaScript XZ (LZMA2) decompressor.
 */
export function decompressXz(input: Uint8Array) {
  if (input.length < 24) {
    throw new Error('Invalid XZ stream (too short)');
  }
  for (let i = 0; i < XZ_MAGIC.length; i++) {
    if (input[i] !== XZ_MAGIC[i]) {
      throw new Error('Invalid XZ magic bytes');
    }
  }

  const checkType = input[7] & 0x0f;
  const checkSize = CHECK_SIZE_MAP[checkType];
  if (checkSize === undefined) {
    throw new Error(`Unsupported XZ check type: 0x${checkType.toString(16)}`);
  }

  let pos = 12; // After 12-byte Stream Header
  const blocks = [];
  let totalLength = 0;

  while (pos < input.length) {
    const headerSizeByte = input[pos];
    if (headerSizeByte === 0x00) {
      // Index reached; stream complete
      break;
    }

    const blockHeaderSize = (headerSizeByte + 1) * 4;
    const blockHeaderEnd = pos + blockHeaderSize;
    const blockFlags = input[pos + 1];
    const numFilters = (blockFlags & 0x03) + 1;

    let hPos = pos + 2;
    if ((blockFlags & 0x40) !== 0) {
      [, hPos] = readXzVarint(input, hPos); // compressed size
    }
    if ((blockFlags & 0x80) !== 0) {
      [, hPos] = readXzVarint(input, hPos); // uncompressed size
    }

    let dictSize = 8 * 1024 * 1024;
    for (let f = 0; f < numFilters; f++) {
      let filterId;
      let propsLen;
      [filterId, hPos] = readXzVarint(input, hPos);
      [propsLen, hPos] = readXzVarint(input, hPos);
      if (filterId === 0x21) {
        if (propsLen !== 1) throw new Error(`Invalid LZMA2 filter props length: ${propsLen}`);
        dictSize = decodeLzma2DictSize(input[hPos]);
      } else {
        throw new Error(`Unsupported XZ filter ID: 0x${filterId.toString(16)}`);
      }
      hPos += propsLen;
    }

    pos = blockHeaderEnd;
    const decoder = new Lzma2Decoder(dictSize);
    const { output, bytesRead } = decoder.decodeBlock(input, pos);
    pos += bytesRead;

    // 4-byte alignment padding before Check
    const pad = (4 - (bytesRead % 4)) % 4;
    pos += pad + checkSize;

    blocks.push(output);
    totalLength += output.length;
  }

  const out = new Uint8Array(totalLength);
  let off = 0;
  for (const b of blocks) {
    out.set(b, off);
    off += b.length;
  }
  return out;
}
