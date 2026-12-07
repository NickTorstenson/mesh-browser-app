const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

function encodeUtf8Field(str) {
  const bytes = textEncoder.encode(str);
  const out = new Uint8Array(2 + bytes.length);
  out[0] = (bytes.length >> 8) & 0xff;
  out[1] = bytes.length & 0xff;
  out.set(bytes, 2);
  return out;
}

function encodeRemainingLength(len) {
  const out = [];
  let x = len;
  do {
    let encoded = x & 0x7f;
    x >>= 7;
    if (x > 0) encoded |= 0x80;
    out.push(encoded);
  } while (x > 0);
  return new Uint8Array(out);
}

function buildPacket(headerByte, chunks) {
  let bodyLen = 0;
  for (const chunk of chunks) bodyLen += chunk.length;
  const remLen = encodeRemainingLength(bodyLen);
  const pkt = new Uint8Array(1 + remLen.length + bodyLen);
  pkt[0] = headerByte;
  pkt.set(remLen, 1);
  let offset = 1 + remLen.length;
  for (const chunk of chunks) {
    pkt.set(chunk, offset);
    offset += chunk.length;
  }
  return pkt;
}

function concatBytes(a, b) {
  if (a.length === 0) return b;
  const out = new Uint8Array(a.length + b.length);
  out.set(a, 0);
  out.set(b, a.length);
  return out;
}

function tryReadPacket(buf) {
  if (buf.length < 2) return null;
  let multiplier = 1;
  let value = 0;
  let idx = 1;
  let encodedByte = 0;
  do {
    if (idx >= buf.length) return null;
    encodedByte = buf[idx++];
    value += (encodedByte & 0x7f) * multiplier;
    if (multiplier > 128 * 128 * 128) {
      throw new Error('Malformed MQTT remaining length');
    }
    multiplier *= 128;
  } while ((encodedByte & 0x80) !== 0);

  const totalLen = idx + value;
  if (buf.length < totalLen) return null;

  return {
    header: buf[0],
    body: buf.subarray(idx, totalLen),
    rest: buf.subarray(totalLen),
  };
}

const CONNACK_ERRORS = {
  1: 'Unacceptable protocol version',
  2: 'Identifier rejected',
  3: 'Broker unavailable',
  4: 'Bad username or password',
  5: 'Not authorized',
};

export class MqttWsClient {
  constructor(handlers = {}) {
    this.handlers = handlers;
    this.ws = null;
    this.rxBuffer = new Uint8Array(0);
    this.nextPacketId = 1;
    this.pingTimer = null;
    this.connected = false;
    this.connectPromise = null;
  }

  get isConnected() {
    return this.connected && this.ws?.readyState === WebSocket.OPEN;
  }

  allocPacketId() {
    const id = this.nextPacketId;
    this.nextPacketId = this.nextPacketId >= 0xffff ? 1 : this.nextPacketId + 1;
    return id;
  }

  async connect({ url, username = '', password = '', clientId }) {
    this.disconnect();
    if (!url || !/^wss?:\/\//i.test(url.trim())) {
      throw new Error('MQTT WebSocket URL must start with wss:// (or ws://localhost).');
    }
    if (window.isSecureContext && window.location.protocol === 'https:' && /^ws:\/\//i.test(url.trim())) {
      throw new Error('HTTPS pages require wss:// (secure WebSocket) for MQTT.');
    }

    const cleanUrl = url.trim();
    const id = clientId || `mesh-web-${Math.floor(Math.random() * 0xfffff).toString(16)}`;

    return new Promise((resolve, reject) => {
      let settled = false;
      const ws = new WebSocket(cleanUrl, 'mqtt');
      ws.binaryType = 'arraybuffer';
      this.ws = ws;
      this.rxBuffer = new Uint8Array(0);

      const fail = (err) => {
        if (!settled) {
          settled = true;
          this.cleanup();
          reject(err);
        }
      };

      const timer = setTimeout(() => {
        fail(new Error('MQTT connection timed out.'));
      }, 10000);

      ws.addEventListener('open', () => {
        let flags = 0x02; // Clean session
        const payloadChunks = [encodeUtf8Field(id)];
        if (username) {
          flags |= 0x80;
          payloadChunks.push(encodeUtf8Field(username));
        }
        if (password) {
          flags |= 0x40;
          payloadChunks.push(encodeUtf8Field(password));
        }
        const varHeader = new Uint8Array([
          0x00, 0x04, 0x4d, 0x51, 0x54, 0x54, // "MQTT"
          0x04, // Protocol level 3.1.1
          flags,
          0x00, 0x1e, // Keepalive 30s
        ]);
        ws.send(buildPacket(0x10, [varHeader, ...payloadChunks]));
      });

      ws.addEventListener('message', (event) => {
        const chunk = new Uint8Array(event.data);
        this.rxBuffer = concatBytes(this.rxBuffer, chunk);

        try {
          while (true) {
            const pkt = tryReadPacket(this.rxBuffer);
            if (!pkt) break;
            this.rxBuffer = pkt.rest;

            const type = pkt.header >> 4;
            if (type === 2) {
              // CONNACK
              clearTimeout(timer);
              const rc = pkt.body[1];
              if (rc === 0) {
                this.connected = true;
                this.startKeepalive();
                if (!settled) {
                  settled = true;
                  resolve();
                }
              } else {
                const msg = CONNACK_ERRORS[rc] || `MQTT CONNACK error (${rc})`;
                fail(new Error(msg));
              }
            } else if (type === 3) {
              // PUBLISH
              this.handlePublish(pkt.header, pkt.body);
            } else if (type === 9) {
              // SUBACK
              const rc = pkt.body[2];
              if (rc === 0x80) {
                this.handlers.onError?.(new Error('MQTT broker rejected topic subscription.'));
              }
            }
          }
        } catch (err) {
          this.handlers.onError?.(err);
          fail(err);
        }
      });

      ws.addEventListener('error', () => {
        clearTimeout(timer);
        fail(new Error('WebSocket connection to MQTT broker failed.'));
      });

      ws.addEventListener('close', () => {
        clearTimeout(timer);
        const wasConnected = this.connected;
        this.cleanup();
        if (!settled) {
          settled = true;
          reject(new Error('MQTT WebSocket closed before CONNACK.'));
        } else if (wasConnected) {
          this.handlers.onDisconnect?.();
        }
      });
    });
  }

  handlePublish(header, body) {
    const qos = (header & 0x06) >> 1;
    const topicLen = (body[0] << 8) | body[1];
    let offset = 2;
    const topic = textDecoder.decode(body.subarray(offset, offset + topicLen));
    offset += topicLen;

    if (qos > 0) {
      const packetIdHi = body[offset];
      const packetIdLo = body[offset + 1];
      offset += 2;
      if (qos === 1 && this.isConnected) {
        this.ws.send(new Uint8Array([0x40, 0x02, packetIdHi, packetIdLo]));
      }
    }

    const payload = body.subarray(offset);
    this.handlers.onMessage?.(topic, payload);
  }

  subscribe(topic) {
    if (!this.isConnected) {
      throw new Error('MQTT is not connected.');
    }
    const packetId = this.allocPacketId();
    const idBytes = new Uint8Array([(packetId >> 8) & 0xff, packetId & 0xff]);
    const topicBytes = encodeUtf8Field(topic);
    const qosByte = new Uint8Array([0x00]);
    this.ws.send(buildPacket(0x82, [idBytes, topicBytes, qosByte]));
  }

  publish(topic, payloadBytes) {
    if (!this.isConnected) {
      throw new Error('MQTT is not connected.');
    }
    const topicBytes = encodeUtf8Field(topic);
    this.ws.send(buildPacket(0x30, [topicBytes, payloadBytes]));
  }

  startKeepalive() {
    this.stopKeepalive();
    this.pingTimer = setInterval(() => {
      if (this.isConnected) {
        this.ws.send(new Uint8Array([0xc0, 0x00]));
      }
    }, 25000);
  }

  stopKeepalive() {
    if (this.pingTimer) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
  }

  cleanup() {
    this.stopKeepalive();
    this.connected = false;
    this.ws = null;
    this.rxBuffer = new Uint8Array(0);
  }

  disconnect() {
    const ws = this.ws;
    this.stopKeepalive();
    this.connected = false;
    if (ws) {
      if (ws.readyState === WebSocket.OPEN) {
        try {
          ws.send(new Uint8Array([0xe0, 0x00]));
        } catch {
          // Ignore send errors while closing.
        }
      }
      try {
        ws.close();
      } catch {
        // Ignore close errors.
      }
    }
    this.ws = null;
    this.rxBuffer = new Uint8Array(0);
  }
}
