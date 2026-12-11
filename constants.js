export const LOG_PREFIX = 'GpuDogExtension'

export const SYSTEM_MONITOR_COMMAND = 'gnome-system-monitor -r'

// Present while Power Bank mode is on (powerbank-mode); the character then stands still.
export const POWER_BANK_MARKER = '/var/lib/powerbank-mode/active'

export const displayingItemNickToValue = {
	'character-and-percentage': { character: true, percentage: true },
	'percentage-only': { character: false, percentage: true },
	'character-only': { character: true, percentage: false },
}

// character nick -> sprite folder under resources/icons/
export const characterSpriteDirs = {
	cat: 'runcat',
	dog: 'dog',
}

// Frames per sprite folder and state (sprite-0 .. sprite-N-1), listed here so
// the shell never has to probe the disk for them.
export const spriteFrameCounts = {
	runcat: { active: 5, idle: 1 },
	dog: { active: 5, idle: 8 },
}

export const SettingsSchemaKeys = {
	IDLE_THRESHOLD: 'idle-threshold',
	DISPLAYING_ITEMS: 'displaying-items',
	INVERT_SPEED: 'invert-speed',
	SMOOTH_SPEED_CHANGES: 'smooth-speed-changes',
	COLOR: 'color',
	CHARACTER: 'character',
	CUSTOM_SYSTEM_MONITOR: {
		ENABLED: 'custom-system-monitor-enabled',
		COMMAND: 'custom-system-monitor-command',
	},
}

export const ReactiveProperties = {
	CPU_USAGE: 'cpuUsage',
	CURRENT_SPRITE_FRAME: 'currentSpriteFrame',
	DISPLAYING_ITEMS: 'displayingItems',
	IS_SPEED_INVERTED: 'isSpeedInverted',
	IDLE_THRESHOLD: 'idleThreshold',
	IS_ANIMATION_SMOOTHING_ENABLED: 'isAnimationSmoothingEnabled',
}
