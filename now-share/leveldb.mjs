// Minimal reader for a LevelDB write-ahead log (the .log file), enough to get the latest value of each
// key. The file is only read; the database stays with the app that owns it.

const BLOCK = 32768;
const HEADER = 7; // checksum (4), length (2), type (1)

// Joins the physical records of each 32 KiB block back into whole write batches.
function* batches(buffer) {
  let parts = [];
  for (let block = 0; block < buffer.length; block += BLOCK) {
    let at = block;
    const end = Math.min(block + BLOCK, buffer.length);
    while (at + HEADER <= end) {
      const length = buffer.readUInt16LE(at + 4);
      const type = buffer[at + 6];
      if (type < 1 || type > 4 || at + HEADER + length > end) break; // padding, or still being written
      const data = buffer.subarray(at + HEADER, at + HEADER + length);
      at += HEADER + length;
      if (type === 1) yield data;
      else if (type === 2) parts = [data];
      else if (parts.length) {
        parts.push(data);
        if (type === 4) {
          yield Buffer.concat(parts);
          parts = [];
        }
      }
    }
  }
}

function varint(buffer, at) {
  let value = 0;
  for (let shift = 0; shift < 35; shift += 7) {
    const byte = buffer[at++];
    value += (byte & 0x7f) * 2 ** shift;
    if (byte < 0x80) return [value, at];
  }
  throw new RangeError('bad varint');
}

// Returns a Map of key to the latest value (both as text). Deleted keys are absent.
// `sequences`, if given, receives each key's write sequence number, to tell whether it is still updated.
export function latestValues(buffer, sequences) {
  const values = new Map();
  for (const batch of batches(buffer)) {
    try {
      let at = 12; // sequence (8), count (4)
      let sequence = batch.readBigUInt64LE(0);
      while (at < batch.length) {
        const tag = batch[at++];
        const [keyLength, keyStart] = varint(batch, at);
        const key = batch.toString('utf8', keyStart, keyStart + keyLength);
        at = keyStart + keyLength;
        if (tag !== 1) {
          values.delete(key);
          continue;
        }
        const [valueLength, valueStart] = varint(batch, at);
        values.set(key, batch.toString('utf8', valueStart, valueStart + valueLength));
        sequences?.set(key, sequence);
        sequence += 1n;
        at = valueStart + valueLength;
      }
    } catch {
      // A damaged batch is skipped.
    }
  }
  return values;
}
