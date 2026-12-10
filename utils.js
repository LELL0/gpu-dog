import Gio from 'gi://Gio'
import GLib from 'gi://GLib'
import { LOG_PREFIX, characterSpriteDirs, spriteFrameCounts } from './constants.js'


export const getSpritesPack = (root, character = 'dog') => {
	const dir = characterSpriteDirs[character] ?? characterSpriteDirs.cat

	const loadState = (state) => {
		const count = spriteFrameCounts[dir]?.[state] ?? 0
		if (count === 0) {
			console.error(`${LOG_PREFIX}: no sprites found for "${dir}/${state}"`)
		}

		return Array.from({ length: count }, (_, i) =>
			Gio.icon_new_for_string(`${root}/resources/icons/${dir}/${state}/sprite-${i}-symbolic.svg`))
	}

	return {
		active: loadState('active'),
		idle: loadState('idle'),
	}
}

const formatter = new Intl.NumberFormat(undefined, {
	maximumFractionDigits: 0,
	style: 'percent',
})

export const formatNumber = value => formatter.format(value)

// Brand colors by PCI vendor id, most preferred first: on hybrid systems the
// discrete GPU's brand wins over the integrated one.
const VENDOR_COLORS = [
	['0x10de', '#76b900'], // NVIDIA green
	['0x1002', '#ed1c24'], // AMD red
	['0x8086', '#0071c5'], // Intel blue
]
export const FALLBACK_COLOR = '#76b900'

Gio._promisify(Gio.File.prototype, 'load_contents_async')
Gio._promisify(Gio.File.prototype, 'enumerate_children_async')
Gio._promisify(Gio.FileEnumerator.prototype, 'next_files_async')
Gio._promisify(Gio.FileEnumerator.prototype, 'close_async')

let detectedColor = null
let detecting = null

// Looks up the system's preferred brand color once, asynchronously, from the
// PCI vendor ids in sysfs (which never wakes a runtime-suspended GPU).
export const detectAutoColor = () => {
	detecting ??= (async () => {
		const vendors = new Set()
		try {
			const drm = Gio.File.new_for_path('/sys/class/drm')
			const en = await drm.enumerate_children_async('standard::name',
				Gio.FileQueryInfoFlags.NONE, GLib.PRIORITY_DEFAULT, null)
			let infos
			while ((infos = await en.next_files_async(16, GLib.PRIORITY_DEFAULT, null)).length > 0) {
				for (const info of infos) {
					const name = info.get_name()
					if (!/^card\d+$/.test(name))
						continue
					try {
						const [bytes] = await Gio.File.new_for_path(`/sys/class/drm/${name}/device/vendor`)
							.load_contents_async(null)
						vendors.add(new TextDecoder().decode(bytes).trim().toLowerCase())
					} catch {
						// card without a PCI vendor file
					}
				}
			}
			await en.close_async(GLib.PRIORITY_DEFAULT, null)
		} catch (e) {
			console.error(`${LOG_PREFIX}: GPU vendor detection failed: ${e}`)
		}
		detectedColor = VENDOR_COLORS.find(([id]) => vendors.has(id))?.[1] ?? FALLBACK_COLOR
		return detectedColor
	})()
	return detecting
}

// Color used while the `color` setting is empty (auto): the detected one, or
// the fallback until detectAutoColor() has finished.
export const getAutoColor = () => detectedColor ?? FALLBACK_COLOR

// Brand color of one PCI vendor id, or null when the vendor is unknown.
export const getVendorColor = vendor => VENDOR_COLORS.find(([id]) => id === vendor)?.[1] ?? null

// A non-empty setting always wins. Otherwise (auto) use the brand color of
// `vendor` (the GPU currently shown), falling back to the system's preferred one.
export const resolveColor = (setting, vendor = null) =>
	setting.replace(/[;{}]/g, '').trim() || getVendorColor(vendor) || getAutoColor()
