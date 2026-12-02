/*
 * UD3 options Teslaterm never sets below a minimum, stricter than the firmware's own range: the settings window marks
 * a lower value as an error and doesn't send it, and as the last guard every "set" to the UD3 raises it to the minimum
 * (connection/commands.ts).
 */

export const UD3_MINIMUMS: {[name: string]: {min: number, why: string}} = {
    // max_tr_duty × comp_dutyOffset / 64 is the duty compressor's hard limit: below 64 (×1) it would cut the duty
    // below max_tr_duty, and the compressor (which aims at max_tr_duty) would never get there
    comp_dutyOffset: {min: 64, why: 'The headroom must be at least ×1 (64): the hard limit can\'t be below max_tr_duty'},
};

/** Why a value is too low for Teslaterm, undefined if it is fine (or not a number) */
export function belowMinimum(name: string, value: string): string | undefined {
    const rule = UD3_MINIMUMS[name];
    const number = Number.parseFloat(value);
    return rule && Number.isFinite(number) && number < rule.min ? rule.why : undefined;
}

/** The value raised to Teslaterm's minimum */
export function raisedToMinimum(name: string, value: string): string {
    return belowMinimum(name, value) ? String(UD3_MINIMUMS[name].min) : value;
}
