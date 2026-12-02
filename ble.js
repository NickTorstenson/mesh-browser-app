import {
  decodeFromRadio,
  encodeDisconnect,
  encodeTextMessage,
  encodeWantConfig,
  generatePacketId,
} from './proto.js';

export const MESHTASTIC_SERVICE_UUID = '6ba1b218-15a8-461f-9fa8-5dcae273eafd';
const TORADIO_UUID = 'f75c76d2-129e-4dad-a1dd-7866124401e7';
const FROMRADIO_UUID = '2c55e69e-4993-11ed-b878-0242ac120002';
const FROMNUM_UUID = 'ed9da18c-a800-4f66-a670-aa7547e34453';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export class MeshtasticBleClient {
  constructor(handlers = {}) {
    this.handlers = handlers;
    this.device = null;
    this.server = null;
    this.toRadioChar = null;
    this.fromRadioChar = null;
    this.fromNumChar = null;
    this.gattQueue = Promise.resolve();
    this.drainPending = false;
    this.draining = false;
    this.onGattDisconnected = this.handleDisconnect.bind(this);
    this.onFromNumChanged = () => this.scheduleDrain();
  }

  get isConnected() {
    return Boolean(this.device?.gatt?.connected && this.toRadioChar && this.fromRadioChar);
  }

  /** Serialize all BLE GATT reads/writes; iOS Bluefy drops overlapping operations. */
  enqueueGatt(task) {
    const run = this.gattQueue.then(task, task);
    this.gattQueue = run.catch(() => {});
    return run;
  }

  async writeToRadio(bytes) {
    if (!this.toRadioChar) {
      throw new Error('Not connected to radio.');
    }
    return this.enqueueGatt(async () => {
      if (typeof this.toRadioChar.writeValueWithResponse === 'function') {
        try {
          await this.toRadioChar.writeValueWithResponse(bytes);
          return;
        } catch (err) {
          // Older Bluefy builds sometimes only accept deprecated writeValue().
          if (typeof this.toRadioChar.writeValue === 'function') {
            await this.toRadioChar.writeValue(bytes);
            return;
          }
          throw err;
        }
      }
      await this.toRadioChar.writeValue(bytes);
    });
  }

  async readFromRadioOnce() {
    if (!this.fromRadioChar || !this.device?.gatt?.connected) {
      return new Uint8Array(0);
    }
    return this.enqueueGatt(async () => {
      const dataView = await this.fromRadioChar.readValue();
      return new Uint8Array(dataView.buffer, dataView.byteOffset, dataView.byteLength);
    });
  }

  async connect() {
    if (!navigator.bluetooth) {
      throw new Error('Web Bluetooth is not available in this browser. Open this HTTPS page in Bluefy on iPhone or Chrome on desktop/Android.');
    }

    const device = await navigator.bluetooth.requestDevice({
      filters: [{ services: [MESHTASTIC_SERVICE_UUID] }],
    });

    this.cleanupListeners();
    this.device = device;
    this.device.addEventListener('gattserverdisconnected', this.onGattDisconnected);

    this.server = await this.device.gatt.connect();
    // Brief pause helps Bluefy/CoreBluetooth settle before service discovery & CCCD writes.
    await sleep(250);

    const service = await this.server.getPrimaryService(MESHTASTIC_SERVICE_UUID);
    this.toRadioChar = await service.getCharacteristic(TORADIO_UUID);
    this.fromRadioChar = await service.getCharacteristic(FROMRADIO_UUID);
    this.fromNumChar = await service.getCharacteristic(FROMNUM_UUID);

    this.fromNumChar.addEventListener('characteristicvaluechanged', this.onFromNumChanged);
    await this.fromNumChar.startNotifications();

    // Non-69420 configId requests my_info + configured channels + config_complete_id.
    const configId = (Math.floor(Math.random() * 0x7ffe0000) + 100000) >>> 0;
    await this.writeToRadio(encodeWantConfig(configId));

    await this.drainFromRadio();
    return {
      name: this.device.name || 'Meshtastic Node',
      configId,
    };
  }

  scheduleDrain() {
    this.drainPending = true;
    if (!this.draining) {
      void this.drainFromRadio();
    }
  }

  async drainFromRadio() {
    if (this.draining) {
      this.drainPending = true;
      return;
    }
    this.draining = true;
    try {
      do {
        this.drainPending = false;
        let emptyReads = 0;
        while (this.isConnected) {
          const bytes = await this.readFromRadioOnce();
          if (bytes.length === 0) {
            emptyReads += 1;
            if (emptyReads >= 2) {
              break;
            }
            await sleep(40);
            continue;
          }
          emptyReads = 0;
          const decoded = decodeFromRadio(bytes);
          this.handlers.onFromRadio?.(decoded);
        }
      } while (this.drainPending && this.isConnected);
    } catch (err) {
      if (this.device?.gatt?.connected) {
        this.handlers.onError?.(err);
      }
    } finally {
      this.draining = false;
    }
  }

  async sendText(text, channelIndex) {
    if (!this.isConnected) {
      throw new Error('Radio is not connected.');
    }
    const packetId = generatePacketId();
    const frame = encodeTextMessage({
      text,
      channelIndex,
      packetId,
      hopLimit: 3,
      wantAck: false,
    });
    await this.writeToRadio(frame);
    this.scheduleDrain();
    return packetId;
  }

  async disconnect() {
    const dev = this.device;
    if (dev?.gatt?.connected && this.toRadioChar) {
      try {
        await this.writeToRadio(encodeDisconnect());
      } catch {
        // Ignore disconnect packet failure when tearing down.
      }
    }
    this.cleanupListeners();
    if (dev?.gatt?.connected) {
      dev.gatt.disconnect();
    }
    this.resetRefs();
  }

  handleDisconnect() {
    this.cleanupListeners();
    this.resetRefs();
    this.handlers.onDisconnect?.();
  }

  cleanupListeners() {
    if (this.device) {
      this.device.removeEventListener('gattserverdisconnected', this.onGattDisconnected);
    }
    if (this.fromNumChar) {
      this.fromNumChar.removeEventListener('characteristicvaluechanged', this.onFromNumChanged);
    }
  }

  resetRefs() {
    this.server = null;
    this.toRadioChar = null;
    this.fromRadioChar = null;
    this.fromNumChar = null;
  }
}
