# Desktop viewer

The existing controller calls `await viewer.start(controller)` after private IPC reports a ready desktop session. Required fields are `engine: "desktop-v1"`, an integer `port` from 1 through 65535, and `local_ticket` containing 64 lowercase hexadecimal characters. Only main receives this object. The polling layer must project public fields explicitly before sending status to a renderer. Never include either capability, a session URL, pixel data, input or credentials in diagnostics.

## Runtime and packaging

- Main imports `ui/app/desktop-viewer.cjs`. It exposes `DesktopViewer({onExit})`, `available()`, asynchronous `start(tunnel)` and `stop()`. `child` is the current BrowserWindow, or null. A normal close supplies an empty string to `onExit`. A transport or renderer failure supplies a fixed error code. Closing a session repeatedly is safe.
- Ship the complete `ui/app/desktop-viewer/` directory next to that entry. The HTTP server serves exactly `index.html`, `viewer.css` and the generated ES module `viewer.js`. It resolves these files relative to its own module, independently of the process working directory. `ws` is the existing application dependency. The existing candidate packaging step recursively copies `ui/app` and `node_modules/ws` for Windows and UOS.
- Keep the `vendor/` directory in each distribution. It contains the exact corresponding npm source archive, upstream authors, license inventory, MPL text and third-party license texts. These packaged files are available locally and are not served over the viewing socket.
- With Python 3 and the project's pinned esbuild 0.28.2 installed, run `python ui/app/desktop-viewer/build.py` from the repository root before packaging after a source change. It verifies the vendored SHA-512 and package manifest, builds offline, and updates only `viewer.js`. The release bundle is supplied here, so running the installed viewer needs neither Python nor a build tool.
- Run `node --test tests/desktop-viewer.test.cjs` from the repository root. The Electron fixture uses temporary user data and a synthetic loopback RFB server. Linux needs a graphical session for the window test.

## Source and license

The browser bundle uses the official [noVNC source revision](https://github.com/novnc/noVNC/tree/63107bd06d9e1f6136ff21aeda8cd62cbf0d433e) published as [@novnc/novnc 1.7.0](https://registry.npmjs.org/@novnc%2fnovnc/1.7.0). The package identifies MPL-2.0 as its license. See `vendor/LICENSE.txt` for component-specific licenses and `vendor/AUTHORS` for attribution. Unmodified library sources are inside `vendor/novnc-1.7.0.tgz`. At acquisition, every shipped upstream JavaScript file was compared byte for byte with that commit. The SHA-512 SRI for the [official tarball](https://registry.npmjs.org/@novnc/novnc/-/novnc-1.7.0.tgz) is `sha512-ucEJOx4T2avIRCleodk7YobZj5O2Ga2AeLfQ69A/yjG9HHba2+PDgwSkN3FttrmG+70ZGx21sElNFouK13RzyA==`.

## Session boundaries

1. Main creates an in-memory Electron partition, a sandboxed window with no preload or Node integration, and a temporary HTTP listener bound to IPv4 loopback. Direct connections disable use of a system proxy for this partition.
2. The trusted local page receives a separate, random 256-bit WebSocket capability in its fragment, clears the fragment from history and presents the capability as a WebSocket subprotocol. The server accepts a single connection for the lifetime of that listener and checks the exact loopback Host, Origin, path and capability. It selects the public `binary` subprotocol.
3. Only the authenticated socket triggers an outgoing TCP connection to the fixed address `127.0.0.1` and core-provided port. Main writes the 32 raw ticket bytes first and clears the buffer. Only after that write completes can RFB traffic flow. A consumed local ticket cannot reconnect. Reopening requires fresh core authorization.
4. Rendering and ordinary remote keyboard/pointer input stay inside noVNC. The viewer registers no native keyboard hook or clipboard handler, never asks for VNC credentials and rejects file drops. Browser navigation, popups, downloads, external connections and permission requests are denied. Both transport ends are released when the window, renderer or upstream ends.
