#!/usr/bin/env node
/*
 * Builds the PC preview engine: the UD3 firmware's synth code (../UD3, compiled unchanged) plus the wrapper in src/,
 * as WebAssembly -> assets/ud3synth/ud3synth.wasm. Works on Windows, Linux and macOS.
 *
 *   node ud3synth/build.js               build now
 *   node ud3synth/build.js --if-needed   only if the .wasm is missing or older than a source (used by "npm start");
 *                                        never fails, just explains why it couldn't build
 *   node ud3synth/build.js --ud3 <path>  UD3 repository somewhere else (default: ./UD3)
 *
 * Compiler: Zig ("zig cc", a self-contained C compiler with a WebAssembly C library). Uses $ZIG or a zig on the PATH;
 * otherwise downloads Zig 0.13.0 once into ud3synth/.zig/ (checked against its SHA-256 from ziglang.org).
 * The file list is the one in sources.sh (shared with build-native.sh).
 */
const childProcess = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

const HERE = __dirname;
const REPO = path.join(HERE, '..');
const OUT = path.join(REPO, 'assets', 'ud3synth', 'ud3synth.wasm');
const BUILD_DIR = path.join(HERE, 'build-wasm');
const ZIG_VERSION = '0.13.0';
const ZIG_DIR = path.join(HERE, '.zig');
// Known checksum for the platform this was first built on; the others come from ziglang.org's index (over HTTPS)
const KNOWN_SHA256 = {
    'x86_64-linux': 'd45312e61ebcc48032b77bc4cf7fd6915c11fa16e4aad116b66c9468211230ea',
};
const EXPORTS = [
    'ud3synth_init', 'ud3synth_set_ontime', 'ud3synth_set_volume', 'ud3synth_set_gain', 'ud3synth_midi',
    'ud3synth_midi_bytes', 'ud3synth_vms', 'ud3synth_vms_clear', 'ud3synth_render', 'ud3synth_active_blocks',
    'ud3synth_any_voice_on', 'ud3synth_time_ms', 'ud3synth_alarm_count', 'ud3synth_alarm', 'ud3synth_scratch',
    'ud3synth_output', 'ud3synth_command', 'ud3synth_synth', 'ud3synth_sid_payload', 'ud3synth_sid_frame',
    'ud3synth_voice_values', 'ud3synth_take_ontime_us',
];

const args = process.argv.slice(2);
const ifNeeded = args.includes('--if-needed');
const ud3Arg = args.indexOf('--ud3');
const UD3 = path.resolve(ud3Arg >= 0 ? args[ud3Arg + 1] : path.join(REPO, 'UD3'));

/** Reads SOURCES, INCLUDES and DEFINES from sources.sh (bash arrays of quoted paths with $HERE, $UD3 and $C) */
function readSourceList() {
    const text = fs.readFileSync(path.join(HERE, 'sources.sh'), 'utf8').replace(/\r/g, '');
    const vars = {C: path.join(UD3, 'common'), HERE, UD3};
    const expand = (s) => s.replace(/\$\{?(\w+)\}?/g, (_, name) => vars[name] ?? '');
    const array = (name) => {
        // One line: NAME=(a b c); several lines: NAME=( ... ) with the closing ")" on a line of its own (comments in
        // between may contain parentheses)
        const match = text.match(new RegExp(`^${name}=\\(([^\\n]+)\\)\\s*$`, 'm')) ||
            text.match(new RegExp(`^${name}=\\(\\s*\\n([\\s\\S]*?)^\\)\\s*$`, 'm'));
        if (!match) {
            throw new Error(`${name} not found in sources.sh`);
        }
        const body = match[1].split('\n').map((line) => line.replace(/\s#.*$/, '')).join(' ');
        return [...body.matchAll(/(-I)?"([^"]*)"|(\S+)/g)].map((m) => m[3] ?? (m[1] || '') + expand(m[2]));
    };
    return {defines: array('DEFINES'), includes: array('INCLUDES'), sources: array('SOURCES')};
}

function newestSourceTime(list) {
    const files = [
        ...list.sources,
        path.join(HERE, 'sources.sh'),
        __filename,
        ...fs.readdirSync(path.join(HERE, 'src')).map((f) => path.join(HERE, 'src', f)),
    ];
    return Math.max(...files.map((f) => fs.statSync(f).mtimeMs));
}

function zigPlatform() {
    const arch = {arm64: 'aarch64', x64: 'x86_64'}[process.arch];
    const system = {darwin: 'macos', linux: 'linux', win32: 'windows'}[process.platform];
    if (!arch || !system) {
        throw new Error(`no Zig download for ${process.platform}/${process.arch}; install Zig and set $ZIG`);
    }
    return `${arch}-${system}`;
}

function runsOk(command, commandArgs) {
    const result = childProcess.spawnSync(command, commandArgs, {encoding: 'utf8'});
    return result.status === 0 ? result.stdout.trim() : undefined;
}

/** A zig executable: $ZIG, zig on the PATH, or the downloaded one */
async function findZig() {
    if (process.env.ZIG) {
        return process.env.ZIG;
    }
    if (runsOk('zig', ['version'])) {
        return 'zig';
    }
    const platform = zigPlatform();
    // The archives unpack to zig-<os>-<arch>-<version>, e.g. zig-windows-x86_64-0.13.0
    const [arch, system] = platform.split('-');
    const exe = path.join(ZIG_DIR, `zig-${system}-${arch}-${ZIG_VERSION}`, process.platform === 'win32' ? 'zig.exe' : 'zig');
    if (fs.existsSync(exe)) {
        return exe;
    }
    console.log(`Downloading Zig ${ZIG_VERSION} for ${platform} (C compiler for the preview engine, once) ...`);
    const index = await (await fetch('https://ziglang.org/download/index.json')).json();
    const entry = index[ZIG_VERSION]?.[platform];
    if (!entry) {
        throw new Error(`Zig ${ZIG_VERSION} has no download for ${platform}`);
    }
    const expected = KNOWN_SHA256[platform] || entry.shasum;
    if (entry.shasum !== expected) {
        throw new Error(`Zig index checksum ${entry.shasum} differs from the known one ${expected}`);
    }
    const response = await fetch(entry.tarball);
    if (!response.ok) {
        throw new Error(`downloading ${entry.tarball}: HTTP ${response.status}`);
    }
    const data = Buffer.from(await response.arrayBuffer());
    const actual = crypto.createHash('sha256').update(data).digest('hex');
    if (actual !== expected) {
        throw new Error(`checksum mismatch for ${entry.tarball}: got ${actual}, expected ${expected}`);
    }
    fs.mkdirSync(ZIG_DIR, {recursive: true});
    const archive = path.join(ZIG_DIR, path.basename(new URL(entry.tarball).pathname));
    fs.writeFileSync(archive, data);
    // tar is part of Windows 10+ (bsdtar, also reads .zip; called by its full path because Git Bash's GNU tar comes
    // first on the PATH there and can't read zips), Linux and macOS
    const tar = process.platform === 'win32' ?
        path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe') : 'tar';
    const extracted = childProcess.spawnSync(tar, ['-xf', path.basename(archive)], {cwd: ZIG_DIR, stdio: 'inherit'});
    fs.rmSync(archive);
    if (extracted.status !== 0 || !fs.existsSync(exe)) {
        throw new Error('unpacking Zig failed');
    }
    return exe;
}

function compile(zig, compileArgs) {
    return new Promise((resolve, reject) => {
        const child = childProcess.spawn(zig, ['cc', ...compileArgs], {stdio: ['ignore', 'inherit', 'pipe']});
        let errors = '';
        child.stderr.on('data', (d) => errors += d);
        child.on('error', reject);
        child.on('close', (code) => code === 0 ? resolve() : reject(new Error(errors || `zig cc exited with ${code}`)));
    });
}

async function build(list) {
    const zig = await findZig();
    console.log(`Building the preview engine with ${zig === 'zig' ? 'zig' : path.relative(REPO, zig)} ...`);
    fs.mkdirSync(BUILD_DIR, {recursive: true});
    fs.mkdirSync(path.dirname(OUT), {recursive: true});
    const flags = ['-target', 'wasm32-wasi', '-std=gnu11', '-O2', '-w', ...list.defines, ...list.includes];
    const objects = list.sources.map((src) => path.join(BUILD_DIR, path.relative(REPO, src).replace(/[\\/:. ]/g, '_') + '.o'));
    // A few compilers at a time
    let next = 0;
    const worker = async () => {
        while (next < list.sources.length) {
            const i = next++;
            await compile(zig, [...flags, '-c', list.sources[i], '-o', objects[i]]);
        }
    };
    await Promise.all(Array.from({length: Math.max(1, Math.min(8, os.cpus().length))}, worker));
    await compile(zig, [
        '-target', 'wasm32-wasi', ...objects, '-mexec-model=reactor', '-Wl,--no-entry', '-Wl,--strip-debug',
        ...EXPORTS.map((e) => `-Wl,--export=${e}`), '-lm', '-o', OUT,
    ]);
    console.log(`Built ${path.relative(REPO, OUT)} (${fs.statSync(OUT).size} bytes)`);
}

(async () => {
    if (!fs.existsSync(path.join(UD3, 'common', 'ud3core', 'SignalGenerator.c'))) {
        const message = `UD3 firmware sources not found in ${UD3} (clone the UD3 repository there, or pass --ud3 <path>)`;
        if (ifNeeded) {
            if (!fs.existsSync(OUT)) {
                console.log(`PC preview engine not built: ${message}`);
            }
            return;
        }
        throw new Error(message);
    }
    const list = readSourceList();
    if (ifNeeded && fs.existsSync(OUT) && fs.statSync(OUT).mtimeMs >= newestSourceTime(list)) {
        return;
    }
    await build(list);
})().catch((e) => {
    console.error(`Building the PC preview engine failed: ${e.message}`);
    if (fs.existsSync(OUT)) {
        console.error('The previous build is kept.');
    }
    // "npm start" carries on without the preview
    process.exitCode = ifNeeded ? 0 : 1;
});
