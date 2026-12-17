#!/bin/bash
# Offline tests of the GPU data provider, the animation math and the color helpers (gjs, no
# GNOME Shell). A copy of the extension's modules reads a fake /sys/class/drm (an Intel i915, an
# NVIDIA and an AMD card, a connector entry and an unknown vendor) and runs a fake nvidia-smi
# that logs its calls and can hang; no real GPU is read or woken.
# Usage: tests/run-provider-tests.sh [path/to/gpu-dog@lell0.github.io]
HERE=$(cd "$(dirname "$0")" && pwd)
SRC=$(cd "${1:-$HERE/..}" && pwd)
command -v gjs >/dev/null || { echo "gjs not found"; exit 2; }

T=$(mktemp -d)
trap 'rm -rf "$T"' EXIT
F=$T/fake
C=$T/copy
mkdir -p "$F"/drm "$F"/drivers/{i915,nvidia,amdgpu,other} "$C"
cp -r "$SRC"/dataProviders "$SRC"/math.js "$SRC"/utils.js "$SRC"/constants.js "$C"/

card() { # card name, pci address, vendor id, driver
    local d=$F/devices/$2
    mkdir -p "$d/power" "$F/drm/$1"
    echo "$3" > "$d/vendor"
    echo active > "$d/power/runtime_status"
    ln -s "../../drivers/$4" "$d/driver"
    ln -s "../../devices/$2" "$F/drm/$1/device"
}
card card0 0000:00:02.0 0x8086 i915
mkdir -p "$F/drm/card0/gt/gt0" "$F/drm/card0-eDP-1"
echo 1000 > "$F/drm/card0/gt/gt0/rc6_residency_ms"
card card1 0000:01:00.0 0x10de nvidia
card card2 0000:03:00.0 0x1002 amdgpu
echo 10 > "$F/devices/0000:03:00.0/gpu_busy_percent"
card card3 0000:04:00.0 0x1234 other

cat > "$F/nvidia-smi" <<SH
#!/bin/sh
# Fake nvidia-smi: logs the call, answers from $F/smi-out, hangs while $F/smi-sleep exists.
echo "\$*" >> $F/smi.log
echo \$\$ > $F/smi-pid
[ -f $F/smi-sleep ] && exec sleep "\$(cat $F/smi-sleep)"
cat $F/smi-out
SH
chmod +x "$F/nvidia-smi"

sed -i -e "s#/sys/class/drm#$F/drm#g" -e "s#'nvidia-smi'#'$F/nvidia-smi'#g" \
    "$C"/dataProviders/gpuUsage.js "$C"/utils.js
if grep -q "/sys/class/drm\|'nvidia-smi'" "$C"/dataProviders/gpuUsage.js "$C"/utils.js; then
    echo "FAIL could not point every path of the copy at the fake (paths changed?)"
    exit 1
fi

gjs -m "$HERE/provider-test.js" "$C" "$F"
