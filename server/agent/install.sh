#!/bin/sh
# Explicit non-root user installation. No firewall or website changes.
set -eu
if [ "$(id -u)" = 0 ]; then
    echo 'Run as the chosen non-root agent user.' >&2
    exit 1
fi
if [ "$#" -ne 2 ]; then
    echo 'Usage: install.sh /absolute/path/notch-server-agent EXPECTED_SHA256' >&2
    exit 1
fi
binary=$1
expected=$2
case "$binary" in /*) ;; *) echo 'Absolute binary path required' >&2; exit 1;; esac
case "$expected" in *[!a-f0-9]*|'') echo 'Invalid SHA256' >&2; exit 1;; esac
[ "${#expected}" = 64 ] || exit 1
[ -f "$binary" ] && [ ! -L "$binary" ] || exit 1
actual=$(sha256sum -- "$binary")
[ "${actual%% *}" = "$expected" ] || { echo 'Agent hash mismatch' >&2; exit 1; }
here=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
code="$HOME/.local/lib/notchshare-server-agent"
state="$HOME/.local/state/notchshare-server-agent"
units="$HOME/.config/systemd/user"
for path in "$HOME/.local" "$HOME/.local/lib" "$code" "$HOME/.local/state" "$state" "$HOME/.config" "$HOME/.config/systemd" "$units"; do
    [ ! -L "$path" ] || { echo 'Linked installation directory refused' >&2; exit 1; }
done
mkdir -p -- "$code" "$state" "$units"
chmod 700 -- "$code" "$state"
install -m 755 -- "$binary" "$code/notch-server-agent"
install -m 600 -- "$here/notch-server-agent.service.in" "$units/notch-server-agent.service"
systemctl --user daemon-reload
systemctl --user enable --now notch-server-agent.service
systemctl --user is-active --quiet notch-server-agent.service
echo 'Agent user service started; website integration remains separate.'
linger=$(loginctl show-user "$(id -u)" -p Linger --value 2>/dev/null || true)
if [ "$linger" != yes ]; then
    echo 'User lingering is not enabled: survival after logout/reboot is NOT accepted; request administrator setup before unattended deployment.'
fi
