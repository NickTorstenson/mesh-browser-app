import { MeshtasticBleClient } from './ble.js';
import { DATA_PAYLOAD_LEN, formatNodeId, TEXT_MESSAGE_APP, utf8ByteLength } from './proto.js';

const STORAGE_KEY = 'mesh_sender_state_v1';
const ROLE_LABELS = { 0: 'Disabled', 1: 'Primary', 2: 'Secondary' };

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
  el.sendBtn.textContent = state.sending
    ? 'Sending...'
    : `Send to Channel ${state.channelIndex}${chName}`;

  const emptyCustom = !isSensor && state.customMsg.trim().length === 0;
  const emptyVar = isSensor && state.variable === '__custom__' && state.customVar.trim().length === 0;
  const overLimit = byteLen > DATA_PAYLOAD_LEN;
  el.sendBtn.disabled = !state.connected || state.sending || emptyCustom || emptyVar || overLimit;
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
      render();
    }

    if (msg.configCompleteId) {
      const activeCount = [...state.channels.values()].filter((c) => c.role !== 0).length;
      el.channelHint.textContent = `Loaded ${activeCount} active channel(s) from radio.`;
      addLog(`Synced ${state.channels.size} channel slot(s).`);
    }

    if (msg.packet?.decoded?.portnum === TEXT_MESSAGE_APP) {
      const text = new TextDecoder().decode(msg.packet.decoded.payload);
      const from = formatNodeId(msg.packet.from);
      addLog(`RX Ch ${msg.packet.channel} ${from}: ${text}`);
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
  renderChannels();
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
    render();
    try {
      const packetId = await ble.sendText(payload, state.channelIndex);
      setFeedback(`Sent to Ch ${state.channelIndex} (packet #${packetId}).`, 'ok');
      addLog(`TX Ch ${state.channelIndex} (#${packetId}): ${payload}`);
    } catch (err) {
      setFeedback(err.message || 'Send failed.', 'err');
      addLog(`Send failed: ${err.message}`);
    } finally {
      state.sending = false;
      render();
    }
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
