# Wire protocol (v1)

Text over USB serial, **115200 baud, 8N1**. One message per line, terminated by `\n` (a preceding `\r` is ignored).
This file is the contract between `firmware/` and `web/`: change both together.

## Device → host

| Line starts with | Meaning | Example |
|---|---|---|
| a digit | data sample | `123456,12.34,-3.50,0.88,24.6` |
| `#` | info / acknowledgement | `# rate=100` |
| `!` | error | `! RATE must be 1..500` |

**Data sample:** `t_ms,bx,by,bz,temp`

| Field | Unit | Notes |
|---|---|---|
| `t_ms` | ms | device `millis()` since boot. The host handles a reset (time going backwards). |
| `bx`, `by`, `bz` | mT | already converted by the Infineon library, 2 decimals |
| `temp` | °C | sensor die temperature, 1 decimal |

Extra trailing fields are allowed and ignored by v1 hosts. Use them for future additions.

On boot and on `INFO`, the device sends:
```
# TLE493D-A2B6 stream fw=<version> proto=1 fields=t_ms,bx,by,bz,temp units=ms,mT,mT,mT,C rate=<hz> range=<FULL|SHORT>
```

## Host → device commands

Commands are case-insensitive and newline-terminated.

| Command | Effect | Reply |
|---|---|---|
| `RATE <hz>` | sample rate, 1..500 Hz | `# rate=<hz>` |
| `RANGE FULL` / `RANGE SHORT` | sensor sensitivity. SHORT has finer resolution and a smaller range. | `# range=…` |
| `STOP` / `START` | pause / resume streaming | `# stopped` / `# started` |
| `INFO` | print the info line | `# TLE493D-A2B6 …` |

## Throughput

One sample line is about 30 bytes. 115200 baud carries about 11.5 kB/s, which gives a link ceiling of roughly 380 samples/s.

**Measured on real hardware (XMC1100 2GO, fw 0.1.0): about 100 samples/s maximum.** The limit is the sensor read
(`getMagneticFieldAndTemperature`, about 10 ms), not the serial link. Requesting a higher `RATE` is accepted, but the firmware
resyncs rather than queueing, so the output stays near 100 Hz. The web UI shows the measured rate.
To go faster: faster I²C, raw reads (`getRawMagneticField`), or a sensor power mode with a higher update rate. Past ~380 Hz,
a future `proto=2` with binary frames (COBS + CRC) and a higher baud rate would also be needed.

**Opening the port:** the kit's J-Link CDC bridge drops bytes written within about 300 ms of opening the port. Hosts should wait
briefly before sending the first command.
