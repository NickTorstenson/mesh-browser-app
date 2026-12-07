# Mesh Sender

Minimal static HTML/CSS/JS Web Bluetooth app for connecting to a Meshtastic radio (such as the Wio Tracker L1 Pro), selecting a channel (`0–7`), and sending a formatted sensor JSON payload or custom text message, with optional MQTT-over-WebSocket (`wss://`) RX/TX support.

## Running & Hosting

Web Bluetooth (`navigator.bluetooth`) requires a secure origin (`https://` or `http://localhost`).

- **Static hosting (recommended for iPhone/Bluefy):** Deploy this folder to GitHub Pages, Netlify, Cloudflare Pages, or any HTTPS static host.
- **Local testing on desktop:**
  ```sh
  python3 -m http.server 8080
  ```
  Then open `http://localhost:8080` in Chrome or Edge.

## iPhone + Bluefy + Home Screen Notes

- **Use Bluefy, not Safari:** iOS Safari (and Safari "Add to Home Screen" web clips) does not support Web Bluetooth. Open the hosted HTTPS URL inside the **Bluefy** iOS app.
- **Add to Home Screen:**
  - Inside **Bluefy**, use Bluefy's **Add to Home Screen** / bookmark option so the shortcut launches inside Bluefy with Bluetooth enabled.
  - Standard PWA metadata (`manifest.webmanifest`, `sw.js`, and Apple touch meta tags) is also included for Android/Desktop Chrome installability.
- **Keep Bluefy in the foreground:** iOS suspends backgrounded browsers and drops BLE GATT connections; tap **Connect Bluetooth** to reconnect if the screen locks or you switch apps.

## TX Debug Panel

After sending a message, the **TX Debug** box tracks:
1. **BLE -> Radio:** Confirms the `ToRadio` packet was written to your radio.
2. **Radio TX Queue:** Shows `QueueStatus` from the radio (`Queued (free/maxlen)` or a queue error).
3. **Mesh ACK / Relay:** Messages are sent with `want_ack = true`, so your radio reports **Implicit ACK** when a nearby mesh node hears and rebroadcasts the packet (plus hop/SNR/RSSI metadata if present), or reports the failure reason (such as `MAX_RETRANSMIT` if no neighbor rebroadcasted it).
4. **MQTT Publish (when MQTT TX is enabled):** Confirms the encrypted `ServiceEnvelope` was published using the same `packet_id` for deduplication.

## Optional MQTT (Enable / Disable & Bridge Setup)

Because browsers cannot open raw TCP sockets and `mqtt.meshtastic.org:1883` does not expose WebSockets, optional MQTT RX/TX in the browser connects over a WebSocket (`wss://` on HTTPS pages, or `ws://localhost` locally).

### How to Enable MQTT
1. Start the included zero-dependency bridge on a machine with internet access:
   ```sh
   node bridge/mqtt-ws-bridge.mjs
   ```
   - For **desktop local testing** (`http://localhost:8080`), use URL `ws://localhost:8084`.
   - For **iPhone / Bluefy** (hosted over HTTPS), expose port `8084` over TLS (`wss://`), for example with Cloudflare Tunnel (`cloudflared tunnel --url http://localhost:8084` -> use `wss://<tunnel-hostname>`), Tailscale Funnel, or ngrok.
2. In the app's **MQTT (Optional)** card, turn on **Enable**.
3. Enter your **WebSocket Bridge URL** (`wss://...`) and verify the channel defaults (`msh/US`, `SENG3240`, PSK, `meshdev` / `large4cats`).
4. Check **RX (Subscribe)** to receive decrypted messages from `<root>/2/e/<channel>/#` and/or **TX (Publish)** to publish encrypted `ServiceEnvelope` packets to `<root>/2/e/<channel>/!<node_id>`.
5. Tap **Connect MQTT**. You can also send via MQTT without connecting Bluetooth as long as **Node ID** (`!xxxxxxxx`) is filled in.

### How to Disable MQTT
- Uncheck **Enable** in the **MQTT (Optional)** card (or tap **Disconnect** to close the broker session while keeping your saved settings).
- When **Enable** is off, no MQTT connection is opened, no background traffic runs, and the app operates purely over Bluetooth LoRa.
