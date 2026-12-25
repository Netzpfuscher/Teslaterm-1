/**
 * The VMS preset Teslaterm gives MIDI channel 10 (drums) when it picks presets itself ("Set all to preset 1"): the one
 * named "Drum Map" (case and spaces around it ignored), else the first whose name contains "drum map", else the first
 * whose name contains "drum" (e.g. "Synth Drum"). -1: none.
 */
export function drumPresetIndex(names: string[]) {
    const lower = names.map((name) => name.trim().toLowerCase());
    const exact = lower.indexOf('drum map');
    if (exact >= 0) {
        return exact;
    }
    const containsMap = lower.findIndex((name) => name.includes('drum map'));
    return containsMap >= 0 ? containsMap : lower.findIndex((name) => name.includes('drum'));
}
