/**
 * Groups of the UD3's settings for the settings dialog, independent of their order in the UD3's list (flash). A
 * setting goes to the first group whose names or prefixes match; unknown ones (newer firmware) go to "Others".
 */
interface SettingGroup {
    title: string;
    names?: string[];
    prefixes?: string[];
}

export const UD3_SETTING_GROUPS: SettingGroup[] = [
    {
        names: ['start_freq', 'start_cycles', 'lead_time', 'max_fb_errors', 'min_fb_current', 'autotune_s', 'd_factor'],
        prefixes: ['tune_'],
        title: 'Resonator / feedback',
    },
    {prefixes: ['ct1_', 'ct2_', 'ct3_'], title: 'Current sensing'},
    {
        names: ['offtime', 'minDutyOffset', 'max_inst_i', 'max_therm_i', 'max_dc_curr', 'max_const_i', 'max_fault_i'],
        prefixes: ['max_tr_', 'min_tr_', 'max_qcw_'],
        title: 'Limits',
    },
    {
        names: ['ps_scheme', 'charge_delay', 'r_bus', 'r_top', 'uvlo_analog', 'vdrive', 'batt_lockout_v', 'slr_fswitch',
            'slr_vbus', 'autostart', 'pid_curr_p', 'pid_curr_i'],
        prefixes: ['grid_'],
        title: 'Power supply',
    },
    {prefixes: ['temp1_', 'temp2_', 'pid_temp_', 'ntc_'], title: 'Temperature'},
    {
        names: ['ud_name', 'baudrate', 'ivo_uart', 'watchdog', 'watchdog_timeout', 'min_enable', 'eth_hw', 'ssid',
            'passwd'],
        prefixes: ['ip_'],
        title: 'Comms',
    },
    {
        names: ['synth', 'synth_filter', 'vol_mod'],
        prefixes: ['comp_', 'stereo_', 'sid_', 'porta_'],
        title: 'Synth / audio',
    },
    {names: ['hw_rev', 'pca9685', 'hwGauge_cfg', 'ivo_led', 'ena_ext_int', 'qcw_coil'], title: 'Hardware / I/O'},
    {names: ['prim_rms_tau'], prefixes: ['tele_'], title: 'Telemetry'},
];

export const OTHER_SETTINGS_TITLE = 'Others';

/**
 * Plain names for some settings in the settings dialog (the UD3's own name stays visible next to it), with a unit and
 * a hover hint for beginners. Settings a UD3 doesn't have aren't shown at all. kind 'switch': a 0/1 setting shown as a
 * switch (Off = 0, On = 1).
 */
export const UD3_SETTING_LABELS: {[name: string]: {label: string, unit?: string, hint: string, kind?: 'switch'}} = {
    porta_max: {
        hint: 'How long a glide (portamento) takes when a track\'s glide time is at the maximum (MIDI CC 5 = 127). ' +
            'Only for VMS note ranges with Glide ticked.',
        label: 'Max glide time',
        unit: 'ms',
    },
    porta_mode: {
        hint: 'Off: every note glides from the previous one. On: a note only glides when it follows the previous ' +
            'note closely (the previous note is still held, or ended less than the glide time ago). Notes after a ' +
            'pause start at their own pitch.',
        kind: 'switch',
        label: 'Glide only connected notes',
    },
};

/** Index of the group a setting belongs to; UD3_SETTING_GROUPS.length for "Others" */
export function settingGroupIndex(name: string) {
    const index = UD3_SETTING_GROUPS.findIndex((group) =>
        group.names?.includes(name) || group.prefixes?.some((prefix) => name.startsWith(prefix)));
    return index < 0 ? UD3_SETTING_GROUPS.length : index;
}

/** Alphabetical, ignoring case */
export function compareSettingNames(a: string, b: string) {
    return a.localeCompare(b, 'en', {sensitivity: 'base'});
}
