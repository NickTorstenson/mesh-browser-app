const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

export const DATA_PAYLOAD_LEN = 233;
export const BROADCAST_NUM = 0xffffffff;
export const TEXT_MESSAGE_APP = 1;
export const ROUTING_APP = 5;

export const ROUTING_ERROR_NAMES = {
  0: 'NONE',
  1: 'NO_ROUTE',
  2: 'GOT_NAK',
  3: 'TIMEOUT',
  4: 'NO_INTERFACE',
  5: 'MAX_RETRANSMIT',
  6: 'NO_CHANNEL',
  7: 'TOO_LARGE',
  8: 'NO_RESPONSE',
  9: 'DUTY_CYCLE_LIMIT',
  32: 'BAD_REQUEST',
  33: 'NOT_AUTHORIZED',
  34: 'PKI_FAILED',
  35: 'PKI_UNKNOWN_PUBKEY',
  36: 'ADMIN_BAD_SESSION_KEY',
  37: 'ADMIN_PUBLIC_KEY_UNAUTHORIZED',
  38: 'RATE_LIMIT_EXCEEDED',
  39: 'PKI_SEND_FAIL_PUBLIC_KEY',
};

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

function readFloat32(bytes, offset) {
  const view = new DataView(bytes.buffer, bytes.byteOffset + offset, 4);
  return view.getFloat32(0, true);
}

function readInt32Varint(val) {
  return Number(BigInt.asIntN(32, val));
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

export function parseNodeId(nodeIdStr) {
  if (typeof nodeIdStr !== 'string') return 0;
  const cleaned = nodeIdStr.trim().replace(/^(!|0x)/i, '');
  if (!/^[0-9a-fA-F]{1,8}$/.test(cleaned)) return 0;
  return parseInt(cleaned, 16) >>> 0;
}

const DEFAULT_KEY = new Uint8Array([
  212, 241, 187, 58, 32, 41, 7, 89, 240, 188, 255, 171, 207, 78, 105, 1,
]);

export function decodePskBase64(pskB64) {
  const normalized = pskB64.trim().replace(/-/g, '+').replace(/_/g, '/');
  if (!normalized) return new Uint8Array(0);
  const raw = Uint8Array.from(atob(normalized), (c) => c.charCodeAt(0));
  if (raw.length === 1 && raw[0] > 0) {
    const expanded = new Uint8Array(DEFAULT_KEY);
    expanded[expanded.length - 1] = (expanded[expanded.length - 1] + raw[0] - 1) & 0xff;
    return expanded;
  }
  return raw;
}

function xorBytes(bytes) {
  let acc = 0;
  for (let i = 0; i < bytes.length; i++) {
    acc ^= bytes[i];
  }
  return acc;
}

export function computeChannelHash(channelName, pskBytes) {
  return xorBytes(textEncoder.encode(channelName)) ^ xorBytes(pskBytes);
}

function buildMeshtasticNonce(packetId, fromNum) {
  const nonce = new Uint8Array(16);
  const view = new DataView(nonce.buffer);
  view.setUint32(0, packetId >>> 0, true);
  view.setUint32(8, fromNum >>> 0, true);
  return nonce;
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

function decodeRouting(bytes) {
  const routing = { errorReason: 0, errorName: 'NONE' };
  let offset = 0;
  while (offset < bytes.length) {
    const tag = readVarint(bytes, offset);
    offset = tag.nextOffset;
    const fieldNum = Number(tag.value >> 3n);
    const wireType = Number(tag.value & 0x7n);
    if (fieldNum === 3 && wireType === 0) {
      const val = readVarint(bytes, offset);
      routing.errorReason = Number(val.value);
      routing.errorName = ROUTING_ERROR_NAMES[routing.errorReason] || `ERR_${routing.errorReason}`;
      offset = val.nextOffset;
    } else {
      offset = skipField(bytes, offset, wireType);
    }
  }
  return routing;
}

function decodeQueueStatus(bytes) {
  const qs = { res: 0, free: 0, maxlen: 0, meshPacketId: 0 };
  let offset = 0;
  while (offset < bytes.length) {
    const tag = readVarint(bytes, offset);
    offset = tag.nextOffset;
    const fieldNum = Number(tag.value >> 3n);
    const wireType = Number(tag.value & 0x7n);
    if (fieldNum === 1 && wireType === 0) {
      const val = readVarint(bytes, offset);
      qs.res = readInt32Varint(val.value);
      offset = val.nextOffset;
    } else if (fieldNum === 2 && wireType === 0) {
      const val = readVarint(bytes, offset);
      qs.free = Number(val.value) >>> 0;
      offset = val.nextOffset;
    } else if (fieldNum === 3 && wireType === 0) {
      const val = readVarint(bytes, offset);
      qs.maxlen = Number(val.value) >>> 0;
      offset = val.nextOffset;
    } else if (fieldNum === 4 && wireType === 0) {
      const val = readVarint(bytes, offset);
      qs.meshPacketId = Number(val.value) >>> 0;
      offset = val.nextOffset;
    } else {
      offset = skipField(bytes, offset, wireType);
    }
  }
  return qs;
}

function decodeData(bytes) {
  const data = { portnum: 0, payload: new Uint8Array(0), requestId: 0 };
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
    } else if (fieldNum === 6 && wireType === 5) {
      data.requestId = readFixed32(bytes, offset);
      offset += 4;
    } else {
      offset = skipField(bytes, offset, wireType);
    }
  }
  if (data.portnum === ROUTING_APP && data.payload.length > 0) {
    data.routing = decodeRouting(data.payload);
  }
  return data;
}

function decodeMeshPacket(bytes) {
  const packet = {
    from: 0,
    to: 0,
    channel: 0,
    decoded: null,
    encrypted: null,
    id: 0,
    rxSnr: 0,
    hopLimit: 0,
    rxRssi: 0,
    hopStart: 0,
    relayNode: 0,
  };
  let offset = 0;
  while (offset < bytes.length) {
    const tag = readVarint(bytes, offset);
    offset = tag.nextOffset;
    const fieldNum = Number(tag.value >> 3n);
    const wireType = Number(tag.value & 0x7n);
    if (fieldNum === 1 && wireType === 5) {
      packet.from = readFixed32(bytes, offset);
      offset += 4;
    } else if (fieldNum === 2 && wireType === 5) {
      packet.to = readFixed32(bytes, offset);
      offset += 4;
    } else if (fieldNum === 3 && wireType === 0) {
      const val = readVarint(bytes, offset);
      packet.channel = Number(val.value) >>> 0;
      offset = val.nextOffset;
    } else if (fieldNum === 4 && wireType === 2) {
      const { slice, nextOffset } = readLengthDelimited(bytes, offset);
      packet.decoded = decodeData(slice);
      offset = nextOffset;
    } else if (fieldNum === 5 && wireType === 2) {
      const { slice, nextOffset } = readLengthDelimited(bytes, offset);
      packet.encrypted = slice;
      offset = nextOffset;
    } else if (fieldNum === 6 && wireType === 5) {
      packet.id = readFixed32(bytes, offset);
      offset += 4;
    } else if (fieldNum === 8 && wireType === 5) {
      packet.rxSnr = readFloat32(bytes, offset);
      offset += 4;
    } else if (fieldNum === 9 && wireType === 0) {
      const val = readVarint(bytes, offset);
      packet.hopLimit = Number(val.value) >>> 0;
      offset = val.nextOffset;
    } else if (fieldNum === 12 && wireType === 0) {
      const val = readVarint(bytes, offset);
      packet.rxRssi = readInt32Varint(val.value);
      offset = val.nextOffset;
    } else if (fieldNum === 15 && wireType === 0) {
      const val = readVarint(bytes, offset);
      packet.hopStart = Number(val.value) >>> 0;
      offset = val.nextOffset;
    } else if (fieldNum === 19 && wireType === 0) {
      const val = readVarint(bytes, offset);
      packet.relayNode = Number(val.value) >>> 0;
      offset = val.nextOffset;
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
    } else if (fieldNum === 11 && wireType === 2) {
      const { slice, nextOffset } = readLengthDelimited(bytes, offset);
      result.queueStatus = decodeQueueStatus(slice);
      offset = nextOffset;
    } else {
      offset = skipField(bytes, offset, wireType);
    }
  }
  return result;
}

/** Encrypt and wrap a text payload in an MQTT ServiceEnvelope protobuf. */
export async function encodeEncryptedServiceEnvelope({
  text,
  fromNum,
  packetId = generatePacketId(),
  channelName,
  pskBase64,
  hopLimit = 3,
}) {
  const payload = textEncoder.encode(text);
  if (payload.length > DATA_PAYLOAD_LEN) {
    throw new Error(`Message exceeds ${DATA_PAYLOAD_LEN} byte Meshtastic limit (${payload.length} bytes).`);
  }
  if (!fromNum) {
    throw new Error('Valid hex Node ID (e.g. !d0ed74a1) is required for MQTT encryption.');
  }

  const keyBytes = decodePskBase64(pskBase64);
  if (keyBytes.length !== 16 && keyBytes.length !== 32) {
    throw new Error(`Invalid Channel PSK length (${keyBytes.length} bytes; expected 16 or 32).`);
  }

  const dataOut = [];
  writeTag(dataOut, 1, 0); // Data.portnum = TEXT_MESSAGE_APP
  writeVarint(dataOut, TEXT_MESSAGE_APP);
  writeBytesField(dataOut, 2, payload);

  const cryptoKey = await crypto.subtle.importKey('raw', keyBytes, 'AES-CTR', false, ['encrypt']);
  const encryptedBuf = await crypto.subtle.encrypt(
    { name: 'AES-CTR', counter: buildMeshtasticNonce(packetId, fromNum), length: 64 },
    cryptoKey,
    new Uint8Array(dataOut),
  );
  const encryptedBytes = new Uint8Array(encryptedBuf);

  const channelHash = computeChannelHash(channelName, keyBytes);
  const pktOut = [];
  writeTag(pktOut, 1, 5); // MeshPacket.from (fixed32)
  writeFixed32(pktOut, fromNum);
  writeTag(pktOut, 2, 5); // MeshPacket.to (fixed32)
  writeFixed32(pktOut, BROADCAST_NUM);
  if (channelHash > 0) {
    writeTag(pktOut, 3, 0); // MeshPacket.channel (uint32 xor hash)
    writeVarint(pktOut, channelHash);
  }
  writeBytesField(pktOut, 5, encryptedBytes); // MeshPacket.encrypted
  writeTag(pktOut, 6, 5); // MeshPacket.id (fixed32)
  writeFixed32(pktOut, packetId);
  if (hopLimit > 0) {
    writeTag(pktOut, 9, 0);
    writeVarint(pktOut, hopLimit);
  }

  const envOut = [];
  writeBytesField(envOut, 1, pktOut); // ServiceEnvelope.packet
  writeBytesField(envOut, 2, textEncoder.encode(channelName)); // ServiceEnvelope.channel_id
  writeBytesField(envOut, 3, textEncoder.encode(formatNodeId(fromNum))); // ServiceEnvelope.gateway_id
  return new Uint8Array(envOut);
}

/** Decode an MQTT ServiceEnvelope protobuf and decrypt MeshPacket.encrypted if needed. */
export async function decodeServiceEnvelope(bytes, pskBase64 = '') {
  const env = { packet: null, channelId: '', gatewayId: '' };
  let offset = 0;
  while (offset < bytes.length) {
    const tag = readVarint(bytes, offset);
    offset = tag.nextOffset;
    const fieldNum = Number(tag.value >> 3n);
    const wireType = Number(tag.value & 0x7n);

    if (fieldNum === 1 && wireType === 2) {
      const { slice, nextOffset } = readLengthDelimited(bytes, offset);
      env.packet = decodeMeshPacket(slice);
      offset = nextOffset;
    } else if (fieldNum === 2 && wireType === 2) {
      const { slice, nextOffset } = readLengthDelimited(bytes, offset);
      env.channelId = textDecoder.decode(slice);
      offset = nextOffset;
    } else if (fieldNum === 3 && wireType === 2) {
      const { slice, nextOffset } = readLengthDelimited(bytes, offset);
      env.gatewayId = textDecoder.decode(slice);
      offset = nextOffset;
    } else {
      offset = skipField(bytes, offset, wireType);
    }
  }

  if (env.packet && !env.packet.decoded && env.packet.encrypted && pskBase64.trim()) {
    try {
      const keyBytes = decodePskBase64(pskBase64);
      if (keyBytes.length === 16 || keyBytes.length === 32) {
        const cryptoKey = await crypto.subtle.importKey('raw', keyBytes, 'AES-CTR', false, ['decrypt']);
        const plainBuf = await crypto.subtle.decrypt(
          {
            name: 'AES-CTR',
            counter: buildMeshtasticNonce(env.packet.id, env.packet.from),
            length: 64,
          },
          cryptoKey,
          env.packet.encrypted,
        );
        env.packet.decoded = decodeData(new Uint8Array(plainBuf));
      }
    } catch {
      // Leave packet.decoded null if PSK doesn't match or payload is corrupt.
    }
  }

  return env;
}
