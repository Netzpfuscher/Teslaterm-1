/**
 * Sections of the Settings tab of a coil: the UD3's settings grouped by what a user is trying to do, independent of
 * their order in the UD3's list (flash). A setting goes to the first section whose names or prefixes match; unknown
 * ones (newer firmware) go to "Other", so a new setting never disappears.
 */
export interface SettingSection {
    id: string;
    title: string;
    // Bootstrap icon name
    icon: string;
    // One line, in plain words
    description: string;
    names?: string[];
    prefixes?: string[];
    // Sub-headings for sections with many settings: settings that belong together, in reading order. Settings of
    // the section that are in no group come last (under "More")
    groups?: SettingGroup[];
}

export interface SettingGroup {
    title: string;
    names?: string[];
    prefixes?: string[];
}

export const OTHER_SECTION: SettingSection = {
    description: 'Settings this version of Teslaterm does not know yet. The texts are the UD3\'s own.',
    icon: 'three-dots',
    id: 'other',
    title: 'Other',
};

export const UD3_SETTING_SECTIONS: SettingSection[] = [
    {
        description: 'The coil\'s resonant frequency, and the frequency sweep that finds it.',
        icon: 'bullseye',
        id: 'tuning',
        groups: [
            {names: ['start_freq'], title: 'Resonant frequency'},
            {names: ['tune_start', 'tune_end', 'tune_pw', 'tune_delay', 'autotune_s'], prefixes: ['tune_'],
                title: 'Tuning sweep'},
        ],
        names: ['start_freq', 'tune_start', 'tune_end', 'tune_pw', 'tune_delay', 'autotune_s'],
        prefixes: ['tune_'],
        title: 'Tuning',
    },
    {
        description: 'How each pulse starts, and when the UD3 follows the coil\'s own oscillation.',
        icon: 'arrow-repeat',
        id: 'feedback',
        names: ['start_cycles', 'lead_time', 'min_fb_current', 'max_fb_errors'],
        title: 'Feedback and pulse start',
    },
    {
        description: 'What the coil may never exceed: ontime, pulse rate, duty cycle and primary current. Also the ' +
            'soft start of each pulse.',
        groups: [
            {names: ['max_tr_pw', 'max_tr_prf', 'max_tr_duty'], title: 'Pulse limits'},
            {names: ['max_tr_current', 'min_tr_current'], title: 'Primary current'},
            {names: ['softstart_current', 'softstart_time'], prefixes: ['softstart_'], title: 'Soft start'},
        ],
        icon: 'shield-check',
        id: 'limits',
        names: ['max_tr_pw', 'max_tr_prf', 'max_tr_duty', 'max_tr_current', 'min_tr_current', 'softstart_current',
            'softstart_time', 'max_inst_i', 'max_therm_i', 'max_dc_curr', 'max_const_i', 'max_fault_i'],
        prefixes: ['max_tr_', 'min_tr_'],
        title: 'Limits and protection',
    },
    {
        description: 'Turns loud music down smoothly instead of cutting notes at the duty limit.',
        icon: 'soundwave',
        id: 'compressor',
        names: ['comp_on', 'comp_attac', 'comp_sustain', 'comp_release', 'comp_dutyOffset'],
        prefixes: ['comp_'],
        title: 'Duty compressor',
    },
    {
        description: 'Keeps the current drawn from the wall socket below what your breaker or fuse allows.',
        icon: 'plug',
        id: 'grid',
        names: ['grid_fuse', 'grid_breaker', 'grid_supply', 'grid_margin', 'grid_form'],
        prefixes: ['grid_'],
        title: 'Mains breaker limiter',
    },
    {
        description: 'Timing between pulses and the input for an external interrupter.',
        icon: 'lightning-charge',
        id: 'interrupter',
        names: ['offtime', 'minDutyOffset', 'ena_ext_int'],
        title: 'Interrupter',
    },
    {
        description: 'How notes are played: glide (portamento) and the synthesizer.',
        icon: 'music-note-beamed',
        id: 'music',
        names: ['porta_max', 'porta_mode', 'synth', 'synth_filter', 'vol_mod'],
        prefixes: ['porta_', 'sid_'],
        title: 'Music and sound',
    },
    {
        description: 'Where this coil stands between left and right, so panned tracks play louder on the nearer coil.',
        icon: 'distribute-horizontal',
        id: 'stereo',
        names: ['stereo_pos', 'stereo_width', 'stereo_slope'],
        prefixes: ['stereo_'],
        title: 'Stereo placement',
    },
    {
        description: 'For QCW coils, which fire long, ramped pulses.',
        icon: 'graph-up-arrow',
        id: 'qcw',
        names: ['qcw_coil', 'max_qcw_pw', 'max_qcw_duty', 'max_qcw_current'],
        prefixes: ['max_qcw_', 'qcw_'],
        title: 'QCW',
    },
    {
        description: 'The current transformers (CTs). They have to match your hardware, or every current limit is off.',
        groups: [
            {names: ['ct1_ratio', 'ct1_burden', 'prim_rms_tau'], prefixes: ['ct1_'],
                title: 'Primary current (feedback CT)'},
            {names: ['ct2_type', 'ct2_ratio', 'ct2_burden', 'ct2_current', 'ct2_voltage', 'ct2_offset'],
                prefixes: ['ct2_'], title: 'Bus current'},
        ],
        icon: 'speedometer2',
        id: 'current',
        names: ['ct1_ratio', 'ct1_burden', 'ct2_type', 'ct2_ratio', 'ct2_burden', 'ct2_current', 'ct2_voltage',
            'ct2_offset', 'prim_rms_tau'],
        prefixes: ['ct1_', 'ct2_', 'ct3_'],
        title: 'Current measurement',
    },
    {
        description: 'Temperature limits, the fan and the temperature sensors.',
        groups: [
            {names: ['temp1_max', 'temp1_setpoint'], prefixes: ['temp1_'], title: 'Sensor 1 and fan'},
            {names: ['temp2_max', 'temp2_setpoint', 'temp2_mode'], prefixes: ['temp2_'], title: 'Sensor 2'},
            {names: ['pid_temp_mode', 'pid_temp_set', 'pid_temp_p', 'pid_temp_i'], prefixes: ['pid_temp_'],
                title: 'Fan speed control'},
            {names: ['ntc_b', 'ntc_r25', 'ntc_idac'], prefixes: ['ntc_'], title: 'Sensor type (NTC)'},
        ],
        icon: 'thermometer-half',
        id: 'temperature',
        names: ['temp1_max', 'temp1_setpoint', 'temp2_max', 'temp2_setpoint', 'temp2_mode', 'pid_temp_mode',
            'pid_temp_set', 'pid_temp_p', 'pid_temp_i', 'ntc_b', 'ntc_r25', 'ntc_idac'],
        prefixes: ['temp1_', 'temp2_', 'pid_temp_', 'ntc_'],
        title: 'Temperature and fan',
    },
    {
        description: 'How the bus capacitors are charged and how the bus voltage is measured.',
        icon: 'battery-charging',
        id: 'bus',
        names: ['ps_scheme', 'charge_delay', 'charge_timeout', 'r_bus', 'r_top', 'autostart', 'batt_lockout_v', 'slr_fswitch',
            'slr_vbus', 'pid_curr_p', 'pid_curr_i'],
        title: 'Bus and charging',
    },
    {
        description: 'The coil\'s name, the serial port, and the watchdog that stops the coil when the connection is lost.',
        groups: [
            {names: ['ud_name'], title: 'Name'},
            {names: ['watchdog', 'watchdog_timeout'], title: 'Watchdog'},
            {names: ['baudrate', 'ivo_uart', 'min_enable'], title: 'Serial port'},
            {names: ['eth_hw', 'ssid', 'passwd'], prefixes: ['ip_'], title: 'Network'},
        ],
        icon: 'hdd-network',
        id: 'comms',
        names: ['ud_name', 'watchdog', 'watchdog_timeout', 'baudrate', 'ivo_uart', 'min_enable', 'eth_hw', 'ssid',
            'passwd'],
        prefixes: ['ip_'],
        title: 'Name and connection',
    },
    {
        description: 'Board revision, gate drive voltage and extra hardware. Set once for your board.',
        icon: 'cpu',
        id: 'hardware',
        names: ['hw_rev', 'vdrive', 'uvlo_analog', 'd_factor', 'pca9685', 'ivo_led', 'hwGauge_cfg'],
        title: 'Hardware',
    },
    {
        description: 'Which measurements the UD3 sends for the gauges and charts.',
        icon: 'bar-chart',
        id: 'telemetry',
        prefixes: ['tele_'],
        title: 'Telemetry',
    },
];

export const ALL_SETTING_SECTIONS = [...UD3_SETTING_SECTIONS, OTHER_SECTION];

export interface SettingInfo {
    // Plain name; the UD3's own name stays visible next to it
    label: string;
    unit?: string;
    // Hover explanation for beginners
    hint: string;
    // 'switch': a 0/1 setting shown as a switch (Off = 0, On = 1), if the UD3's range really is 0..1
    kind?: 'switch';
    // The values of a setting that picks one of a few things, as the UD3's help text and code name them
    choices?: Array<{value: number, label: string}>;
}

const HALT_NOTE = ' Sending it halts the coil for a moment.';

/** Plain names, units and hover hints of the settings Teslaterm knows. Settings a UD3 doesn't have aren't shown. */
export const UD3_SETTING_LABELS: {[name: string]: SettingInfo} = {
    // Tuning
    start_freq: {
        hint: 'The frequency the UD3 drives the coil with for the first cycles of each pulse, before the feedback ' +
            'takes over. Set it to the coil\'s resonant frequency; a wrong value can cause feedback errors.' + HALT_NOTE,
        label: 'Resonant frequency',
        unit: 'kHz',
    },
    tune_start: {hint: 'Where the tuning sweep starts.', label: 'Sweep start', unit: 'kHz'},
    tune_end: {hint: 'Where the tuning sweep ends.', label: 'Sweep end', unit: 'kHz'},
    tune_pw: {hint: 'Ontime of each test pulse of the tuning sweep.', label: 'Sweep pulse ontime', unit: 'µs'},
    tune_delay: {hint: 'Pause between the test pulses of the tuning sweep.', label: 'Sweep pause between pulses',
        unit: 'ms'},
    autotune_s: {
        hint: 'How many test pulses are averaged at each frequency of the sweep. More is smoother and slower.',
        label: 'Sweep pulses per frequency',
    },
    // Feedback
    start_cycles: {
        hint: 'Number of cycles driven at the resonant frequency setting before the feedback is used. 0: the ' +
            'feedback is used from the first cycle.' + HALT_NOTE,
        label: 'Start cycles',
    },
    lead_time: {
        hint: 'The bridge switches this much before the current crosses zero, to make up for the delays of the gate ' +
            'drive. Usually a few hundred ns.' + HALT_NOTE,
        label: 'Lead time',
        unit: 'ns',
    },
    min_fb_current: {
        hint: 'Primary current at which the UD3 switches from the start frequency to the feedback.' + HALT_NOTE,
        label: 'Feedback switch-over current',
        unit: 'A',
    },
    max_fb_errors: {
        hint: 'Feedback errors per second that stop the coil with a fault. They show missing or bad feedback. 0 ' +
            'switches the check off.',
        label: 'Max feedback errors',
        unit: '/s',
    },
    // Limits
    max_tr_pw: {
        hint: 'Longest ontime of one pulse. Longer pulses mean longer sparks and more stress for the bridge.' +
            HALT_NOTE,
        label: 'Max ontime',
        unit: 'µs',
    },
    max_tr_prf: {hint: 'Highest pulse rate (interrupter frequency).' + HALT_NOTE, label: 'Max pulse rate', unit: 'Hz'},
    max_tr_duty: {
        hint: 'Highest share of the time the coil may be on. This limits the average power; the duty faders in ' +
            'Music mode are fractions of it.' + HALT_NOTE,
        label: 'Max duty cycle',
        unit: '%',
    },
    max_tr_current: {
        hint: 'The UD3 ends a pulse when the primary current reaches this. Stay well below what your bridge can switch.',
        label: 'Max primary current',
        unit: 'A',
    },
    min_tr_current: {
        hint: 'The primary current limit at the lowest volume. Volume moves the limit between this and the maximum. ' +
            'It is also as far down as the mains breaker limiter can turn the coil: if the line current is still ' +
            'too high there, the coil is stopped.' + HALT_NOTE,
        label: 'Min primary current',
        unit: 'A',
    },
    softstart_current: {
        hint: 'Soft start: every pulse begins with this lower primary current limit and gets its normal limit after ' +
            'the soft start time. It helps coils whose sparks start in the wrong place when a pulse begins at full ' +
            'power. Pulses whose own limit is at or below this (low volume) are not changed. 0 switches soft start ' +
            'off. The UD3 never uses more than the max primary current.',
        label: 'Soft start current (0 = off)',
        unit: 'A',
    },
    softstart_time: {
        hint: 'Soft start: how long a pulse keeps the soft start current limit before it gets its normal limit. A ' +
            'few cycles of the resonant frequency are usually enough (three cycles at 200 kHz are 15 µs). Only ' +
            'used while the soft start current is above 0.',
        label: 'Soft start time',
        unit: 'µs',
    },
    // Duty compressor
    comp_on: {
        hint: 'Switches the duty compressor on or off and keeps its attack. An attack of 0 also means off.',
        kind: 'switch',
        label: 'Compressor on',
    },
    comp_attac: {
        hint: 'How fast the compressor turns down while the duty is above the limit: gain steps per 10 ms (full ' +
            'volume is 32767). 0 switches the compressor off.',
        label: 'Attack',
    },
    comp_sustain: {
        hint: 'How long the duty must stay below the limit before the compressor turns up again, in steps of 10 ms.',
        label: 'Hold',
        unit: '×10 ms',
    },
    comp_release: {
        hint: 'How fast the compressor turns back up: gain steps per 10 ms (full volume is 32767).',
        label: 'Release',
    },
    comp_dutyOffset: {
        hint: 'Hard duty limit as a multiple of the max duty cycle: 64 is ×1, 128 is ×2. Above it the ontime is cut ' +
            'at once. Music and SID only. Teslaterm never sends less than 64.',
        label: 'Headroom',
        unit: '/64',
    },
    // Mains breaker limiter
    grid_fuse: {
        hint: 'Rated current of the breaker or fuse the coil is plugged into, per phase. 0 switches the limiter off.',
        label: 'Breaker rating',
        unit: 'A',
    },
    grid_breaker: {
        choices: [
            {label: 'A (IEC 60898)', value: 0}, {label: 'B (IEC 60898)', value: 1}, {label: 'C (IEC 60898)', value: 2},
            {label: 'D (IEC 60898)', value: 3}, {label: 'US (UL 489)', value: 4},
        ],
        hint: 'The letter printed on the breaker in front of its rating (B16 is type B, 16 A). It says how much short ' +
            'overload the breaker lets through. Most household breakers in Europe are type B.',
        label: 'Breaker type',
    },
    grid_supply: {
        choices: [
            {label: 'Single phase', value: 0}, {label: 'Single phase, voltage doubler', value: 1},
            {label: 'Three phase', value: 2},
        ],
        hint: 'How the coil\'s rectifier is connected to the mains. The UD3 needs it to work out the line current ' +
            'from the bus current it measures.',
        label: 'Supply',
    },
    grid_margin: {
        hint: 'The UD3 makes the coil quieter (it lowers the primary current, not the notes) when the line current ' +
            'is above this share of the breaker rating.',
        label: 'Continuous limit',
        unit: '%',
    },
    grid_form: {
        hint: 'How much more the pulsed line current of a rectifier heats the breaker than a smooth sine wave of ' +
            'the same average. 0 uses a typical value for the supply (1.8 single phase, 2.0 doubler, 1.3 three phase).',
        label: 'Form factor',
    },
    // Interrupter
    offtime: {
        hint: 'Shortest pause after a pulse before the next one may start.' + HALT_NOTE,
        label: 'Min pause between pulses',
        unit: 'µs',
    },
    minDutyOffset: {
        hint: 'Shortest ontime of a note, in percent of the max ontime. High notes are not played with shorter ' +
            'pulses than this.',
        label: 'Min note ontime',
        unit: '%',
    },
    ena_ext_int: {
        choices: [{label: 'Off', value: 0}, {label: 'On', value: 1}, {label: 'On, inverted', value: 2}],
        hint: 'Lets an external interrupter (a signal on the UD3\'s interrupter input) fire the coil.',
        label: 'External interrupter input',
    },
    // Music and sound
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
    // Stereo
    stereo_pos: {
        hint: 'Where the coil stands: tracks panned here play at full volume. 0 and 1 are hard left, 64 is the ' +
            'centre, 127 is hard right.',
        label: 'Position',
    },
    stereo_width: {
        hint: 'How far (in pan steps) around the position tracks still play at full volume. 127: everywhere.',
        label: 'Width',
        unit: 'steps',
    },
    stereo_slope: {
        hint: 'How quickly the volume falls off outside the width: volume steps (of 127) per pan step. 127 is a ' +
            'hard edge.',
        label: 'Slope',
    },
    // QCW
    qcw_coil: {
        hint: 'On for a QCW coil: Teslaterm then shows the QCW controls. Takes effect after the UD3 is restarted.',
        kind: 'switch',
        label: 'This is a QCW coil',
    },
    max_qcw_pw: {hint: 'Longest QCW pulse.' + HALT_NOTE, label: 'Max QCW pulse length', unit: 'ms'},
    max_qcw_duty: {hint: 'Highest share of the time a QCW coil may be on.' + HALT_NOTE, label: 'Max QCW duty cycle',
        unit: '%'},
    max_qcw_current: {hint: 'The UD3 ends a QCW pulse when the primary current reaches this.',
        label: 'Max QCW primary current', unit: 'A'},
    // Current measurement
    ct1_ratio: {
        hint: 'Turns of the feedback current transformer (CT1) around the primary lead, e.g. 50 or 100.',
        label: 'Feedback CT turns',
        unit: 'turns',
    },
    ct1_burden: {
        hint: 'Resistor on the feedback CT. Together with the turns it sets how the primary current is measured: a ' +
            'wrong value makes all current limits wrong.',
        label: 'Feedback CT burden',
        unit: 'Ω',
    },
    ct2_type: {
        choices: [{label: 'Current transformer', value: 0}, {label: 'Sensor with a voltage output', value: 1}],
        hint: 'What measures the bus current: a current transformer (turns and burden), or a sensor that gives a ' +
            'voltage. The UD3 shows the settings of the chosen type only.' + HALT_NOTE,
        label: 'Bus current sensor',
    },
    ct2_ratio: {hint: 'Turns of the bus current transformer (CT2).' + HALT_NOTE, label: 'Bus CT turns', unit: 'turns'},
    ct2_burden: {hint: 'Burden resistor of the bus CT.' + HALT_NOTE, label: 'Bus CT burden', unit: 'Ω'},
    ct2_current: {
        hint: 'Bus current sensor with a voltage output: the current at which it gives the sensor voltage below.' +
            HALT_NOTE,
        label: 'Bus sensor current',
        unit: 'A',
    },
    ct2_voltage: {hint: 'Bus current sensor: its output voltage at the sensor current above.' + HALT_NOTE,
        label: 'Bus sensor voltage', unit: 'V'},
    ct2_offset: {hint: 'Bus current sensor: its output voltage at zero current.' + HALT_NOTE,
        label: 'Bus sensor offset', unit: 'V'},
    prim_rms_tau: {
        hint: 'Time over which the "primary RMS current" measurement is averaged.',
        label: 'Primary RMS averaging time',
        unit: 's',
    },
    // Temperature
    temp1_max: {hint: 'The coil stops above this temperature of sensor 1.', label: 'Max temperature 1', unit: '°C'},
    temp1_setpoint: {hint: 'The fan switches on above this temperature of sensor 1.', label: 'Fan on at',
        unit: '°C'},
    temp2_max: {hint: 'The coil stops above this temperature of sensor 2.', label: 'Max temperature 2', unit: '°C'},
    temp2_setpoint: {hint: 'Temperature of sensor 2 at which the output chosen below switches. 0: off.',
        label: 'Sensor 2 switches at', unit: '°C'},
    temp2_mode: {
        choices: [{label: 'Nothing', value: 0}, {label: 'The fan', value: 1}, {label: 'Relay 3', value: 3},
            {label: 'Relay 4', value: 4}],
        hint: 'What sensor 2 switches when it is above its switching temperature.',
        label: 'Sensor 2 switches',
    },
    pid_temp_mode: {
        choices: [{label: 'Off', value: 0}, {label: 'Output 3 from sensor 1', value: 1},
            {label: 'Output 4 from sensor 1', value: 2}, {label: 'Output 3 from sensor 2', value: 3},
            {label: 'Output 4 from sensor 2', value: 4}],
        hint: 'A fan speed control: one of the PWM outputs (3 or 4) is driven so that the chosen sensor stays at the ' +
            'target temperature.',
        label: 'Fan speed control',
    },
    pid_temp_set: {hint: 'The temperature the fan speed control aims for.', label: 'Fan control target', unit: '°C'},
    pid_temp_p: {hint: 'Proportional gain of the fan speed control.', label: 'Fan control P'},
    pid_temp_i: {hint: 'Integral gain of the fan speed control.', label: 'Fan control I'},
    ntc_b: {hint: 'Beta value of the temperature sensors (NTC), from their data sheet.', label: 'NTC beta', unit: 'K'},
    ntc_r25: {hint: 'Resistance of the temperature sensors (NTC) at 25 °C.', label: 'NTC resistance at 25 °C',
        unit: 'kΩ'},
    ntc_idac: {hint: 'The measuring current through the temperature sensors, as measured on your board.',
        label: 'NTC measuring current', unit: 'µA'},
    // Bus and charging
    ps_scheme: {
        choices: [
            {label: 'Battery, direct', value: 0}, {label: 'Battery with boost converter (SLR)', value: 1},
            {label: 'Mains with precharge relay', value: 2}, {label: 'Mains, two voltage measurements', value: 3},
            {label: 'Mains without relay', value: 4}, {label: 'Mains, precharge with a fixed delay', value: 5},
        ],
        hint: 'How the bus is supplied and charged. It has to match how your coil is wired.' + HALT_NOTE,
        label: 'Power supply scheme',
    },
    charge_delay: {
        hint: 'How long the charge relay waits before it bridges the precharge resistors.' + HALT_NOTE,
        label: 'Charge delay',
        unit: 'ms',
    },
    charge_timeout: {
        hint: 'Protects the precharge resistors: if the bus is still below 20 V this long after charging started ' +
            '(for example because of a short on the bus), the UD3 stops charging and raises an alarm. It tries ' +
            'again when you switch the bus on again or reset the kill bit. 0 switches the check off. Raise it ' +
            'if a healthy bus trips it, for example when you turn a variac up slowly.',
        label: 'Charge timeout',
        unit: 's',
    },
    r_bus: {hint: 'Series resistor of the bus voltage measurement. A wrong value makes the bus voltage wrong.',
        label: 'Bus voltage divider resistor', unit: 'kΩ'},
    autostart: {
        hint: 'For running without Teslaterm: the UD3 switches the bus on by itself and clears faults after a ' +
            'waiting time. Takes effect after the UD3 is restarted. Leave it off unless you know you need it.',
        kind: 'switch',
        label: 'Autostart',
    },
    // Name and connection
    ud_name: {
        hint: 'Shown in Teslaterm and on the X-Touch, at most 15 characters. Use one that tells your coils apart; ' +
            'Teslaterm keeps its own settings for a coil under this name.',
        label: 'Coil name',
    },
    watchdog: {
        hint: 'On: the coil stops when the connection to Teslaterm is lost (recommended).' + HALT_NOTE,
        kind: 'switch',
        label: 'Watchdog',
    },
    watchdog_timeout: {
        hint: 'How long the connection may be silent before the watchdog stops the coil.' + HALT_NOTE,
        label: 'Watchdog timeout',
        unit: 'ms',
    },
    baudrate: {
        hint: 'Speed of the UD3\'s serial port. It has to match what is connected to it (for example the Fibernet ' +
            'adapter); a wrong value cuts the connection.',
        label: 'Serial baud rate',
        unit: 'baud',
    },
    ivo_uart: {
        choices: [{label: 'Not inverted', value: 0}, {label: 'TX inverted', value: 1}, {label: 'RX inverted', value: 10},
            {label: 'RX and TX inverted', value: 11}],
        hint: 'Inverts the signals of the serial port, as some fibre optic adapters need. A wrong value cuts the ' +
            'connection.',
        label: 'Serial port inversion',
    },
    // Hardware
    hw_rev: {
        choices: [{label: '3.0 to 3.1a', value: 0}, {label: '3.1b', value: 1}, {label: '3.1c', value: 2}],
        hint: 'The revision printed on your UD3 board. This UD3 did not report the revision of its board, so it ' +
            'has to be chosen here. A wrong choice changes how the UD3 drives the board (gate drive voltage ' +
            'setting, analog inputs).' + HALT_NOTE,
        label: 'Board revision',
    },
    vdrive: {hint: 'Supply voltage of the gate drive (boards from revision 3.1b).' + HALT_NOTE,
        label: 'Gate drive voltage', unit: 'V'},
    uvlo_analog: {
        hint: 'The coil stops when the gate drive voltage is below this. 0: the driver\'s own undervoltage signal ' +
            'is used instead.',
        label: 'Gate drive undervoltage limit',
        unit: 'V',
    },
    pca9685: {hint: 'On when a PCA9685 PWM board is connected to the UD3.', kind: 'switch',
        label: 'PCA9685 PWM board'},
    ivo_led: {hint: 'Inverts the LED outputs.', kind: 'switch', label: 'Invert the LEDs'},
};

/** The section a setting belongs to (OTHER_SECTION for unknown ones) */
export function settingSection(name: string): SettingSection {
    return UD3_SETTING_SECTIONS.find((section) => section.names?.includes(name)) ??
        UD3_SETTING_SECTIONS.find((section) => section.prefixes?.some((prefix) => name.startsWith(prefix))) ??
        OTHER_SECTION;
}

/**
 * The settings of a section (already in the section's order) under its sub-headings. A section without groups, or
 * with settings in only one of them, is one run without a heading (title undefined).
 */
export function groupSettings<T extends {name: string}>(section: SettingSection, settings: T[]):
    Array<{title: string | undefined, settings: T[]}> {
    if (!section.groups) {
        return [{settings, title: undefined}];
    }
    const groupOf = (name: string) => section.groups.find((group) => group.names?.includes(name)) ??
        section.groups.find((group) => group.prefixes?.some((prefix) => name.startsWith(prefix)));
    const result = section.groups.map((group) => ({
        settings: settings.filter((s) => groupOf(s.name) === group)
            .sort((a, b) => compareSettingNames(group, a.name, b.name)),
        title: group.title,
    }));
    result.push({settings: settings.filter((s) => groupOf(s.name) === undefined), title: 'More'});
    const filled = result.filter((group) => group.settings.length > 0);
    return filled.length > 1 ? filled : [{settings, title: undefined}];
}

/** Order inside a section: as listed in the section, then alphabetical (ignoring case) */
export function compareSettingNames(section: {names?: string[]}, a: string, b: string) {
    const indexA = section.names?.indexOf(a) ?? -1;
    const indexB = section.names?.indexOf(b) ?? -1;
    if (indexA >= 0 || indexB >= 0) {
        return (indexA < 0 ? Infinity : indexA) - (indexB < 0 ? Infinity : indexB);
    }
    return a.localeCompare(b, 'en', {sensitivity: 'base'});
}
