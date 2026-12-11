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

The character stands still (one frame, no panel repaints) while the label reads 0 %,
unless the speed is inverted, and while Power Bank mode is on
(`/var/lib/powerbank-mode/active` exists; checked with each 3 s sample).

## Install from source

```sh
cd gpu-dog@lell0.github.io
gnome-extensions pack --force -o .. --extra-source=dataProviders --extra-source=resources --extra-source=LICENSE --extra-source=README.md --extra-source=constants.js --extra-source=indicator.js --extra-source=math.js --extra-source=utils.js .
gnome-extensions install --force ../gpu-dog@lell0.github.io.shell-extension.zip
```

Log out and back in (Wayland), then enable "GPU Dog".

## License

GPL-3.0-or-later. Sprites and original code © Sergei Kolesnikov and contributors.
