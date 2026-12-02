# Mesh Sender

Minimal static HTML/CSS/JS Web Bluetooth app for connecting to a Meshtastic radio (such as the Wio Tracker L1 Pro), selecting a channel (`0–7`), and sending a formatted sensor JSON payload or custom text message.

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
