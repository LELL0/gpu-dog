#!/bin/bash
# Headless GNOME Shell test of GPU Dog: gnome-shell --headless with a copy of the extension whose
# /sys/class/drm points at a fake AMD card (the probe sets its load through gpu_busy_percent),
# driven by tests/extension/gpudog-probe@local. Nothing reads or wakes a real GPU.
#
# XDG_* (XDG_RUNTIME_DIR included) are exported before dbus-run-session: the private
# dconf-service writes the extension list and settings into the temp dir, never into
# ~/.config/dconf/user, and gnome-shell's crash guard file (gnome-shell-disable-extensions) lands
# in the temp dir, not in /run/user/<uid>, where a crash of the real shell would then switch every
# extension off. XDG_SESSION_ID names no logind session, so the test shell does not follow the
# real session's Lock/Unlock signals or set its LockedHint; it never idles into a lock either.
# Usage: tests/run-extension-tests.sh [path/to/gpu-dog@lell0.github.io]
HERE=$(cd "$(dirname "$0")" && pwd)
SRC=$(cd "${1:-$HERE/..}" && pwd)
UUID=gpu-dog@lell0.github.io
command -v gnome-shell >/dev/null || { echo "gnome-shell not found"; exit 2; }

T=$(mktemp -d)
trap 'rm -rf "$T"' EXIT
F=$T/fake
R=$T/run
mkdir -p "$F"/drm/card1 "$F"/devices/0000:03:00.0/power "$F"/drivers/amdgpu "$R"/{data,config,cache,state,runtime}
chmod 700 "$R/runtime"
echo 0x1002 > "$F/devices/0000:03:00.0/vendor"
echo active > "$F/devices/0000:03:00.0/power/runtime_status"
echo 0 > "$F/devices/0000:03:00.0/gpu_busy_percent"
ln -s ../../drivers/amdgpu "$F/devices/0000:03:00.0/driver"
ln -s ../../devices/0000:03:00.0 "$F/drm/card1/device"

FAILED=0
# The character must keep moving in Power Bank mode too (no power-saving freeze, 2026-12-16).
if grep -rniE "powerbank|power.?bank" "$SRC"/*.js "$SRC"/dataProviders/*.js >/dev/null; then
    echo "FAIL the extension reads Power Bank mode (the dog must keep moving there)"; FAILED=1
else
    echo "ok   no Power Bank freeze in the code"
fi

E=$R/data/gnome-shell/extensions
mkdir -p "$E/$UUID"
# What `gnome-extensions pack` ships (README.md): no tests, tools or git data.
cp -r "$SRC"/{extension.js,metadata.json,prefs.js,stylesheet.css,constants.js,indicator.js,math.js,utils.js,dataProviders,resources,schemas,LICENSE} "$E/$UUID/"
glib-compile-schemas "$E/$UUID/schemas"
sed -i -e "s#/sys/class/drm#$F/drm#g" "$E/$UUID/dataProviders/gpuUsage.js" "$E/$UUID/utils.js"
if grep -rq "/sys/class/drm" "$E/$UUID"/*.js "$E/$UUID"/dataProviders/*.js; then
    echo "FAIL could not point every path of the extension copy at the fake (paths changed?)"; exit 1
fi
cp -r "$HERE/extension/gpudog-probe@local" "$E/"
sed -i "s#@FAKE@#$F#" "$E/gpudog-probe@local/extension.js"

env -u XDG_CONFIG_HOME dconf dump /org/gnome/shell/ > "$T/dconf-before" 2>/dev/null
(
    export XDG_DATA_HOME=$R/data XDG_CONFIG_HOME=$R/config XDG_CACHE_HOME=$R/cache XDG_STATE_HOME=$R/state
    export XDG_RUNTIME_DIR=$R/runtime XDG_SESSION_ID=headless-test-none
    dbus-run-session -- bash -c '
        [ "$XDG_CONFIG_HOME" = "$1/config" ] || exit 1
        [ "$XDG_RUNTIME_DIR" = "$1/runtime" ] || exit 1
        dconf write /org/gnome/desktop/screensaver/lock-enabled false
        dconf write /org/gnome/desktop/session/idle-delay "uint32 0"
        dconf write /org/gnome/shell/enabled-extensions "['"'"'gpu-dog@lell0.github.io'"'"', '"'"'gpudog-probe@local'"'"']"
        dconf write /org/gnome/shell/disable-user-extensions false
        dconf write /org/gnome/shell/welcome-dialog-last-shown-version "'"'"'999'"'"'"
        timeout 300 gnome-shell --headless --wayland --virtual-monitor 1707x1067 \
            --wayland-display=wayland-dogtest-$$ > "$1/shell.log" 2>&1 &
        pid=$!
        for _ in $(seq 1 290); do
            sleep 1
            grep -q "PROBE DONE" "$1/shell.log" && break
            kill -0 $pid 2>/dev/null || break
        done
        kill $pid 2>/dev/null
        wait $pid 2>/dev/null' _ "$R" > "$R/session.log" 2>&1
)
env -u XDG_CONFIG_HOME dconf dump /org/gnome/shell/ > "$T/dconf-after" 2>/dev/null

grep -oE "PROBE (ok|FAIL|  ).*|JS (ERROR|WARNING).*" "$R/shell.log" | sed 's/^PROBE //'
grep -q "PROBE DONE failures=0" "$R/shell.log" || FAILED=1
if grep -qE "JS ERROR.*(gpu-dog|gpudog|GpuDog)" "$R/shell.log" || grep -qiE "error.*GpuDogExtension" "$R/shell.log"; then
    grep -E "JS ERROR|GpuDogExtension" "$R/shell.log" | sort | uniq -c | head -5
    FAILED=1
fi
# Only GPU Dog and the probe run in this shell: any use of a disposed object is theirs.
if grep -qE "already disposed|was disposed" "$R/shell.log"; then
    echo "FAIL a disposed object was touched:"
    grep -E "already disposed|was disposed" "$R/shell.log" | sort | uniq -c | head -6
    FAILED=1
fi
# The live session writes there too: only keys this test writes count.
if ! cmp -s "$T/dconf-before" "$T/dconf-after"; then
    if diff "$T/dconf-before" "$T/dconf-after" | grep -qE "enabled-extensions|disable-user-extensions|welcome-dialog"; then
        echo "FAIL the real dconf /org/gnome/shell got this test's keys"; FAILED=1
    fi
fi
if [ "$FAILED" != 0 ]; then
    echo "--- shell log tail"; grep -v "PROBE" "$R/shell.log" | tail -15
fi
if [ $FAILED = 0 ]; then echo "all passed"; else echo "FAILED"; fi
exit $FAILED
