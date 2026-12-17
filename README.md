# GPU Dog

A GNOME Shell panel dog (or cat) that runs faster the busier your GPU is.
Fork of [GNOME RunCat](https://github.com/win0err/gnome-runcat) by Sergei Kolesnikov (GPL-3.0); the CPU data source is replaced with a GPU one.

## How usage is measured

| GPU | Source | Root needed |
|---|---|---|
| Intel (i915) | `gt/gt0/rc6_residency_ms` (busy = 1 - idle residency / time) | no |
| Intel (xe) | `device/tile0/gt0/gtidle/idle_residency_ms` | no |
| AMD (amdgpu) | `device/gpu_busy_percent` | no |
| NVIDIA (proprietary) | `nvidia-smi --query-gpu=utilization.gpu,temperature.gpu` | no |

The dog follows the busiest GPU and, unless a fixed color is set, takes that GPU's
brand color (NVIDIA green, AMD red, Intel blue), so on hybrid laptops you can see
which GPU it is showing. On a tie the integrated GPU wins. A GPU whose
`power/runtime_status` is not `active` is skipped and counted as idle, so polling
never wakes a sleeping discrete GPU. `nvidia-smi` runs at most every 2.5 s, and a run
that hangs for 5 s is killed.

The character always moves: it sleeps (slow idle frames) below the idle threshold and
runs above it, also at 0 % and in Power Bank mode.

## Install from source

```sh
cd gpu-dog@lell0.github.io
gnome-extensions pack --force -o .. --extra-source=dataProviders --extra-source=resources --extra-source=LICENSE --extra-source=README.md --extra-source=constants.js --extra-source=indicator.js --extra-source=math.js --extra-source=utils.js .
gnome-extensions install --force ../gpu-dog@lell0.github.io.shell-extension.zip
```

Log out and back in (Wayland), then enable "GPU Dog".

## Tests

- `tests/run-provider-tests.sh`: the GPU data provider, the animation math and the colors under
  gjs, against a fake `/sys/class/drm` (Intel i915, NVIDIA, AMD) and a fake `nvidia-smi` that can
  hang: sleeping GPUs never polled, `nvidia-smi` rate limit and 5 s kill, busiest-GPU choice.
- `tests/run-extension-tests.sh`: the extension in a headless GNOME Shell (about 2 min) with a
  fake AMD card whose load the probe sets: the character keeps moving at 0 % and with Power Bank
  mode on, runs faster under load, settings (display, invert, threshold, color, character), menu,
  a screen-lock cycle and enable/disable cycles, and nothing touches a destroyed indicator. The
  test shell gets its own `XDG_*` dirs (runtime dir included) and no logind session, so the real
  desktop and its settings are never touched.

## License

GPL-3.0-or-later. Sprites and original code © Sergei Kolesnikov and contributors.
