// The custom NSIS script writes a dedicated VERSIONINFO string. The normal
// electron-builder installer does not. A filename or other product metadata
// alone is not proof of the handoff contract.
function versionResources(data) {
  const versions = [];
  if (!Buffer.isBuffer(data) || data.length < 64 || data.toString('ascii', 0, 2) !== 'MZ') return versions;
  try {
    const pe = data.readUInt32LE(60);
    if (data.readUInt32LE(pe) !== 0x00004550) return versions;
    const sections = data.readUInt16LE(pe + 6), optSize = data.readUInt16LE(pe + 20);
    const opt = pe + 24, magic = data.readUInt16LE(opt);
    const dir = magic === 0x10b ? opt + 96 : magic === 0x20b ? opt + 112 : 0;
    if (!dir || dir + 24 > opt + optSize) return versions;
    const resourceRva = data.readUInt32LE(dir + 16), size = data.readUInt32LE(dir + 20);
    if (!resourceRva || size < 16) return versions;
    function offsetOf(rva, bytes) {
      for (let i = 0; i < sections; i++) {
        const sec = opt + optSize + i * 40;
        const virtual = data.readUInt32LE(sec + 12), rawSize = data.readUInt32LE(sec + 16);
        const raw = data.readUInt32LE(sec + 20), delta = rva - virtual;
        if (delta >= 0 && delta + bytes <= rawSize && raw + delta + bytes <= data.length) return raw + delta;
      }
      return -1;
    }
    const root = offsetOf(resourceRva, size);
    if (root < 0) return versions;
    function entries(relative) {
      if (relative + 16 > size) return [];
      const start = root + relative;
      const n = data.readUInt16LE(start + 12) + data.readUInt16LE(start + 14);
      if (relative + 16 + n * 8 > size) return [];
      return Array.from({ length: n }, (_, i) => {
        const entry = start + 16 + i * 8;
        return { name: data.readUInt32LE(entry), target: data.readUInt32LE(entry + 4) };
      });
    }
    // RT_VERSION (16) -> name -> language -> IMAGE_RESOURCE_DATA_ENTRY
    for (const type of entries(0)) if (type.name === 16 && type.target >>> 31) {
      for (const name of entries(type.target & 0x7fffffff)) if (name.target >>> 31) {
        for (const lang of entries(name.target & 0x7fffffff)) {
          if (lang.target >>> 31 || lang.target + 16 > size) continue;
          const entry = root + lang.target;
          const length = data.readUInt32LE(entry + 4);
          const at = offsetOf(data.readUInt32LE(entry), length);
          if (at >= 0) versions.push(data.subarray(at, at + length));
        }
      }
    }
  } catch { /* malformed PE is not a coordinated installer */ }
  return versions;
}

export function hasRestartProtocol(data) {
  const key = Buffer.from('TsuzukiRestartProtocol\0', 'utf16le');
  const value = Buffer.from('1\0', 'utf16le');
  for (const resource of versionResources(data)) {
    for (let at = resource.indexOf(key); at !== -1; at = resource.indexOf(key, at + key.length)) {
      if (at < 6) continue;
      const start = at - 6, end = start + resource.readUInt16LE(start);
      const valueOffset = Math.ceil((at + key.length) / 4) * 4;
      if (resource.readUInt16LE(start + 2) !== 2 || resource.readUInt16LE(start + 4) !== 1) continue;
      if (end > resource.length || end < valueOffset + value.length) continue;
      if (resource.subarray(valueOffset, valueOffset + value.length).equals(value)) return true;
    }
  }
  return false;
}
