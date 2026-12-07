import crypto from 'node:crypto';
import http from 'node:http';
import net from 'node:net';

const LISTEN_PORT = Number(process.env.BRIDGE_PORT || 8084);
const MQTT_HOST = process.env.MQTT_HOST || 'mqtt.meshtastic.org';
const MQTT_PORT = Number(process.env.MQTT_PORT || 1883);
const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

function encodeWsFrame(opcode, payload) {
  const len = payload.length;
  let header;
  if (len < 126) {
    header = Buffer.allocUnsafe(2);
    header[0] = 0x80 | opcode;
    header[1] = len;
  } else if (len < 65536) {
    header = Buffer.allocUnsafe(4);
    header[0] = 0x80 | opcode;
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.allocUnsafe(10);
    header[0] = 0x80 | opcode;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  return Buffer.concat([header, payload]);
}

function tryDecodeWsFrame(buf) {
  if (buf.length < 2) return null;
  const opcode = buf[0] & 0x0f;
  const masked = (buf[1] & 0x80) !== 0;
  let payloadLen = buf[1] & 0x7f;
  let offset = 2;

  if (payloadLen === 126) {
    if (buf.length < offset + 2) return null;
    payloadLen = buf.readUInt16BE(offset);
    offset += 2;
  } else if (payloadLen === 127) {
    if (buf.length < offset + 8) return null;
    payloadLen = Number(buf.readBigUInt64BE(offset));
    offset += 8;
  }

  const maskLen = masked ? 4 : 0;
  if (buf.length < offset + maskLen + payloadLen) return null;

  let payload = buf.subarray(offset + maskLen, offset + maskLen + payloadLen);
  if (masked) {
    const mask = buf.subarray(offset, offset + 4);
    payload = Buffer.from(payload);
    for (let i = 0; i < payload.length; i++) {
      payload[i] ^= mask[i & 3];
    }
  }

  return {
    opcode,
    payload,
    rest: buf.subarray(offset + maskLen + payloadLen),
  };
}

const server = http.createServer((_req, res) => {
  res.writeHead(200, { 'Content-Type': 'text/plain' });
  res.end(`MQTT WebSocket bridge -> ${MQTT_HOST}:${MQTT_PORT}\n`);
});

server.on('upgrade', (req, socket) => {
  const key = req.headers['sec-websocket-key'];
  if (!key) {
    socket.destroy();
    return;
  }

  const accept = crypto.createHash('sha1').update(key + WS_GUID).digest('base64');
  const protocols = String(req.headers['sec-websocket-protocol'] || '')
    .split(',')
    .map((p) => p.trim());
  const headers = [
    'HTTP/1.1 101 Switching Protocols',
    'Upgrade: websocket',
    'Connection: Upgrade',
    `Sec-WebSocket-Accept: ${accept}`,
  ];
  if (protocols.includes('mqtt')) {
    headers.push('Sec-WebSocket-Protocol: mqtt');
  }
  socket.write(headers.join('\r\n') + '\r\n\r\n');

  const tcp = net.createConnection({ host: MQTT_HOST, port: MQTT_PORT });
  let wsBuf = Buffer.alloc(0);

  tcp.on('data', (chunk) => {
    if (!socket.destroyed) {
      socket.write(encodeWsFrame(0x02, chunk));
    }
  });

  tcp.on('error', () => socket.destroy());
  tcp.on('close', () => {
    if (!socket.destroyed) socket.end(encodeWsFrame(0x08, Buffer.alloc(0)));
  });

  socket.on('data', (chunk) => {
    wsBuf = Buffer.concat([wsBuf, chunk]);
    while (true) {
      const frame = tryDecodeWsFrame(wsBuf);
      if (!frame) break;
      wsBuf = frame.rest;

      if (frame.opcode === 0x08) {
        tcp.destroy();
        socket.end();
        break;
      }
      if (frame.opcode === 0x09) {
        socket.write(encodeWsFrame(0x0a, frame.payload));
        continue;
      }
      if (frame.opcode === 0x02 || frame.opcode === 0x01 || frame.opcode === 0x00) {
        if (!tcp.destroyed) tcp.write(frame.payload);
      }
    }
  });

  socket.on('error', () => tcp.destroy());
  socket.on('close', () => tcp.destroy());
});

server.listen(LISTEN_PORT, () => {
  console.log(`MQTT WS bridge listening on ws://localhost:${LISTEN_PORT} -> ${MQTT_HOST}:${MQTT_PORT}`);
});
