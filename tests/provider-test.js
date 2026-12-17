// Offline tests of the GPU data provider (dataProviders/gpuUsage.js, dataProviders/gpu.js), the
// animation math (math.js) and the color helpers (utils.js), run by tests/run-provider-tests.sh
// on a copy whose /sys/class/drm and nvidia-smi point at a fake tree. No real GPU is read.
// Usage: gjs -m tests/provider-test.js <patched copy> <fake root>
import GLib from 'gi://GLib'
import System from 'system'

const [DIR, FAKE] = System.programArgs
let passed = 0, failed = 0
const check = (ok, what) => {
	if (ok) passed++
	else failed++
	print(`${ok ? 'ok  ' : 'FAIL'} ${what}`)
}
const write = (path, text) => GLib.file_set_contents(`${FAKE}/${path}`, `${text}`)
const read = path => {
	try {
		return new TextDecoder().decode(GLib.file_get_contents(`${FAKE}/${path}`)[1])
	} catch {
		return ''
	}
}
const smiCalls = () => read('smi.log').split('\n').filter(Boolean)
const sleep = ms => new Promise(r => GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
	r()
	return GLib.SOURCE_REMOVE
}))
const near = (a, b, eps = 1e-6) => typeof a === 'number' && Math.abs(a - b) < eps
const alive = pid => GLib.file_test(`/proc/${pid}`, GLib.FileTest.EXISTS) &&
	!/\) Z /.test(new TextDecoder().decode(GLib.file_get_contents(`/proc/${pid}/stat`)[1]))

async function main() {
	const { GpuUsage } = await import(`file://${DIR}/dataProviders/gpuUsage.js`)
	const createGenerator = (await import(`file://${DIR}/dataProviders/gpu.js`)).default
	const math = await import(`file://${DIR}/math.js`)
	const utils = await import(`file://${DIR}/utils.js`)

	// --- discovery
	const usage = await GpuUsage.create()
	const by = Object.fromEntries(usage.gpus.map(g => [g.card, g]))
	check(Object.keys(by).sort().join() === 'card0,card1,card2',
		`create(): Intel, NVIDIA and AMD found, connector dirs and the unknown vendor skipped (${Object.keys(by)})`)
	check(by.card0?.integrated && !by.card1?.integrated && !by.card2?.integrated, 'bus 00 is integrated, the others discrete')
	check(by.card0?.residencyPath?.endsWith('card0/gt/gt0/rc6_residency_ms'), `i915 residency file found (${by.card0?.residencyPath})`)
	check(by.card1?.pciAddr === '0000:01:00.0' && by.card1?.driver === 'nvidia', `NVIDIA pci address and driver (${by.card1?.pciAddr}, ${by.card1?.driver})`)
	check(usage.hasIgpu && usage.hasDgpu, 'hasIgpu and hasDgpu')

	// --- Intel residency: busy = 1 - idle time / wall time
	const intel = by.card0
	check(await intel.sample() === null, 'Intel: first sample only primes the baseline (null)')
	const t0 = intel.prev.now
	write('drm/card0/gt/gt0/rc6_residency_ms', `${1000 + 0}`)
	check(await intel.sample() === intel.last && intel.prev.now === t0, 'Intel: a sample within 500 ms returns the last value, baseline kept')
	await sleep(600)
	const before = intel.prev
	write('drm/card0/gt/gt0/rc6_residency_ms', `${before.idleMs + 150}`)
	const v = await intel.sample()
	const expect = 1 - 150 / (intel.prev.now - before.now)
	check(near(v, Math.min(1, Math.max(0, expect)), 0.02), `Intel: busy fraction from the idle residency (${v?.toFixed(3)} ~ ${expect.toFixed(3)})`)
	await sleep(600)
	write('drm/card0/gt/gt0/rc6_residency_ms', `${intel.prev.idleMs + 5000}`)
	check(await intel.sample() === 0, 'Intel: idle time over wall time is clamped to 0')

	// --- AMD gpu_busy_percent
	const amd = by.card2
	write('devices/0000:03:00.0/gpu_busy_percent', '42')
	check(near(await amd.sample(), 0.42), 'AMD: gpu_busy_percent 42 -> 0.42')
	write('devices/0000:03:00.0/gpu_busy_percent', '250')
	check(await amd.sample() === 1, 'AMD: out-of-range value clamped to 1')
	write('devices/0000:03:00.0/gpu_busy_percent', 'garbage')
	check(await amd.sample() === null, 'AMD: unreadable value -> null')
	write('devices/0000:03:00.0/gpu_busy_percent', '10')

	// --- NVIDIA through nvidia-smi
	const nv = by.card1
	write('smi-out', '37, 55')
	let n = smiCalls().length
	check(near(await nv.sample(), 0.37) && nv.lastTemp === 55, `NVIDIA awake: utilization 0.37, temperature 55 (${nv.last}, ${nv.lastTemp})`)
	const call = smiCalls().slice(n)
	check(call.length === 1 && call[0].includes('--id=0000:01:00.0') && call[0].includes('--query-gpu=utilization.gpu,temperature.gpu'),
		`NVIDIA: one nvidia-smi run for this card (${call})`)
	check(usage.dgpuTemp() === 55, 'dgpuTemp() from the last run, without polling')
	n = smiCalls().length
	write('smi-out', '90, 70')
	check(near(await nv.sample(), 0.37) && smiCalls().length === n, 'NVIDIA: a second sample within 2.5 s reuses the last value, no new run')
	nv.nextNvidiaMs = 0
	check(near(await nv.sample(), 0.9) && smiCalls().length === n + 1, 'NVIDIA: after the interval a new run')

	// asleep: nothing runs, no stale value
	write('devices/0000:01:00.0/power/runtime_status', 'suspended')
	nv.nextNvidiaMs = 0
	n = smiCalls().length
	check(await nv.sample() === 'off' && smiCalls().length === n, 'NVIDIA suspended: "off" and nvidia-smi not run (never wakes it)')
	check(nv.last === null && nv.lastTemp === null && usage.dgpuTemp() === null, 'NVIDIA suspended: last value and temperature cleared')
	write('devices/0000:01:00.0/power/runtime_status', 'active')

	// driver unbound
	GLib.unlink(`${FAKE}/devices/0000:01:00.0/driver`)
	nv.nextNvidiaMs = 0
	n = smiCalls().length
	check(await nv.sample() === 'off' && smiCalls().length === n, 'NVIDIA driver unbound: "off", nvidia-smi not run')
	GLib.spawn_command_line_sync(`ln -s ../../drivers/nvidia ${FAKE}/devices/0000:01:00.0/driver`)

	// garbage output
	write('smi-out', '[N/A], [N/A]')
	nv.nextNvidiaMs = 0
	check(await nv.sample() === null && nv.lastTemp === null, 'NVIDIA: "[N/A]" output -> null, no temperature')

	// hang: killed after 5 s, null, then a 30 s pause before the next run
	write('smi-out', '50, 60')
	write('smi-sleep', '20')
	nv.nextNvidiaMs = 0
	const started = GLib.get_monotonic_time()
	const hung = await nv.sample()
	const tookMs = (GLib.get_monotonic_time() - started) / 1000
	check(hung === null && tookMs >= 4500 && tookMs < 8000, `NVIDIA hang: null after the 5 s timeout (${Math.round(tookMs)} ms)`)
	await sleep(300)
	const hungPid = Number(read('smi-pid').trim())
	check(hungPid > 0 && !alive(hungPid), `NVIDIA hang: the stuck nvidia-smi was killed (pid ${hungPid})`)
	check(!nv.busy, 'NVIDIA hang: not left busy')
	n = smiCalls().length
	GLib.unlink(`${FAKE}/smi-sleep`)
	check(await nv.sample() === null && smiCalls().length === n, 'NVIDIA hang: next sample within 30 s does not start another run')
	nv.nextNvidiaMs = 0
	check(near(await nv.sample(), 0.5), 'NVIDIA: works again after the pause')

	// --- busiest(): the highest; on a tie the integrated GPU; sleeping counts as 0
	// Intel held at 0 %: a fresh baseline makes the next samples (within 500 ms) return it.
	const holdIntel = () => {
		intel.prev = { idleMs: 0, now: GLib.get_monotonic_time() / 1000 }
		intel.last = 0
	}
	write('devices/0000:03:00.0/gpu_busy_percent', '0')
	write('smi-out', '0, 40')
	nv.nextNvidiaMs = 0
	holdIntel()
	let b = await usage.busiest()
	check(b.value === 0 && b.vendor === '0x8086', `busiest(): all idle, the integrated GPU wins the tie (${JSON.stringify(b)})`)
	write('smi-out', '64, 40')
	nv.nextNvidiaMs = 0
	holdIntel()
	b = await usage.busiest()
	check(near(b.value, 0.64) && b.vendor === '0x10de', `busiest(): busy dGPU shown with its vendor (${JSON.stringify(b)})`)
	write('devices/0000:03:00.0/gpu_busy_percent', '80')
	holdIntel()
	b = await usage.busiest()
	check(near(b.value, 0.8) && b.vendor === '0x1002', `busiest(): the AMD card when it is busiest (${JSON.stringify(b)})`)
	write('devices/0000:03:00.0/power/runtime_status', 'suspended')
	write('devices/0000:01:00.0/power/runtime_status', 'suspended')
	n = smiCalls().length
	holdIntel()
	b = await usage.busiest()
	check(b.value < 0.5 && b.vendor === '0x8086' && smiCalls().length === n, `busiest(): sleeping dGPUs count as idle, nothing woken (${JSON.stringify(b)})`)
	check(await usage.dgpu() === 'off', 'dgpu(): "off" while every discrete GPU sleeps')
	write('devices/0000:03:00.0/power/runtime_status', 'active')
	write('devices/0000:01:00.0/power/runtime_status', 'active')
	const empty = new GpuUsage()
	check(JSON.stringify(await empty.busiest()) === '{"value":0,"vendor":null}' && await empty.dgpu() === null,
		'no GPU at all: busiest() 0 with no vendor, dgpu() null')

	// --- gpu.js: exponential moving average of the busiest GPU
	write('devices/0000:03:00.0/power/runtime_status', 'suspended')
	write('devices/0000:01:00.0/power/runtime_status', 'suspended')
	const gen = createGenerator()
	const y1 = (await gen.next()).value
	check(typeof y1.usage === 'number' && y1.vendor === '0x8086', `generator: first value is the busiest GPU's (${JSON.stringify(y1)})`)
	write('devices/0000:03:00.0/power/runtime_status', 'active')
	write('devices/0000:03:00.0/gpu_busy_percent', '100')
	const y2 = (await gen.next()).value
	check(near(y2.usage, y1.usage + 0.35 * (1 - y1.usage), 1e-3) && y2.vendor === '0x1002',
		`generator: moves 35 % toward a new reading (${y1.usage.toFixed(3)} -> ${y2.usage.toFixed(3)})`)

	// --- math.js
	check(math.getAnimationCycleDurationMs(0) === 1100 && math.getAnimationCycleDurationMs(1) === 250,
		'cycle duration: 1100 ms idle, 250 ms at full load')
	check(math.getAnimationCycleDurationMs(0.5) < math.getAnimationCycleDurationMs(0.2), 'cycle duration falls as the load rises')
	const ticker = math.createAnimationTicker()
	ticker.setTargetDuration(math.IDLE_ANIMATION_CYCLE_DURATION_MS, true)
	let now = 1000, seen = new Set(), steps = 0
	let r = ticker.advanceTo(now, 8)
	for (; steps < 40; steps++) {
		now += r.nextDelayMs
		r = ticker.advanceTo(now, 8)
		seen.add(r.index)
	}
	check(seen.size === 8, `idle ticker cycles through all 8 sleeping frames (${[...seen].sort()})`)
	check(r.nextDelayMs >= 400 && r.nextDelayMs <= 600, `idle ticker: about 500 ms per frame (${r.nextDelayMs})`)
	const fast = math.createAnimationTicker()
	fast.setTargetDuration(math.getAnimationCycleDurationMs(1), true)
	let f = fast.advanceTo(0, 5)
	f = fast.advanceTo(f.nextDelayMs, 5)
	check(f.nextDelayMs <= 60, `busy ticker: about 50 ms per frame (${f.nextDelayMs})`)
	const stall = math.createAnimationTicker()
	stall.setTargetDuration(1000, true)
	stall.advanceTo(0, 5)
	const s1 = stall.advanceTo(100, 5).index
	const s2 = stall.advanceTo(100000, 5).index
	check(s1 === s2, 'a long stall (suspend, frozen shell) does not jump frames')
	const zero = math.createAnimationTicker()
	zero.setTargetDuration(0)
	zero.setTargetDuration(Number.NaN)
	check(zero.advanceTo(0, 5).nextDelayMs === math.MAX_FRAME_DELTA_MS, 'invalid durations ignored, ticker still schedules a frame')
	check(zero.advanceTo(10, 0).index === 0, 'zero frames: index 0, no division by zero')

	// --- utils.js colors
	check(utils.resolveColor('', '0x10de') === '#76b900' && utils.resolveColor('', '0x1002') === '#ed1c24' &&
		utils.resolveColor('', '0x8086') === '#0071c5', 'auto color: NVIDIA green, AMD red, Intel blue')
	check(utils.resolveColor('#123456', '0x10de') === '#123456', 'a set color wins over the vendor')
	check(utils.resolveColor('red; background: url(x) {}', null).indexOf(';') === -1, 'a set color cannot inject CSS (; { } stripped)')
	const auto = await utils.detectAutoColor()
	check(auto === '#76b900', `detectAutoColor(): the discrete NVIDIA brand wins on the fake hybrid (${auto})`)
	check(utils.resolveColor('', '0xffff') === auto, 'unknown vendor falls back to the detected color')
	check(/^\d+\s?%$/.test(utils.formatNumber(0.426)), `formatNumber 0.426 -> "${utils.formatNumber(0.426)}"`)
}

const loop = new GLib.MainLoop(null, false)
main().catch(e => {
	failed++
	print(`FAIL exception ${e}\n${e.stack}`)
}).finally(() => loop.quit())
loop.run()
print(`passed ${passed}, failed ${failed}`)
System.exit(failed ? 1 : 0)
