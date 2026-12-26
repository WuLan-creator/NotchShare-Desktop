# SSH host-key discovery

The desktop main process uses this portable client only when the system key scanner reports an incompatible handshake. It obtains a public host key and rejects the handshake before authentication. Pinned authentication and system sampling continue to use OpenSSH.

The locked build input is in `tools/candidate/ssh-probe-build`. With the root esbuild dependency installed, run these commands from the repository root to regenerate the bundle and notices.

```sh
npm ci --prefix tools/candidate/ssh-probe-build --omit=optional --ignore-scripts
node tools/candidate/ssh-probe-build/build.mjs
```

The inventory records the bundle digest and the versions included. Component licenses are in the adjacent licenses directory. No native addon is installed or loaded.
