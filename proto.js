const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

export const DATA_PAYLOAD_LEN = 233;
export const BROADCAST_NUM = 0xffffffff;
export const TEXT_MESSAGE_APP = 1;

function writeVarint(out, value) {
  let v = BigInt.asUintN(64, BigInt(value));
  while (v >= 0x80n) {
    out.push(Number(v & 0x7fn) | 0x80);
    v >>= 7n;
  }
  out.push(Number(v));
}

function writeTag(out, fieldNumber, wireType) {
  writeVarint(out, (fieldNumber << 3) | wireType);
}

function writeFixed32(out, value) {
  const v = value >>> 0;
  out.push(v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff);
}

function writeBytesField(out, fieldNumber, bytes) {
  writeTag(out, fieldNumber, 2);
  writeVarint(out, bytes.length);
  for (let i = 0; i < bytes.length; i++) {
    out.push(bytes[i]);
  }
}

function readVarint(bytes, offset) {
  let result = 0n;
  let shift = 0n;
  let pos = offset;
  while (pos < bytes.length) {
    const b = BigInt(bytes[pos++]);
    result |= (b & 0x7fn) << shift;
    if ((b & 0x80n) === 0n) {
      return { value: result, nextOffset: pos };
    }
    shift += 7n;
  }
  throw new Error('Truncated varint in protobuf');
}

function skipField(bytes, offset, wireType) {
  if (wireType === 0) {
    return readVarint(bytes, offset).nextOffset;
  }
  if (wireType === 1) {
    return offset + 8;
  }
  if (wireType === 2) {
    const { value: len, nextOffset } = readVarint(bytes, offset);
    return nextOffset + Number(len);
  }
  if (wireType === 5) {
    return offset + 4;
  }
  throw new Error(`Unsupported wire type: ${wireType}`);
}

function readFixed32(bytes, offset) {
  return (
    (bytes[offset] |
      (bytes[offset + 1] << 8) |
      (bytes[offset + 2] << 16) |
      (bytes[offset + 3] << 24)) >>>
    0
  );
}

function readLengthDelimited(bytes, offset) {
  const { value: len, nextOffset } = readVarint(bytes, offset);
  const end = nextOffset + Number(len);
  return { slice: bytes.subarray(nextOffset, end), nextOffset: end };
}

export function utf8ByteLength(text) {
  return textEncoder.encode(text).length;
}

export function formatNodeId(nodeNum) {
  return '!' + (nodeNum >>> 0).toString(16).padStart(8, '0');
}

export function generatePacketId() {
  const buf = new Uint32Array(1);
  crypto.getRandomValues(buf);
  return (buf[0] & 0x7fffffff) || 1;
}

/** Encode ToRadio { want_config_id } (field 3). */
export function encodeWantConfig(configId) {
  const out = [];
  writeTag(out, 3, 0);
  writeVarint(out, configId >>> 0);
  return new Uint8Array(out);
}

/** Encode ToRadio { disconnect: true } (field 4). */
export function encodeDisconnect() {
  const out = [];
  writeTag(out, 4, 0);
  writeVarint(out, 1);
  return new Uint8Array(out);
}

/** Encode ToRadio { packet: MeshPacket { decoded: Data { TEXT_MESSAGE_APP } } }. */
export function encodeTextMessage({
  text,
  channelIndex = 0,
  packetId = generatePacketId(),
  to = BROADCAST_NUM,
  hopLimit = 3,
  wantAck = false,
}) {
  const payload = textEncoder.encode(text);
  if (payload.length > DATA_PAYLOAD_LEN) {
    throw new Error(`Message exceeds ${DATA_PAYLOAD_LEN} byte Meshtastic limit (${payload.length} bytes).`);
  }

  const dataOut = [];
  writeTag(dataOut, 1, 0); // Data.portnum = TEXT_MESSAGE_APP (1)
  writeVarint(dataOut, TEXT_MESSAGE_APP);
  writeBytesField(dataOut, 2, payload); // Data.payload

  const pktOut = [];
  writeTag(pktOut, 2, 5); // MeshPacket.to (fixed32)
  writeFixed32(pktOut, to);

  if (channelIndex > 0) {
    writeTag(pktOut, 3, 0); // MeshPacket.channel (uint32)
    writeVarint(pktOut, channelIndex >>> 0);
  }

  writeBytesField(pktOut, 4, dataOut); // MeshPacket.decoded

  writeTag(pktOut, 6, 5); // MeshPacket.id (fixed32)
  writeFixed32(pktOut, packetId >>> 0);

  if (hopLimit > 0) {
    writeTag(pktOut, 9, 0); // MeshPacket.hop_limit (uint32)
    writeVarint(pktOut, hopLimit >>> 0);
  }

  if (wantAck) {
    writeTag(pktOut, 10, 0); // MeshPacket.want_ack (bool)
    writeVarint(pktOut, 1);
  }

  const toRadioOut = [];
  writeBytesField(toRadioOut, 1, pktOut); // ToRadio.packet
  return new Uint8Array(toRadioOut);
}

function decodeMyNodeInfo(bytes) {
  const info = { myNodeNum: 0 };
  let offset = 0;
  while (offset < bytes.length) {
    const tag = readVarint(bytes, offset);
    offset = tag.nextOffset;
    const fieldNum = Number(tag.value >> 3n);
    const wireType = Number(tag.value & 0x7n);
    if (fieldNum === 1 && wireType === 0) {
      const val = readVarint(bytes, offset);
      info.myNodeNum = Number(val.value) >>> 0;
      offset = val.nextOffset;
    } else {
      offset = skipField(bytes, offset, wireType);
    }
  }
  return info;
}

function decodeChannelSettings(bytes) {
  const settings = { name: '' };
  let offset = 0;
  while (offset < bytes.length) {
    const tag = readVarint(bytes, offset);
    offset = tag.nextOffset;
    const fieldNum = Number(tag.value >> 3n);
    const wireType = Number(tag.value & 0x7n);
    if (fieldNum === 3 && wireType === 2) {
      const { slice, nextOffset } = readLengthDelimited(bytes, offset);
      settings.name = textDecoder.decode(slice);
      offset = nextOffset;
    } else {
      offset = skipField(bytes, offset, wireType);
    }
  }
  return settings;
}

function decodeChannel(bytes) {
  const channel = { index: 0, name: '', role: 0 };
  let offset = 0;
  while (offset < bytes.length) {
    const tag = readVarint(bytes, offset);
    offset = tag.nextOffset;
    const fieldNum = Number(tag.value >> 3n);
    const wireType = Number(tag.value & 0x7n);
    if (fieldNum === 1 && wireType === 0) {
      const val = readVarint(bytes, offset);
      channel.index = Number(BigInt.asIntN(32, val.value));
      offset = val.nextOffset;
    } else if (fieldNum === 2 && wireType === 2) {
      const { slice, nextOffset } = readLengthDelimited(bytes, offset);
      channel.name = decodeChannelSettings(slice).name;
      offset = nextOffset;
    } else if (fieldNum === 3 && wireType === 0) {
      const val = readVarint(bytes, offset);
      channel.role = Number(val.value);
      offset = val.nextOffset;
    } else {
      offset = skipField(bytes, offset, wireType);
    }
  }
  return channel;
}

function decodeData(bytes) {
  const data = { portnum: 0, payload: new Uint8Array(0) };
  let offset = 0;
  while (offset < bytes.length) {
    const tag = readVarint(bytes, offset);
    offset = tag.nextOffset;
    const fieldNum = Number(tag.value >> 3n);
    const wireType = Number(tag.value & 0x7n);
    if (fieldNum === 1 && wireType === 0) {
      const val = readVarint(bytes, offset);
      data.portnum = Number(val.value);
      offset = val.nextOffset;
    } else if (fieldNum === 2 && wireType === 2) {
      const { slice, nextOffset } = readLengthDelimited(bytes, offset);
      data.payload = slice;
      offset = nextOffset;
    } else {
      offset = skipField(bytes, offset, wireType);
    }
  }
  return data;
}

function decodeMeshPacket(bytes) {
  const packet = { from: 0, channel: 0, id: 0, decoded: null };
  let offset = 0;
  while (offset < bytes.length) {
    const tag = readVarint(bytes, offset);
    offset = tag.nextOffset;
    const fieldNum = Number(tag.value >> 3n);
    const wireType = Number(tag.value & 0x7n);
    if (fieldNum === 1 && wireType === 5) {
      packet.from = readFixed32(bytes, offset);
      offset += 4;
    } else if (fieldNum === 3 && wireType === 0) {
      const val = readVarint(bytes, offset);
      packet.channel = Number(val.value) >>> 0;
      offset = val.nextOffset;
    } else if (fieldNum === 4 && wireType === 2) {
      const { slice, nextOffset } = readLengthDelimited(bytes, offset);
      packet.decoded = decodeData(slice);
      offset = nextOffset;
    } else if (fieldNum === 6 && wireType === 5) {
      packet.id = readFixed32(bytes, offset);
      offset += 4;
    } else {
      offset = skipField(bytes, offset, wireType);
    }
  }
  return packet;
}

/** Decode a FromRadio protobuf frame into a typed event object. */
export function decodeFromRadio(bytes) {
  const result = {};
  let offset = 0;
  while (offset < bytes.length) {
    const tag = readVarint(bytes, offset);
    offset = tag.nextOffset;
    const fieldNum = Number(tag.value >> 3n);
    const wireType = Number(tag.value & 0x7n);

    if (fieldNum === 2 && wireType === 2) {
      const { slice, nextOffset } = readLengthDelimited(bytes, offset);
      result.packet = decodeMeshPacket(slice);
      offset = nextOffset;
    } else if (fieldNum === 3 && wireType === 2) {
      const { slice, nextOffset } = readLengthDelimited(bytes, offset);
      result.myInfo = decodeMyNodeInfo(slice);
      offset = nextOffset;
    } else if (fieldNum === 7 && wireType === 0) {
      const val = readVarint(bytes, offset);
      result.configCompleteId = Number(val.value) >>> 0;
      offset = val.nextOffset;
    } else if (fieldNum === 8 && wireType === 0) {
      const val = readVarint(bytes, offset);
      result.rebooted = val.value !== 0n;
      offset = val.nextOffset;
    } else if (fieldNum === 10 && wireType === 2) {
      const { slice, nextOffset } = readLengthDelimited(bytes, offset);
      result.channel = decodeChannel(slice);
      offset = nextOffset;
    } else {
      offset = skipField(bytes, offset, wireType);
    }
  }
  return result;
}
