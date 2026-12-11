// SPDX-License-Identifier: GPL-3.0-or-later
// GPU utilization reader shared by GPU Cat and the local Vitals patch.
//
// Supported sources (all unprivileged):
//   Intel i915 : 1 - delta(gt0/rc6_residency_ms) / delta(t)
//   Intel xe   : 1 - delta(tile0/gt0/gtidle/idle_residency_ms) / delta(t)
//   AMD amdgpu : device/gpu_busy_percent
//   NVIDIA     : nvidia-smi --query-gpu=utilization.gpu
//
// A GPU that is runtime-suspended is reported as 'off' and is never
// touched, so polling does not wake a sleeping discrete GPU.
// nvidia-smi runs at most once every NVIDIA_MIN_INTERVAL_MS per GPU (calls in
// between get the last value) and a run that hangs is killed after
// NVIDIA_TIMEOUT_MS, so the reading cannot freeze.
// "Integrated" = the GPU on PCI bus 00; every other GPU counts as discrete.
//
// Every file access is asynchronous (GNOME Shell must not block on IO), so
// GpuUsage is built with `await GpuUsage.create()`.
import Gio from 'gi://Gio'
import GLib from 'gi://GLib'

Gio._promisify(Gio.File.prototype, 'load_contents_async')
Gio._promisify(Gio.File.prototype, 'query_info_async')
Gio._promisify(Gio.File.prototype, 'enumerate_children_async')
Gio._promisify(Gio.FileEnumerator.prototype, 'next_files_async')
Gio._promisify(Gio.FileEnumerator.prototype, 'close_async')
Gio._promisify(Gio.Subprocess.prototype, 'communicate_utf8_async')

const decoder = new TextDecoder('utf-8')
const MIN_SAMPLE_MS = 500
// 2.5 s: GPU Dog's 3 s timer is never throttled; Vitals at a 1 s update-time
// starts nvidia-smi every 3 s instead of every second.
const NVIDIA_MIN_INTERVAL_MS = 2500
const NVIDIA_TIMEOUT_MS = 5000
// After a run had to be killed, wait this long before the next one, so runs
// stuck in a wedged driver do not pile up.
const NVIDIA_RETRY_AFTER_TIMEOUT_MS = 30000

async function readText(path) {
	const [bytes] = await Gio.File.new_for_path(path).load_contents_async(null)
	return decoder.decode(bytes).trim()
}

// Like readText, but null instead of an error.
async function tryReadText(path) {
	try {
		return await readText(path)
	} catch (e) {
		return null
	}
}

async function listDir(path) {
	const names = []
	try {
		const en = await Gio.File.new_for_path(path).enumerate_children_async(
			'standard::name', Gio.FileQueryInfoFlags.NONE, GLib.PRIORITY_DEFAULT, null)
		let infos
		while ((infos = await en.next_files_async(16, GLib.PRIORITY_DEFAULT, null)).length > 0)
			infos.forEach(info => names.push(info.get_name()))
		await en.close_async(GLib.PRIORITY_DEFAULT, null)
	} catch (e) { }
	return names
}

// Basename of a symlink's target ('' if it is not a link or cannot be read).
async function linkBase(path) {
	try {
		const info = await Gio.File.new_for_path(path).query_info_async(
			'standard::symlink-target', Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS,
			GLib.PRIORITY_DEFAULT, null)
		const target = info.get_symlink_target()
		return target ? GLib.path_get_basename(target) : ''
	} catch (e) {
		return ''
	}
}

async function exists(path) {
	try {
		await Gio.File.new_for_path(path).query_info_async(
			'standard::type', Gio.FileQueryInfoFlags.NONE, GLib.PRIORITY_DEFAULT, null)
		return true
	} catch (e) {
		return false
	}
}

class Gpu {
	constructor(card, dev, pciAddr, vendor, driver) {
		this.card = card
		this.dev = dev
		this.pciAddr = pciAddr
		this.integrated = /^[0-9a-f]{4}:00:/.test(pciAddr)
		this.vendor = vendor
		this.driver = driver
		this.residencyPath = null
		this.prev = null
		this.busy = false
		this.last = null
		this.lastTemp = null // degrees C, NVIDIA only (from the same nvidia-smi call)
		this.nextNvidiaMs = 0 // monotonic ms before which nvidia-smi is not run again
	}

	// Finds the Intel idle-residency file. Returns this.
	async init() {
		if (this.vendor === '0x8086') {
			for (const p of [
				`/sys/class/drm/${this.card}/gt/gt0/rc6_residency_ms`, // i915
				`/sys/class/drm/${this.card}/power/rc6_residency_ms`, // i915, older kernels
				`${this.dev}/tile0/gt0/gtidle/idle_residency_ms`, // xe
			]) {
				if (await tryReadText(p) !== null) {
					this.residencyPath = p
					break
				}
			}
		}
		return this
	}

	async isSupported() {
		if (this.vendor === '0x8086')
			return this.residencyPath !== null
		if (this.vendor === '0x1002')
			return await tryReadText(`${this.dev}/gpu_busy_percent`) !== null || this.driver === 'amdgpu'
		if (this.vendor === '0x10de')
			return GLib.find_program_in_path('nvidia-smi') !== null
		return false
	}

	async isAwake() {
		try {
			const status = await readText(`${this.dev}/power/runtime_status`)
			return status === 'active'
		} catch (e) {
			return true // runtime PM not exposed: device is always on
		}
	}

	// fraction 0..1, 'off', or null (no value yet / error)
	async sample() {
		if (!(await this.isAwake()) || !(await exists(`${this.dev}/driver`))) {
			this.last = null // no stale value once the GPU wakes up again
			this.lastTemp = null
			return 'off'
		}
		try {
			if (this.vendor === '0x8086')
				return await this._sampleResidency()
			if (this.vendor === '0x1002')
				return clamp(parseFloat(await readText(`${this.dev}/gpu_busy_percent`)) / 100)
			if (this.vendor === '0x10de')
				return await this._sampleNvidia()
		} catch (e) { }
		return null
	}

	async _sampleResidency() {
		const idleMs = parseInt(await readText(this.residencyPath))
		const now = GLib.get_monotonic_time() / 1000
		const prev = this.prev
		if (prev && now - prev.now < MIN_SAMPLE_MS)
			return this.last
		this.prev = { idleMs, now }
		if (!prev)
			return null
		this.last = clamp(1 - (idleMs - prev.idleMs) / (now - prev.now))
		return this.last
	}

	// Only called while the GPU is awake (see sample()), so nvidia-smi never
	// wakes a suspended card.
	async _sampleNvidia() {
		const nowMs = GLib.get_monotonic_time() / 1000
		if (this.busy || nowMs < this.nextNvidiaMs)
			return this.last
		this.busy = true
		this.nextNvidiaMs = nowMs + NVIDIA_MIN_INTERVAL_MS
		const cancellable = new Gio.Cancellable()
		let timeoutId = 0
		try {
			const proc = Gio.Subprocess.new(
				['nvidia-smi', `--id=${this.pciBusId()}`, '--query-gpu=utilization.gpu,temperature.gpu', '--format=csv,noheader,nounits'],
				Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_SILENCE)
			timeoutId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, NVIDIA_TIMEOUT_MS, () => {
				// hung: kill it, report no value, allow a new run after a pause
				timeoutId = 0
				this.busy = false
				this.last = null
				this.lastTemp = null
				this.nextNvidiaMs = GLib.get_monotonic_time() / 1000 + NVIDIA_RETRY_AFTER_TIMEOUT_MS
				cancellable.cancel()
				proc.force_exit()
				return GLib.SOURCE_REMOVE
			})
			const [out] = await proc.communicate_utf8_async(null, cancellable)
			const [util, temp] = (out ?? '').split(',').map(x => parseFloat(x))
			this.last = Number.isFinite(util) ? clamp(util / 100) : null
			this.lastTemp = Number.isFinite(temp) ? temp : null
			return this.last
		} finally {
			if (timeoutId)
				GLib.source_remove(timeoutId)
			// after a timeout the flag was already cleared, maybe for a newer run
			if (!cancellable.is_cancelled())
				this.busy = false
		}
	}

	pciBusId() {
		return this.pciAddr
	}
}

function clamp(v) {
	return Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : null
}

export class GpuUsage {
	constructor() {
		this.gpus = []
	}

	// Finds the GPUs this machine has and can report on.
	static async create() {
		const usage = new GpuUsage()
		for (const card of await listDir('/sys/class/drm')) {
			if (!/^card\d+$/.test(card))
				continue
			const dev = `/sys/class/drm/${card}/device`
			const vendor = await tryReadText(`${dev}/vendor`)
			if (!vendor)
				continue
			const driver = await linkBase(`${dev}/driver`) || null
			const gpu = await new Gpu(card, dev, await linkBase(dev), vendor, driver).init()
			if (await gpu.isSupported())
				usage.gpus.push(gpu)
		}
		return usage
	}

	get hasIgpu() { return this.gpus.some(g => g.integrated) }
	get hasDgpu() { return this.gpus.some(g => !g.integrated) }

	// Highest value among the matching GPUs; 'off' if all of them sleep;
	// null if none exist or none produced a value yet.
	async _group(integrated) {
		const gpus = this.gpus.filter(g => g.integrated === integrated)
		if (gpus.length === 0)
			return null
		const vals = await Promise.all(gpus.map(g => g.sample()))
		const nums = vals.filter(v => typeof v === 'number')
		if (nums.length)
			return Math.max(...nums)
		return vals.every(v => v === 'off') ? 'off' : null
	}

	igpu() { return this._group(true) }
	dgpu() { return this._group(false) }

	// Temperature (degrees C) seen by the last dgpu()/total() sample: highest
	// among discrete GPUs, null if unknown or asleep.
	// Never polls on its own, so it cannot wake a sleeping card.
	dgpuTemp() {
		const gpus = this.gpus.filter(g => !g.integrated)
		const nums = gpus.map(g => g.lastTemp).filter(v => typeof v === 'number')
		if (nums.length)
			return Math.max(...nums)
		return null
	}

	// max over all GPUs, 0..1 (sleeping GPUs count as 0)
	async total() {
		return (await this.busiest()).value
	}

	// The busiest GPU: { value: 0..1, vendor: PCI vendor id or null }.
	// Sleeping GPUs count as 0. On a tie (e.g. everything idle) the
	// integrated GPU wins, since it is the one driving the desktop.
	async busiest() {
		const vals = await Promise.all(this.gpus.map(g => g.sample()))
		let best = null
		vals.forEach((v, i) => {
			const value = typeof v === 'number' ? v : 0
			const gpu = this.gpus[i]
			if (best === null || value > best.value ||
				(value === best.value && gpu.integrated && !best.integrated))
				best = { value, vendor: gpu.vendor, integrated: gpu.integrated }
		})
		return best ? { value: best.value, vendor: best.vendor } : { value: 0, vendor: null }
	}
}
