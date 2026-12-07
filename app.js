import { MeshtasticBleClient } from './ble.js';
import { MqttWsClient } from './mqtt-ws.js';
import {
  DATA_PAYLOAD_LEN,
  decodeServiceEnvelope,
  encodeEncryptedServiceEnvelope,
  formatNodeId,
  generatePacketId,
  parseNodeId,
  ROUTING_APP,
  TEXT_MESSAGE_APP,
  utf8ByteLength,
} from './proto.js';

const STORAGE_KEY = 'mesh_sender_state_v1';
const ROLE_LABELS = { 0: 'Disabled', 1: 'Primary', 2: 'Secondary' };
const ROUTING_HINTS = {
  MAX_RETRANSMIT: 'No nearby mesh node rebroadcasted the packet.',
  NO_CHANNEL: 'Target channel is disabled or missing on your radio.',
  DUTY_CYCLE_LIMIT: 'Radio hit its regional airtime duty-cycle limit.',
  NO_ROUTE: 'No route to destination node.',
  TIMEOUT: 'Mesh acknowledgment timed out.',
};

const el = {
  statusBadge: document.getElementById('statusBadge'),
  envWarning: document.getElementById('envWarning'),
  connectBtn: document.getElementById('connectBtn'),
  disconnectBtn: document.getElementById('disconnectBtn'),
  deviceInfo: document.getElementById('deviceInfo'),
  channelSelect: document.getElementById('channelSelect'),
  channelHint: document.getElementById('channelHint'),
  modeSensorBtn: document.getElementById('modeSensorBtn'),
  modeCustomBtn: document.getElementById('modeCustomBtn'),
  sensorForm: document.getElementById('sensorForm'),
  customForm: document.getElementById('customForm'),
  nodeIdInput: document.getElementById('nodeIdInput'),
  varSelect: document.getElementById('varSelect'),
  customVarWrap: document.getElementById('customVarWrap'),
  customVarInput: document.getElementById('customVarInput'),
  valueInput: document.getElementById('valueInput'),
  tsModeSelect: document.getElementById('tsModeSelect'),
  customTsWrap: document.getElementById('customTsWrap'),
  customTsInput: document.getElementById('customTsInput'),
  jsonPreview: document.getElementById('jsonPreview'),
  sensorBytes: document.getElementById('sensorBytes'),
  customMsgInput: document.getElementById('customMsgInput'),
  customBytes: document.getElementById('customBytes'),
  sendBtn: document.getElementById('sendBtn'),
  sendFeedback: document.getElementById('sendFeedback'),
  txDebugBox: document.getElementById('txDebugBox'),
  txPacketId: document.getElementById('txPacketId'),
  txStepBle: document.getElementById('txStepBle'),
  txStepQueue: document.getElementById('txStepQueue'),
  txStepAck: document.getElementById('txStepAck'),
  txMqttRow: document.getElementById('txMqttRow'),
  txStepMqtt: document.getElementById('txStepMqtt'),
  txDetail: document.getElementById('txDetail'),
  mqttBadge: document.getElementById('mqttBadge'),
  mqttEnableToggle: document.getElementById('mqttEnableToggle'),
  mqttBody: document.getElementById('mqttBody'),
  mqttUrlInput: document.getElementById('mqttUrlInput'),
  mqttUserInput: document.getElementById('mqttUserInput'),
  mqttPassInput: document.getElementById('mqttPassInput'),
  mqttRootInput: document.getElementById('mqttRootInput'),
  mqttChannelInput: document.getElementById('mqttChannelInput'),
  mqttPskInput: document.getElementById('mqttPskInput'),
  mqttRxCheck: document.getElementById('mqttRxCheck'),
  mqttTxCheck: document.getElementById('mqttTxCheck'),
  mqttConnectBtn: document.getElementById('mqttConnectBtn'),
  mqttDisconnectBtn: document.getElementById('mqttDisconnectBtn'),
  mqttHint: document.getElementById('mqttHint'),
  rxCount: document.getElementById('rxCount'),
  rxEmpty: document.getElementById('rxEmpty'),
  rxList: document.getElementById('rxList'),
  clearRxBtn: document.getElementById('clearRxBtn'),
  logList: document.getElementById('logList'),
  clearLogBtn: document.getElementById('clearLogBtn'),
};

const state = {
  mode: 'sensor',
  channelIndex: 1,
  nodeId: '',
  variable: 'is_at_school',
  customVar: '',
  value: 'true',
  tsMode: 'auto',
  customTs: '',
  customMsg: '',
  connected: false,
  connecting: false,
  sending: false,
  deviceName: '',
  radioNodeId: '',
  channels: new Map(),
  lastTx: null,
  rxMessages: [],
  mqttEnabled: false,
  mqttUrl: '',
  mqttUser: 'meshdev',
  mqttPass: 'large4cats',
  mqttRoot: 'msh/US',
  mqttChannel: 'SENG3240',
  mqttPsk: '/lUmI6wPrYPjwzvhaUgip7yiVLI939xy4tAcXwGlANQ=',
  mqttRx: true,
  mqttTx: true,
  mqttConnecting: false,
  mqttConnected: false,
  mqttError: '',
};

function loadSavedState() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return;
    const saved = JSON.parse(raw);
    if (saved && typeof saved === 'object') {
      if (saved.mode === 'sensor' || saved.mode === 'custom') state.mode = saved.mode;
      if (Number.isInteger(saved.channelIndex) && saved.channelIndex >= 0 && saved.channelIndex <= 7) {
        state.channelIndex = saved.channelIndex;
      }
      if (typeof saved.nodeId === 'string') state.nodeId = saved.nodeId;
      if (typeof saved.variable === 'string') state.variable = saved.variable;
      if (typeof saved.customVar === 'string') state.customVar = saved.customVar;
      if (typeof saved.value === 'string') state.value = saved.value;
      if (saved.tsMode === 'auto' || saved.tsMode === 'custom') state.tsMode = saved.tsMode;
      if (typeof saved.customTs === 'string') state.customTs = saved.customTs;
      if (typeof saved.customMsg === 'string') state.customMsg = saved.customMsg;
      if (typeof saved.mqttEnabled === 'boolean') state.mqttEnabled = saved.mqttEnabled;
      if (typeof saved.mqttUrl === 'string') state.mqttUrl = saved.mqttUrl;
      if (typeof saved.mqttUser === 'string') state.mqttUser = saved.mqttUser;
      if (typeof saved.mqttPass === 'string') state.mqttPass = saved.mqttPass;
      if (typeof saved.mqttRoot === 'string') state.mqttRoot = saved.mqttRoot;
      if (typeof saved.mqttChannel === 'string') state.mqttChannel = saved.mqttChannel;
      if (typeof saved.mqttPsk === 'string') state.mqttPsk = saved.mqttPsk;
      if (typeof saved.mqttRx === 'boolean') state.mqttRx = saved.mqttRx;
      if (typeof saved.mqttTx === 'boolean') state.mqttTx = saved.mqttTx;
    }
  } catch {
    // Ignore malformed localStorage state.
  }
}

function saveState() {
  try {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        mode: state.mode,
        channelIndex: state.channelIndex,
        nodeId: state.nodeId,
        variable: state.variable,
        customVar: state.customVar,
        value: state.value,
        tsMode: state.tsMode,
        customTs: state.customTs,
        customMsg: state.customMsg,
        mqttEnabled: state.mqttEnabled,
        mqttUrl: state.mqttUrl,
        mqttUser: state.mqttUser,
        mqttPass: state.mqttPass,
        mqttRoot: state.mqttRoot,
        mqttChannel: state.mqttChannel,
        mqttPsk: state.mqttPsk,
        mqttRx: state.mqttRx,
        mqttTx: state.mqttTx,
      }),
    );
  } catch {
    // Ignore storage quota errors.
  }
}

function addLog(message) {
  const time = new Date().toLocaleTimeString([], { hour12: false });
  const li = document.createElement('li');
  li.textContent = `[${time}] ${message}`;
  el.logList.prepend(li);
  while (el.logList.children.length > 12) {
    el.logList.lastElementChild.remove();
  }
}

function setBadge(text, variant) {
  el.statusBadge.textContent = text;
  el.statusBadge.className = `badge badge-${variant}`;
}

function setFeedback(text, kind = '') {
  el.sendFeedback.textContent = text;
  el.sendFeedback.className = kind ? `meta meta-${kind}` : 'meta';
}

function parseSensorValue(raw) {
  const trimmed = raw.trim();
  if (trimmed === '') return '';
  if (trimmed === 'true') return true;
  if (trimmed === 'false') return false;
  if (/^-?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(trimmed)) {
    return Number(trimmed);
  }
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith('{') && trimmed.endsWith('}')) ||
    (trimmed.startsWith('[') && trimmed.endsWith(']'))
  ) {
    try {
      return JSON.parse(trimmed);
    } catch {
      return raw;
    }
  }
  return raw;
}

function buildPayload(forSend = false) {
  if (state.mode === 'custom') {
    return state.customMsg;
  }
  const variable =
    state.variable === '__custom__' ? state.customVar.trim() : state.variable;
  const nodeId = (state.nodeId.trim() || state.radioNodeId || '!00000000').toLowerCase();
  const timestamp =
    state.tsMode === 'custom' && state.customTs.trim()
      ? state.customTs.trim()
      : forSend
        ? new Date().toISOString()
        : new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');

  return JSON.stringify({
    node_id: nodeId,
    timestamp,
    data_packs: [
      {
        variable: variable || 'is_at_school',
        value: parseSensorValue(state.value),
      },
    ],
  });
}

function renderChannels() {
  el.channelSelect.innerHTML = '';
  for (let i = 0; i < 8; i++) {
    const ch = state.channels.get(i);
    const opt = document.createElement('option');
    opt.value = String(i);
    if (ch) {
      const role = ROLE_LABELS[ch.role] ?? 'Unknown';
      const label = ch.name ? `${ch.name} (${role})` : role;
      opt.textContent = `Ch ${i} — ${label}`;
    } else {
      opt.textContent = `Ch ${i}`;
    }
    if (i === state.channelIndex) {
      opt.selected = true;
    }
    el.channelSelect.appendChild(opt);
  }
}

function renderBytes(targetEl, byteLen) {
  targetEl.textContent = `${byteLen} / ${DATA_PAYLOAD_LEN} B`;
  targetEl.className = byteLen > DATA_PAYLOAD_LEN ? 'bytes bytes-over' : 'bytes';
}

function render() {
  if (state.connecting) {
    setBadge('Connecting...', 'busy');
  } else if (state.connected) {
    setBadge('Connected', 'ok');
  } else {
    setBadge('Disconnected', 'idle');
  }

  el.connectBtn.disabled = state.connecting || state.connected;
  el.connectBtn.textContent = state.connected ? 'Connected' : state.connecting ? 'Connecting...' : 'Connect Bluetooth';
  el.disconnectBtn.classList.toggle('hidden', !state.connected);

  if (state.connected) {
    const idLabel = state.radioNodeId ? ` (${state.radioNodeId})` : '';
    el.deviceInfo.textContent = `Connected to ${state.deviceName}${idLabel}`;
  } else {
    el.deviceInfo.textContent = 'Pair with your Meshtastic radio over BLE (use Bluefy on iPhone).';
  }

  const isSensor = state.mode === 'sensor';
  el.modeSensorBtn.classList.toggle('active', isSensor);
  el.modeSensorBtn.setAttribute('aria-selected', String(isSensor));
  el.modeCustomBtn.classList.toggle('active', !isSensor);
  el.modeCustomBtn.setAttribute('aria-selected', String(!isSensor));
  el.sensorForm.classList.toggle('hidden', !isSensor);
  el.customForm.classList.toggle('hidden', isSensor);

  el.customVarWrap.classList.toggle('hidden', state.variable !== '__custom__');
  el.customTsWrap.classList.toggle('hidden', state.tsMode !== 'custom');

  const previewText = buildPayload(false);
  const byteLen = utf8ByteLength(previewText);
  if (isSensor) {
    el.jsonPreview.textContent = previewText;
    renderBytes(el.sensorBytes, byteLen);
  } else {
    renderBytes(el.customBytes, byteLen);
  }

  const chInfo = state.channels.get(state.channelIndex);
  const chName = chInfo?.name ? ` (${chInfo.name})` : '';
  const mqttReady = state.mqttEnabled && state.mqttConnected && state.mqttTx;
  const canSend = state.connected || mqttReady;

  if (state.sending) {
    el.sendBtn.textContent = 'Sending...';
  } else if (state.connected && mqttReady) {
    el.sendBtn.textContent = `Send to Ch ${state.channelIndex}${chName} + MQTT`;
  } else if (!state.connected && mqttReady) {
    el.sendBtn.textContent = `Send via MQTT (${state.mqttChannel || 'SENG3240'})`;
  } else {
    el.sendBtn.textContent = `Send to Channel ${state.channelIndex}${chName}`;
  }

  const emptyCustom = !isSensor && state.customMsg.trim().length === 0;
  const emptyVar = isSensor && state.variable === '__custom__' && state.customVar.trim().length === 0;
  const overLimit = byteLen > DATA_PAYLOAD_LEN;
  el.sendBtn.disabled = !canSend || state.sending || emptyCustom || emptyVar || overLimit;

  renderMqtt();
  renderTxDebug();
}

function renderMqtt() {
  el.mqttEnableToggle.checked = state.mqttEnabled;
  el.mqttBody.classList.toggle('hidden', !state.mqttEnabled);

  if (!state.mqttEnabled) {
    el.mqttBadge.textContent = 'Off';
    el.mqttBadge.className = 'badge badge-idle';
  } else if (state.mqttConnecting) {
    el.mqttBadge.textContent = 'Connecting...';
    el.mqttBadge.className = 'badge badge-busy';
  } else if (state.mqttConnected) {
    el.mqttBadge.textContent = 'Connected';
    el.mqttBadge.className = 'badge badge-ok';
  } else if (state.mqttError) {
    el.mqttBadge.textContent = 'Error';
    el.mqttBadge.className = 'badge badge-err';
  } else {
    el.mqttBadge.textContent = 'Disconnected';
    el.mqttBadge.className = 'badge badge-idle';
  }

  el.mqttConnectBtn.disabled = !state.mqttEnabled || state.mqttConnecting || state.mqttConnected;
  el.mqttConnectBtn.textContent = state.mqttConnected
    ? 'MQTT Connected'
    : state.mqttConnecting
      ? 'Connecting...'
      : 'Connect MQTT';
  el.mqttDisconnectBtn.classList.toggle('hidden', !state.mqttConnected);

  if (state.mqttError) {
    el.mqttHint.textContent = state.mqttError;
    el.mqttHint.className = 'meta meta-err';
  } else if (state.mqttConnected) {
    const root = cleanRootTopic();
    const ch = state.mqttChannel.trim() || 'SENG3240';
    el.mqttHint.textContent = `Topic: ${root}/2/e/${ch}/#`;
    el.mqttHint.className = 'meta meta-ok';
  } else {
    el.mqttHint.textContent = 'Browsers require a wss:// bridge for mqtt.meshtastic.org:1883 (see README).';
    el.mqttHint.className = 'meta';
  }
}

function cleanRootTopic() {
  return (state.mqttRoot.trim() || 'msh/US').replace(/\/+$/, '');
}

function setTxStep(targetEl, text, tone) {
  targetEl.textContent = text;
  targetEl.className = tone ? `tx-val tx-${tone}` : 'tx-val';
}

function formatPacketMeta(packet) {
  const parts = [];
  if (packet.hopStart > 0) {
    const hops = Math.max(0, packet.hopStart - packet.hopLimit);
    parts.push(`${hops}/${packet.hopStart} hops`);
  }
  if (packet.rxSnr) parts.push(`SNR ${packet.rxSnr.toFixed(1)} dB`);
  if (packet.rxRssi) parts.push(`RSSI ${packet.rxRssi} dBm`);
  if (packet.relayNode) parts.push(`relay 0x${(packet.relayNode & 0xff).toString(16).padStart(2, '0')}`);
  return parts.join(', ');
}

function formatChannelLabel(channelIndex) {
  const ch = state.channels.get(channelIndex);
  if (ch?.name) return `Ch ${channelIndex} · ${ch.name}`;
  if (ch?.role === 1) return `Ch ${channelIndex} · Primary`;
  return `Ch ${channelIndex}`;
}

function renderRxLog() {
  const count = state.rxMessages.length;
  el.rxCount.textContent = String(count);
  el.rxEmpty.classList.toggle('hidden', count > 0);
  el.rxList.classList.toggle('hidden', count === 0);
  el.rxList.innerHTML = '';

  for (const item of state.rxMessages) {
    const li = document.createElement('li');
    li.className = 'rx-item';

    const metaRow = document.createElement('div');
    metaRow.className = 'rx-meta';

    const chBadge = document.createElement('span');
    chBadge.className = item.isMqtt ? 'rx-ch rx-ch-mqtt' : 'rx-ch';
    const label = item.channelName || formatChannelLabel(item.channel);
    chBadge.textContent = item.source === 'LoRa + MQTT' ? `${label} · LoRa+MQTT` : label;

    const senderTime = document.createElement('span');
    senderTime.className = 'rx-sender';
    senderTime.textContent = `${item.from} · ${item.time}`;

    metaRow.append(chBadge, senderTime);

    const textEl = document.createElement('p');
    textEl.className = 'rx-text';
    textEl.textContent = item.text;

    li.append(metaRow, textEl);

    if (item.meta) {
      const signalEl = document.createElement('span');
      signalEl.className = 'rx-signal';
      signalEl.textContent = item.meta;
      li.appendChild(signalEl);
    }

    el.rxList.appendChild(li);
  }
}

function recordRxMessage({ packetId, fromNum, channel = 0, channelName = '', text, meta = '', source = 'LoRa', isMqtt = false }) {
  const dedupKey = fromNum && packetId ? `${fromNum >>> 0}:${packetId >>> 0}` : '';
  if (dedupKey) {
    const existing = state.rxMessages.find((m) => m.dedupKey === dedupKey);
    if (existing) {
      if (existing.source !== source && existing.source !== 'LoRa + MQTT') {
        existing.source = 'LoRa + MQTT';
        renderRxLog();
      }
      return false;
    }
  }

  const from = fromNum ? formatNodeId(fromNum) : 'unknown';
  const time = new Date().toLocaleTimeString([], { hour12: false });
  state.rxMessages.unshift({
    dedupKey,
    channel,
    channelName,
    from,
    text,
    meta,
    source,
    isMqtt,
    time,
  });
  if (state.rxMessages.length > 50) {
    state.rxMessages.length = 50;
  }
  renderRxLog();
  return true;
}

function renderTxDebug() {
  const tx = state.lastTx;
  if (!tx) {
    el.txDebugBox.classList.add('hidden');
    return;
  }
  el.txDebugBox.classList.remove('hidden');
  el.txPacketId.textContent = `#${tx.packetId} · Ch ${tx.channelIndex}`;
  setTxStep(el.txStepBle, tx.bleText, tx.bleTone);
  setTxStep(el.txStepQueue, tx.queueText, tx.queueTone);
  setTxStep(el.txStepAck, tx.ackText, tx.ackTone);
  el.txMqttRow.classList.toggle('hidden', !tx.showMqtt);
  if (tx.showMqtt) {
    setTxStep(el.txStepMqtt, tx.mqttText, tx.mqttTone);
  }
  el.txDetail.textContent = tx.detail;
}

const mqtt = new MqttWsClient({
  async onMessage(topic, payloadBytes) {
    if (!state.mqttEnabled || !state.mqttRx) return;
    try {
      const env = await decodeServiceEnvelope(payloadBytes, state.mqttPsk);
      const pkt = env.packet;
      if (!pkt?.decoded || pkt.decoded.portnum !== TEXT_MESSAGE_APP) return;

      const text = new TextDecoder().decode(pkt.decoded.payload);
      const chName = env.channelId || state.mqttChannel || 'MQTT';
      const meta = env.gatewayId ? `gw ${env.gatewayId}` : '';
      const added = recordRxMessage({
        packetId: pkt.id,
        fromNum: pkt.from,
        channel: pkt.channel,
        channelName: `MQTT · ${chName}`,
        text,
        meta,
        source: 'MQTT',
        isMqtt: true,
      });
      if (added) {
        addLog(`RX MQTT (${chName}) ${formatNodeId(pkt.from)}: ${text}`);
      }
    } catch {
      // Ignore unparseable/non-matching envelopes on shared topics.
    }
  },
  onDisconnect() {
    state.mqttConnected = false;
    state.mqttConnecting = false;
    addLog('MQTT disconnected.');
    render();
  },
  onError(err) {
    state.mqttError = err.message;
    addLog(`MQTT error: ${err.message}`);
    render();
  },
});

async function connectMqtt() {
  state.mqttConnecting = true;
  state.mqttError = '';
  render();
  try {
    await mqtt.connect({
      url: state.mqttUrl,
      username: state.mqttUser,
      password: state.mqttPass,
    });
    state.mqttConnected = true;
    state.mqttConnecting = false;
    const subTopic = `${cleanRootTopic()}/2/e/${state.mqttChannel.trim() || 'SENG3240'}/#`;
    if (state.mqttRx) {
      mqtt.subscribe(subTopic);
      addLog(`MQTT connected & subscribed: ${subTopic}`);
    } else {
      addLog('MQTT connected (TX only).');
    }
  } catch (err) {
    state.mqttConnected = false;
    state.mqttConnecting = false;
    state.mqttError = err.message || 'MQTT connection failed.';
    addLog(`MQTT connect failed: ${state.mqttError}`);
  }
  render();
}

const ble = new MeshtasticBleClient({
  onFromRadio(msg) {
    if (msg.myInfo?.myNodeNum) {
      const nodeId = formatNodeId(msg.myInfo.myNodeNum);
      state.radioNodeId = nodeId;
      if (!state.nodeId.trim()) {
        state.nodeId = nodeId;
        el.nodeIdInput.value = nodeId;
        saveState();
      }
      addLog(`Radio node ID: ${nodeId}`);
      render();
    }

    if (msg.channel) {
      state.channels.set(msg.channel.index, msg.channel);
      renderChannels();
      renderRxLog();
      render();
    }

    if (msg.configCompleteId) {
      const activeCount = [...state.channels.values()].filter((c) => c.role !== 0).length;
      el.channelHint.textContent = `Loaded ${activeCount} active channel(s) from radio.`;
      addLog(`Synced ${state.channels.size} channel slot(s).`);
    }

    if (msg.queueStatus && state.lastTx && msg.queueStatus.meshPacketId === state.lastTx.packetId) {
      const qs = msg.queueStatus;
      if (qs.res === 0) {
        state.lastTx.queueText = `Queued (${qs.free}/${qs.maxlen} free)`;
        state.lastTx.queueTone = 'ok';
        addLog(`TX #${qs.meshPacketId} queued on radio (${qs.free}/${qs.maxlen} free).`);
      } else {
        state.lastTx.queueText = `Error (res=${qs.res})`;
        state.lastTx.queueTone = 'err';
        state.lastTx.ackText = 'Not transmitted';
        state.lastTx.ackTone = 'err';
        state.lastTx.detail = `Radio rejected packet from TX queue (code ${qs.res}).`;
        addLog(`TX #${qs.meshPacketId} queue error: res=${qs.res}`);
      }
      renderTxDebug();
    }

    if (msg.packet?.decoded?.portnum === ROUTING_APP) {
      const reqId = msg.packet.decoded.requestId;
      const routing = msg.packet.decoded.routing || { errorReason: 0, errorName: 'NONE' };
      const meta = formatPacketMeta(msg.packet);
      const isMatch = state.lastTx && reqId === state.lastTx.packetId;

      if (routing.errorReason === 0) {
        addLog(`ACK #${reqId}${meta ? ` (${meta})` : ''}`);
        if (isMatch) {
          state.lastTx.ackText = 'Implicit ACK';
          state.lastTx.ackTone = 'ok';
          state.lastTx.detail = meta
            ? `Rebroadcast heard on mesh (${meta}).`
            : 'At least one nearby mesh node heard and rebroadcasted your packet.';
        }
      } else {
        const hint = ROUTING_HINTS[routing.errorName] || `Routing error: ${routing.errorName}.`;
        addLog(`NAK #${reqId}: ${routing.errorName}${meta ? ` (${meta})` : ''}`);
        if (isMatch) {
          state.lastTx.ackText = `Failed (${routing.errorName})`;
          state.lastTx.ackTone = 'err';
          state.lastTx.detail = meta ? `${hint} (${meta})` : hint;
        }
      }
      renderTxDebug();
    }

    if (msg.packet?.decoded?.portnum === TEXT_MESSAGE_APP) {
      const text = new TextDecoder().decode(msg.packet.decoded.payload);
      const channel = msg.packet.channel ?? 0;
      const meta = formatPacketMeta(msg.packet);
      const added = recordRxMessage({
        packetId: msg.packet.id,
        fromNum: msg.packet.from,
        channel,
        text,
        meta,
        source: 'LoRa',
        isMqtt: false,
      });
      if (added) {
        addLog(`RX ${formatChannelLabel(channel)} ${formatNodeId(msg.packet.from)}${meta ? ` [${meta}]` : ''}: ${text}`);
      }
    }
  },
  onDisconnect() {
    state.connected = false;
    state.connecting = false;
    state.sending = false;
    setBadge('Disconnected', 'idle');
    addLog('Bluetooth disconnected.');
    render();
  },
  onError(err) {
    addLog(`BLE error: ${err.message}`);
  },
});

function checkEnvironment() {
  if (!window.isSecureContext) {
    el.envWarning.textContent =
      'This page is not running over HTTPS. Web Bluetooth requires HTTPS (or localhost).';
    el.envWarning.classList.remove('hidden');
    return;
  }
  if (!navigator.bluetooth) {
    const isIos = /iPhone|iPad|iPod/i.test(navigator.userAgent);
    el.envWarning.textContent = isIos
      ? 'Web Bluetooth is missing in this browser. On iPhone, open this URL in Bluefy (Safari does not support Web Bluetooth).'
      : 'Web Bluetooth is not supported in this browser. Use Bluefy on iPhone or Chrome/Edge on desktop or Android.';
    el.envWarning.classList.remove('hidden');
  }
}

function syncInputsFromState() {
  el.nodeIdInput.value = state.nodeId;
  el.varSelect.value = state.variable;
  el.customVarInput.value = state.customVar;
  el.valueInput.value = state.value;
  el.tsModeSelect.value = state.tsMode;
  el.customTsInput.value = state.customTs;
  el.customMsgInput.value = state.customMsg;
  el.mqttEnableToggle.checked = state.mqttEnabled;
  el.mqttUrlInput.value = state.mqttUrl;
  el.mqttUserInput.value = state.mqttUser;
  el.mqttPassInput.value = state.mqttPass;
  el.mqttRootInput.value = state.mqttRoot;
  el.mqttChannelInput.value = state.mqttChannel;
  el.mqttPskInput.value = state.mqttPsk;
  el.mqttRxCheck.checked = state.mqttRx;
  el.mqttTxCheck.checked = state.mqttTx;
  renderChannels();
  renderRxLog();
  render();
}

function bindEvents() {
  el.connectBtn.addEventListener('click', async () => {
    state.connecting = true;
    state.channels.clear();
    setFeedback('');
    render();
    try {
      const info = await ble.connect();
      state.connected = true;
      state.connecting = false;
      state.deviceName = info.name;
      addLog(`Connected to ${info.name}`);
      render();
    } catch (err) {
      state.connected = false;
      state.connecting = false;
      setBadge('Error', 'err');
      setFeedback(err.message || 'Failed to connect.', 'err');
      addLog(`Connect failed: ${err.message}`);
      render();
    }
  });

  el.disconnectBtn.addEventListener('click', async () => {
    await ble.disconnect();
    state.connected = false;
    state.connecting = false;
    addLog('Disconnected.');
    render();
  });

  el.channelSelect.addEventListener('change', () => {
    state.channelIndex = Number(el.channelSelect.value);
    saveState();
    render();
  });

  el.modeSensorBtn.addEventListener('click', () => {
    state.mode = 'sensor';
    saveState();
    render();
  });

  el.modeCustomBtn.addEventListener('click', () => {
    state.mode = 'custom';
    saveState();
    render();
  });

  const bindField = (input, key) => {
    input.addEventListener('input', () => {
      state[key] = input.value;
      saveState();
      render();
    });
  };

  bindField(el.nodeIdInput, 'nodeId');
  bindField(el.customVarInput, 'customVar');
  bindField(el.valueInput, 'value');
  bindField(el.customTsInput, 'customTs');
  bindField(el.customMsgInput, 'customMsg');
  bindField(el.mqttUrlInput, 'mqttUrl');
  bindField(el.mqttUserInput, 'mqttUser');
  bindField(el.mqttPassInput, 'mqttPass');
  bindField(el.mqttRootInput, 'mqttRoot');
  bindField(el.mqttChannelInput, 'mqttChannel');
  bindField(el.mqttPskInput, 'mqttPsk');

  el.mqttEnableToggle.addEventListener('change', () => {
    state.mqttEnabled = el.mqttEnableToggle.checked;
    state.mqttError = '';
    if (!state.mqttEnabled) {
      mqtt.disconnect();
      state.mqttConnected = false;
      state.mqttConnecting = false;
    }
    saveState();
    render();
  });

  el.mqttRxCheck.addEventListener('change', () => {
    state.mqttRx = el.mqttRxCheck.checked;
    saveState();
    if (state.mqttConnected && state.mqttRx) {
      const subTopic = `${cleanRootTopic()}/2/e/${state.mqttChannel.trim() || 'SENG3240'}/#`;
      mqtt.subscribe(subTopic);
      addLog(`MQTT subscribed: ${subTopic}`);
    }
  });

  el.mqttTxCheck.addEventListener('change', () => {
    state.mqttTx = el.mqttTxCheck.checked;
    saveState();
    render();
  });

  el.mqttConnectBtn.addEventListener('click', () => {
    void connectMqtt();
  });

  el.mqttDisconnectBtn.addEventListener('click', () => {
    mqtt.disconnect();
    state.mqttConnected = false;
    state.mqttConnecting = false;
    state.mqttError = '';
    addLog('MQTT disconnected.');
    render();
  });

  el.varSelect.addEventListener('change', () => {
    state.variable = el.varSelect.value;
    saveState();
    render();
  });

  el.tsModeSelect.addEventListener('change', () => {
    state.tsMode = el.tsModeSelect.value;
    saveState();
    render();
  });

  el.sendBtn.addEventListener('click', async () => {
    const payload = buildPayload(true);
    const bytes = utf8ByteLength(payload);
    if (bytes > DATA_PAYLOAD_LEN) {
      setFeedback(`Payload is ${bytes} bytes (max ${DATA_PAYLOAD_LEN}).`, 'err');
      return;
    }

    state.sending = true;
    setFeedback('');
    const packetId = generatePacketId();
    const useBle = state.connected;
    const useMqtt = state.mqttEnabled && state.mqttConnected && state.mqttTx;

    state.lastTx = {
      packetId,
      channelIndex: state.channelIndex,
      bleText: useBle ? 'Writing...' : 'Skipped',
      bleTone: useBle ? 'pending' : '',
      queueText: useBle ? 'Waiting...' : '-',
      queueTone: useBle ? 'pending' : '',
      ackText: useBle ? 'Waiting...' : '-',
      ackTone: useBle ? 'pending' : '',
      showMqtt: useMqtt,
      mqttText: useMqtt ? 'Publishing...' : '-',
      mqttTone: useMqtt ? 'pending' : '',
      detail: useBle
        ? 'Sending packet over BLE to your radio...'
        : 'Publishing encrypted ServiceEnvelope over MQTT...',
    };
    render();

    const errors = [];
    try {
      if (useBle) {
        try {
          await ble.sendText(payload, state.channelIndex, packetId);
          state.lastTx.bleText = 'Sent';
          state.lastTx.bleTone = 'ok';
          if (state.lastTx.ackTone === 'pending') {
            state.lastTx.detail = 'Waiting for radio TX queue and mesh rebroadcast (implicit ACK)...';
          }
          addLog(`TX LoRa Ch ${state.channelIndex} (#${packetId}): ${payload}`);
        } catch (err) {
          state.lastTx.bleText = 'Write failed';
          state.lastTx.bleTone = 'err';
          state.lastTx.queueText = '-';
          state.lastTx.queueTone = '';
          state.lastTx.ackText = '-';
          state.lastTx.ackTone = '';
          errors.push(`BLE: ${err.message}`);
          addLog(`LoRa send failed: ${err.message}`);
        }
      }

      if (useMqtt) {
        try {
          const senderStr = (state.nodeId.trim() || state.radioNodeId).toLowerCase();
          const fromNum = parseNodeId(senderStr);
          if (!fromNum) {
            throw new Error('Set a valid hex Node ID (e.g. !d0ed74a1) for MQTT TX.');
          }
          const chName = state.mqttChannel.trim() || 'SENG3240';
          const envelope = await encodeEncryptedServiceEnvelope({
            text: payload,
            fromNum,
            packetId,
            channelName: chName,
            pskBase64: state.mqttPsk,
          });
          const pubTopic = `${cleanRootTopic()}/2/e/${chName}/${formatNodeId(fromNum)}`;
          mqtt.publish(pubTopic, envelope);
          state.lastTx.mqttText = 'Published';
          state.lastTx.mqttTone = 'ok';
          if (!useBle) {
            state.lastTx.detail = `Published to ${pubTopic}`;
          }
          addLog(`TX MQTT ${pubTopic} (#${packetId})`);
        } catch (err) {
          state.lastTx.mqttText = 'Failed';
          state.lastTx.mqttTone = 'err';
          errors.push(`MQTT: ${err.message}`);
          addLog(`MQTT send failed: ${err.message}`);
        }
      }

      if (errors.length > 0) {
        state.lastTx.detail = errors.join(' | ');
        setFeedback(errors.join(' | '), 'err');
      } else {
        setFeedback(`Sent packet #${packetId}.`, 'ok');
      }
    } finally {
      state.sending = false;
      render();
    }
  });

  el.clearRxBtn.addEventListener('click', () => {
    state.rxMessages = [];
    renderRxLog();
  });

  el.clearLogBtn.addEventListener('click', () => {
    el.logList.innerHTML = '';
  });
}

if ('serviceWorker' in navigator && window.isSecureContext) {
  navigator.serviceWorker.register('./sw.js').catch(() => {});
}

loadSavedState();
checkEnvironment();
syncInputsFromState();
bindEvents();
