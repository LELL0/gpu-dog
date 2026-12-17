// Headless test driver for gpu-dog@lell0.github.io, run by tests/run-extension-tests.sh. The
// extension copy reads a fake AMD card whose gpu_busy_percent this probe writes, so the load is
// under test control. Checks that the character always moves (sleeping frames at 0 %, running
// frames under load), the percentage label, the settings (display, invert, threshold, color,
// character), the menu, a screen-lock cycle and enable/disable cycles, and that nothing keeps
// running on a destroyed indicator. Lines go to the shell log as "PROBE ok|FAIL ...".
import GLib from 'gi://GLib';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';

const FAKE = '@FAKE@';
const UUID = 'gpu-dog@lell0.github.io';
const KEY = 'gpudog-indicator';
const log = m => console.log(`PROBE ${m}`);
const sleep = ms => new Promise(r => GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => { r(); return GLib.SOURCE_REMOVE; }));
let failures = 0;
const check = (ok, what) => { if (!ok) failures++; log(`${ok ? 'ok  ' : 'FAIL'} ${what}`); };
const setLoad = pct => GLib.file_set_contents(`${FAKE}/devices/0000:03:00.0/gpu_busy_percent`, `${pct}\n`);

async function waitFor(cond, ms) {
    for (let t = 0; t < ms; t += 100) {
        if (cond())
            return true;
        await sleep(100);
    }
    return cond();
}

let started = false;
export default class Probe extends Extension {
    enable() {
        if (started)
            return;
        started = true;
        GLib.timeout_add(GLib.PRIORITY_DEFAULT, 4000, () => {
            this._run().catch(e => { failures++; log(`FAIL exception ${e}\n${e.stack}`); })
                .finally(() => log(`DONE failures=${failures}`));
            return GLib.SOURCE_REMOVE;
        });
    }
    disable() {}

    ind() {
        return Main.panel.statusArea[KEY] ?? null;
    }

    // Frame changes of the character during ms: how many, which sprite files.
    async frames(ind, ms) {
        const seen = new Set();
        let changes = 0;
        const id = ind.connect('notify::currentSpriteFrame', () => {
            changes++;
            seen.add(ind.currentSpriteFrame?.to_string() ?? 'null');
        });
        await sleep(ms);
        ind.disconnect(id);
        return {changes, distinct: seen.size, files: [...seen]};
    }

    async _run() {
        let ind = this.ind();
        check(!!ind, 'indicator added to the panel');
        if (!ind)
            return;
        const s = ind.settings;
        check(ind.mapped && Main.panel._rightBox.contains(ind.container), 'indicator shown in the top bar (right side)');
        const labels = ind.menu._getMenuItems().map(i => i.label?.text).filter(Boolean);
        check(labels.includes('Open System Monitor') && labels.includes('Settings'), `menu items: ${JSON.stringify(labels)}`);

        // 0 %: sleeping, and still moving (user rule since 2026-12-16).
        setLoad(0);
        await waitFor(() => ind.cpuUsage < 0.01, 15000);
        check(ind.cpuUsage < 0.01 && ind.characterState === 'idle', `0 %: idle (usage ${ind.cpuUsage.toFixed(3)})`);
        let f = await this.frames(ind, 3000);
        check(f.changes >= 4 && f.distinct >= 4 && f.files.every(x => x.includes('/dog/idle/')),
            `0 %: sleeping frames keep changing (${f.changes} changes, ${f.distinct} sprites in 3 s)`);
        const idleChanges = f.changes;
        check(ind.icon.get_style()?.includes('#ed1c24'), `auto color follows the shown GPU: AMD red ("${ind.icon.get_style()}")`);

        // Power Bank mode on: no effect on the animation (no freeze).
        GLib.file_set_contents(`${FAKE}/powerbank-active`, '');
        f = await this.frames(ind, 2000);
        check(f.changes >= 3, `Power Bank marker present: still moving (${f.changes} changes in 2 s)`);

        // Under load: running frames, faster.
        setLoad(90);
        await waitFor(() => ind.cpuUsage > 0.5, 15000);
        check(ind.characterState === 'active', `90 %: running (usage ${ind.cpuUsage.toFixed(2)})`);
        await sleep(1000);
        f = await this.frames(ind, 3000);
        check(f.files.every(x => x.includes('/dog/active/')) && f.distinct === 5, `90 %: the 5 running frames (${f.distinct})`);
        check(f.changes > idleChanges * 2, `90 %: runs faster than it sleeps (${f.changes} vs ${idleChanges} changes in 3 s)`);

        // Percentage label and display modes.
        s.set_string('displaying-items', 'character-and-percentage');
        await sleep(300);
        const label = ind.get_first_child().get_children().find(c => c.text !== undefined);
        check(label?.visible && /^\d+\s?%$/.test(label.text), `percentage shown: "${label?.text}"`);
        s.set_string('displaying-items', 'percentage-only');
        await sleep(300);
        check(!ind.icon.visible && label.visible && ind.animationTimeoutId === null, 'percentage only: character hidden, animation stopped');
        s.set_string('displaying-items', 'character-only');
        await sleep(300);
        check(ind.icon.visible && !label.visible, 'character only: label hidden');
        f = await this.frames(ind, 1500);
        check(f.changes >= 3, `character only: moving again (${f.changes})`);

        // Idle threshold and invert speed (getter checked right after setting the usage).
        s.set_int('idle-threshold', 50);
        ind.cpuUsage = 0.2;
        check(ind.characterState === 'idle', '20 % under a 50 % threshold: idle');
        s.set_int('idle-threshold', 5);
        check(ind.characterState === 'active', '20 % over a 5 % threshold: running');
        setLoad(0);
        ind.cpuUsage = 0;
        s.set_boolean('invert-speed', true);
        check(ind.characterState === 'active', 'invert speed: running at 0 %');
        s.set_boolean('invert-speed', false);
        check(ind.characterState === 'idle', 'invert speed off: idle at 0 %');

        // Color setting.
        s.set_string('color', '#123456');
        await sleep(200);
        check(ind.icon.get_style() === 'color: #123456;', `fixed color applied ("${ind.icon.get_style()}")`);
        s.set_string('color', '');
        await sleep(200);
        check(ind.icon.get_style()?.includes('#ed1c24'), 'auto color back');

        // Character: cat (upstream RunCat sprites; its sleeping state has one frame), then dog.
        s.set_string('character', 'cat');
        await sleep(300);
        check(ind.sprites.idle.length === 1 && ind.sprites.active.length === 5, 'cat sprites loaded');
        ind.cpuUsage = 0.9;
        f = await this.frames(ind, 1500);
        check(f.changes >= 3 && f.files.every(x => x.includes('/runcat/active/')), `cat runs under load (${f.changes})`);
        s.set_string('character', 'dog');
        setLoad(0);
        await waitFor(() => ind.cpuUsage < 0.01, 20000);
        f = await this.frames(ind, 2000);
        check(f.changes >= 2 && f.files.every(x => x.includes('/dog/idle/')), `dog back, sleeping frames moving (${f.changes})`);

        // Screen lock: disable/enable. The old indicator stops everything; settings changed while
        // locked must not wake it up again.
        const old = ind;
        Main.sessionMode.pushMode('unlock-dialog');
        await sleep(1000);
        check(!this.ind(), 'locked: indicator removed');
        check(old.animationTimeoutId === null && old.refreshDataTimeoutId === null, 'locked: old indicator timers stopped');
        s.set_int('idle-threshold', 7);
        s.set_boolean('invert-speed', true);
        s.set_string('displaying-items', 'character-and-percentage');
        s.set_string('character', 'cat');
        s.set_string('color', '#654321');
        await sleep(3500);
        check(old.animationTimeoutId === null, 'locked: settings changes do not restart the old indicator');
        s.set_boolean('invert-speed', false);
        s.set_string('character', 'dog');
        s.set_string('color', '');
        s.set_int('idle-threshold', 5);
        Main.sessionMode.popMode('unlock-dialog');
        await waitFor(() => this.ind() && this.ind() !== old, 5000);
        ind = this.ind();
        check(!!ind && ind !== old, 'unlocked: new indicator');
        if (!ind)
            return;
        f = await this.frames(ind, 2000);
        check(f.changes >= 2, `unlocked: moving (${f.changes})`);

        // Enable/disable cycles (Extensions app): no leftovers in the top bar.
        const n0 = Main.panel._rightBox.get_n_children();
        for (let i = 1; i <= 3; i++) {
            const prev = this.ind();
            Main.extensionManager.disableExtension(UUID);
            await waitFor(() => !this.ind(), 3000);
            check(!this.ind() && Main.panel._rightBox.get_n_children() === n0 - 1 && prev.animationTimeoutId === null,
                `cycle ${i}: disabled, removed from the top bar, timer stopped`);
            Main.extensionManager.enableExtension(UUID);
            await waitFor(() => this.ind(), 3000);
            check(!!this.ind() && Main.panel._rightBox.get_n_children() === n0, `cycle ${i}: enabled again (${Main.panel._rightBox.get_n_children()} items)`);
        }
        ind = this.ind();
        f = await this.frames(ind, 2000);
        check(f.changes >= 2, `after cycles: moving (${f.changes})`);
        // Let any stray timer on a destroyed indicator fire before the shell stops.
        await sleep(3500);
    }
}
