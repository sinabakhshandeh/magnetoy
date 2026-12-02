# tle493d-web

A lightweight, open-source live viewer for the **Infineon TLE493D-A2B6 3D magnetic sensor** on the
**Magnetic Sensor 2GO kit** (XMC1100). You plug in the kit and open a web page. The page shows the field as live charts, angles and a 3D vector.

- **No backend.** The browser reads the kit's USB serial port directly through the [Web Serial API](https://developer.mozilla.org/docs/Web/API/Web_Serial_API).
- **Small.** About 28 KB gzipped. The only runtime dependency is [uPlot](https://github.com/leeoniya/uPlot).
- **Static.** The web app is plain files, so you can host it on GitHub Pages or open it from disk.

```
TLE493D ─I²C─▶ XMC1100 firmware ─USB serial (text lines)─▶ browser: parse → process → charts / 3D / CSV
```

## Features
- Live Bx, By, Bz and |B| in mT, with crosshair hover values
- Azimuth and elevation of the field vector
- 3D vector view (drag to rotate) with a motion trail
- **Zero** button, which removes the earth's field and stray magnets
- Smoothing (EMA filter), adjustable time window, pause
- Record and export to CSV
- Sample rate and sensor range set from the UI
- **Demo mode** with a simulated kit, so you can try everything without hardware

## Quick start

### 1. Flash the firmware (Arduino IDE)
1. In **File → Preferences → Additional Boards Manager URLs**, add
   `https://github.com/Infineon/XMC-for-Arduino/releases/latest/download/package_xmc_index.json`
2. In **Boards Manager**, install **"Infineon's XMC Microcontroller"**.
3. In **Library Manager**, install **"XENSIV 3D Magnetic Sensor TLx493D"**.
4. Install the [SEGGER J-Link software](https://www.segger.com/downloads/jlink/). The kit's on-board debugger needs it for flashing and for the COM port.
5. Open `firmware/tle493d_stream/tle493d_stream.ino`, select the board **KIT_XMC_2GO_XMC1100_V1** (called "XMC1100 XMC2Go" in older core versions), pick the port, and click Upload.
6. Optional: open the Serial Monitor at 115200. You should see lines like `12345,1.23,-0.45,3.21,25.1`.

Uploading uses Infineon's `xmc-flasher`, which needs **Python 3 with pyserial** (`pip install pyserial`).
After installing J-Link, re-plug the kit. The COM port should then show as **"JLink CDC UART Port"**. If it still shows as
"USB Serial Device", run `USBDriver\InstDrivers.exe` from the J-Link install folder as administrator.

Or use the command line with [arduino-cli](https://arduino.github.io/arduino-cli/):
```bash
arduino-cli config add board_manager.additional_urls https://github.com/Infineon/XMC-for-Arduino/releases/latest/download/package_xmc_index.json
arduino-cli core update-index && arduino-cli core install Infineon:xmc
arduino-cli lib install "XENSIV 3D Magnetic Sensor TLx493D"
arduino-cli compile --upload -p COM6 --fqbn infineon:xmc:kit_xmc_2go_xmc1100_v1 firmware/tle493d_stream
```

### 2. Run the web app
```bash
cd web
npm install
npm run dev        # then open the printed URL in Chrome or Edge
```
Click **Connect USB** and choose the kit's COM port. Or click **Demo**, or open `/?demo`.

Build the static files with `npm run build`. The output goes to `web/dist/`.

> Web Serial needs a Chromium browser (Chrome, Edge or Opera) on desktop, served from `localhost` or `https`.

## Repository layout
```
firmware/tle493d_stream/   Arduino sketch: read sensor → stream text lines, accept commands
web/                       Vite + TypeScript app (no framework)
  src/transport/           Source interface; SerialSource (Web Serial), SimSource (demo)
  src/proc/                parse lines, process (zero, filter, |B|, angles), ring buffer
  src/ui/                  uPlot charts, canvas 3D vector, theme colours
docs/protocol.md           wire format: the contract between firmware and web
```

## Understanding the numbers
- **Bx, By, Bz** are the field components along the sensor's axes, in millitesla. A small magnet a few mm away produces tens of mT. The earth's field is only about 0.05 mT.
- **|B|** is the field strength. It changes mainly with **distance** to the magnet.
- **Azimuth** is `atan2(By, Bx)`, the direction of the field in the chip's plane. It changes as a magnet **rotates** above the sensor, which is the classic rotary-knob use.
- **Elevation** is the angle of the field above the chip's plane. Together with azimuth, it gives a joystick-style position.
- **Zero** subtracts the current field, so you only see the change caused by your magnet.

## Roadmap ideas
- Binary protocol v2 for kHz rates
- Optional serial → WebSocket bridge (one small binary) for Firefox/Safari and remote viewing
- Calibration helpers: hard-iron offset fit, angle linearisation
- Application views: rotary knob, joystick, position tracking

## License
MIT. See [LICENSE](LICENSE).
