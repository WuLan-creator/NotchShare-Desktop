# Licensing and acknowledgements

NotchShare Desktop combines the original NotchShare implementation with the eIsland desktop interface. The combined desktop distribution is offered under the [GNU GPL version 3 or later, including the attribution terms](ui/eisland/LICENSE). The [MIT notice](LICENSE) continues to cover the original NotchShare code separately. Neither notice replaces third-party licenses.

## eIsland

Copyright (C) 2026-present JNTMTMTM<br>
Copyright (C) 2026-present pyisland.com<br>
Original author: JNTMTMTM[](https://github.com/JNTMTMTM)

[Upstream](https://github.com/JNTMTMTM/eIsland/tree/2c19990e7f902546549b29a4fb8071fc28982b58) · [source identification](ui/eisland/NOTCHSHARE-UPSTREAM.json) · [license and GPL §7(b) notices](ui/eisland/LICENSE)

The 2026-12-27 NotchShare Desktop distribution modifies the shell, preferences, renderer, input handling, localization, collaboration, web status, reminders and update behavior. It includes a new interactive island. Public builds use original generated sound effects and omit bundled provider access tokens. This project is independent of the upstream authors. Preserve the attribution in source, README and user-visible legal notices when redistributing a modified build.

Corresponding source and build instructions for each release are provided alongside the binaries at the [release tag](https://github.com/WuLan-creator/NotchShare-Desktop/releases), including the interface, native helpers and build scripts. Use [your own release key](docs/build.md) when distributing your builds. The keys for official builds are not required to build or run a modification.

## Components

| Component | Source and terms |
| --- | --- |
| Electron 45.2.1, Chromium and Node.js | [Official Electron builds](https://github.com/electron/electron/releases/tag/v45.2.1). MIT and the included dependency notices in `LICENSE` and `LICENSES.chromium.html` in the runtime. |
| Quick Pill UI portions | [Quick Pill](https://github.com/nabil24024004/Quick-Pill-Dynamic-Island-for-Windows), [MIT notice](ui/vendor/quick-pill/LICENSE). |
| WIsland UI portions | [wisland](https://github.com/AsamiAkito/wisland/tree/6bfe841b9d72594029d1977a831cb2f48d4f9d84), [MIT notice](ui/wisland/LICENSE). |
| CC Switch provider presets | [CC Switch](https://github.com/farion1231/cc-switch/tree/fa00460c4623f4aec08568c9fb4d0852e080eb52), Copyright (c) 2025 Jason Young, [MIT notice](ui/eisland/resources/cc-switch-presets-LICENSE.txt). Provider names and endpoints only. |
| React, Motion, ws and JS dependencies | See [root lockfile](pnpm-lock.yaml), [interface lockfile](ui/eisland/package-lock.json) and shipped package licenses. The additional runtime dependency index is in `ui/eisland/runtime-dependencies.json` inside the application bundle. |
| Rust, iroh, protocol and platform dependencies | Versions in [Cargo.lock](Cargo.lock). The application archive contains `licenses/components.json` and deduplicated license texts in `licenses/rust`. [Root certificate notices](third_party/webpki-roots/LICENSE). |
| noVNC 1.7.0 and pako | [Viewer source, unmodified upstream source archive, build steps and licenses](ui/app/desktop-viewer/), including MPL 2.0, applicable BSD and OFL notices. |
| SSH host key probe | [Source and dependency lock](tools/candidate/ssh-probe-build/), [inventory and license texts](ui/vendor/ssh-hostkey/). Contains ssh2 library self-tests and key-format parsers. No user key is bundled. |
| Intel macOS remote desktop client | [Pinned source and build steps](tools/candidate/build-mac-rdp.py). FreeRDP 3.34.2, OpenSSL 3.5.10, SDL3 3.4.22, SDL3_ttf 3.2.2, FreeType 2.15.0 and Open Sans. Applicable Apache, zlib, FreeType and font notices ship in `ui/trial-rdp` on macOS. |

The Windows RDP client, UOS system x11vnc and user-installed FreeRDP Flatpak are invoked separately. Tailscale is optional and installed from its publisher after permission. No Tailscale installer, account or access key is included. Third-party brands identify compatible software and do not imply sponsorship.

The software is provided without warranty to the extent permitted by the applicable licenses.
