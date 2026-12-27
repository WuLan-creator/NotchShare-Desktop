# NotchShare Desktop

**Move between computers, share a clipboard and respond to your own website from a small desktop island.**

[简体中文](README.md) · [Latest release](https://github.com/WuLan-creator/NotchShare-OSS/releases/latest) · [Connect devices](docs/connections.md) · [Website integration](docs/website.md) · [Build from source](docs/build.md)

![Light and dark variants of the NotchShare desktop island](docs/images/islands.png)

## Get the app

| Platform | Download | Install |
| --- | --- | --- |
| Windows x64 | [Setup EXE](https://github.com/WuLan-creator/NotchShare-OSS/releases/latest/download/NotchShare-Windows-x64-Setup.exe) | Install for the current user. |
| macOS Intel | [App ZIP](https://github.com/WuLan-creator/NotchShare-OSS/releases/latest/download/NotchShare-macOS-Intel.zip) | Unzip and drag the app to Applications. Allow only the OS permissions you need. |
| UOS / Debian amd64 | [DEB](https://github.com/WuLan-creator/NotchShare-OSS/releases/latest/download/notchshare-uos-amd64.deb) | Open in your package manager or use `sudo apt install ./notchshare-uos-amd64.deb`. Use an X11 session for desktop control. |

[Checksums](https://github.com/WuLan-creator/NotchShare-OSS/releases/latest/download/SHA256SUMS) · [Security](SECURITY.md) · [Release history](CHANGELOG.md)

The Windows installer has no Authenticode signature. The macOS app is ad hoc signed and has not been notarized. Check the release and its detached signature before installing. The public distribution has a separate profile and signed GitHub release channel.

### First launch and upgrades

Open the desktop client from the island or the system tray. Use the page list in **Settings** to show and reorder optional pages such as to-dos and website monitoring. Try the [local website example](docs/website.md) to simulate alerts, recovery and approvals.

**Already on public v108?** Keep automatic updates enabled or check for updates in Settings. Version 109 keeps the signing key and the local profile, including existing pairings. Future updates come from this repository. If the download fails, install the matching package above over the existing installation.

## Pair two computers

Open **My Devices** on both computers. Choose a pairing code, select a nearby machine on your LAN or enable Tailscale. LAN and code pairing use mutual confirmation.

The optional Tailscale flow detects the system client and offers an official download when needed. Windows has MSI, full installer and WinGet paths. Mac uses the standalone package with an App Store alternative. UOS uses a Debian package with an official Linux installation guide. OS approval and interactive sign-in may be required. Enable this mode on both computers and sign in with the same personal account. Eligible nodes verify ownership and exchange a pairing invitation automatically. Shared, tagged and expired nodes are excluded. Review remote access separately.

Tailscale can use direct or relayed connections. Performance depends on the path and available bandwidth. [Connection types](https://tailscale.com/docs/reference/connection-types)

## What you can do

- **Desktop island** moves, tucks into the top edge and opens on hover. Use light, dark or system appearance. Follow the lynx's gaze or hover between its eyes for a second.
- **Files** supports file and folder transfers, incoming requests, progress and recent activity.
- **Clipboard** shares text and images between authorized machines. Review up to three days of bounded local history, click to copy again and double-click a thumbnail to enlarge.
- **Keyboard and mouse** follows a draggable layout of nearby computers. Enable sharing on trusted devices.
- **Remote control** supports console sessions and Windows RDP. RDP can lock the local console and requires an eligible Windows host, separate credentials and host configuration. On UOS, console hosting uses system x11vnc and RDP uses the user-installed FreeRDP Flatpak.
- **Tasks and reminders** share the same local list in the desktop app and the island. Set a deadline, priority and effort, then review upcoming work on the calendar.
- **Website monitoring** checks public URLs or connects to an authenticated business endpoint for incident details, approvals, short answers and manually entered image challenges. Acknowledge, snooze for one hour or revisit tomorrow morning. Persistent problems move to details instead of occupying the island indefinitely.
- **SSH, chat and tools** include managed host connections, configurable AI providers, calculator, clocks, bookmarks, wallpapers, notes and a timer. External services can require their own accounts or incur charges.
- **Preferences** include startup, appearance, notifications, security and updates. Interface languages include Simplified Chinese, Traditional Chinese, English and Japanese.

## Connect a website you maintain

Use your existing public HTTPS server on TCP 443. Serve `POST enroll`, `GET snapshot` and `POST action` under `/notchshare/v2/`. NotchShare initiates all requests. No public inbound listener is required on the user's computer. The Python example binds to loopback port 8765 behind your HTTPS reverse proxy.

Issue a ten-minute, single-use `.notchshare` file from your authenticated admin page. Open or import it in the desktop app, verify the domain, select the required permissions and save after preview. Read-only is the default. Task handlers must check user permissions at submission time.

[Python connector](examples/website/notchshare.py) · [Local interactive example](examples/site-connector-python/README.md) · [Nginx and button examples](docs/website.md)

## Source and acknowledgements

See [CONTRIBUTING](CONTRIBUTING.md) and [third-party notices](THIRD_PARTY_NOTICES.md). The combined desktop distribution is available under the [GPL v3 or later with the included attribution terms](ui/eisland/LICENSE). Original NotchShare code retains its [MIT license](LICENSE). NotchShare Desktop is an independent project.

Copyright (C) 2026-present JNTMTMTM<br>
Copyright (C) 2026-present pyisland.com<br>
Original author: JNTMTMTM[](https://github.com/JNTMTMTM)

[Upstream eIsland](https://github.com/JNTMTMTM/eIsland)
