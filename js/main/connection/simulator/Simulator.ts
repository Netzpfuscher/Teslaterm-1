import {ChildProcessWithoutNullStreams, execFile, execFileSync, spawn} from "child_process";
import {app} from "electron";
import fs from "fs";
import os from "os";
import path from "path";
import {fixSimOptions} from "../../../common/ConnectionConfig";
import {CoilID, UD3ConnectionType} from "../../../common/constants";
import {SimConnectionOptions} from "../../../common/SingleConnectionOptions";
import {locateSimProgram} from "../../../common/SimProgram";
import {ToastSeverity} from "../../../common/IPCConstantsToRenderer";
import {ipcs} from "../../ipc/IPCProvider";
import {getCoilCache, setLastSimProgram} from "../../UIConfigHandler";
import {autoSimProgram, ensureAutoSimulator} from "./SimBuild";

/*
 * UD3 simulators started for the connection "Simulated Coil" (with or without a simulated Fibernet): the UD3 firmware
 * built for the PC (UD3/simulator; Teslaterm builds it itself if the coil doesn't name a program, see SimBuild.ts). It is POSIX only, so on Windows it runs in WSL. Each coil gets its own simulator
 * in a fresh working folder (its EEPROM files), on a UDP port the system picks (the simulator prints
 * "UD3SIM_PORT=<n>"); Teslaterm then connects to it like to a network UD3. A simulator keeps running while its coil
 * reconnects and is stopped when the coils are closed (back to the connect screen) or Teslaterm quits.
 *
 * Simulator options used (sim_config.h): --port 0, --no-pty (the pseudo terminal belongs to the user's own simulator),
 * --fibernet, --config FILE [--config-readonly].
 */

// The first start of WSL can take a while
const START_TIMEOUT_MS = 30_000;
// Lines of the simulator's output kept for error messages
const KEPT_LINES = 30;

/*
 * Runs in WSL (bash -c): a fresh working folder, the settings file's Windows path converted, then the simulator.
 * $1: program (Linux path, or a Windows path if $3 is "win"), $2: settings file (Windows path or empty), then the
 * simulator's arguments.
 */
const WSL_WRAPPER = [
    'prog="$1"; cfg="$2"; kind="$3"; shift 3',
    'if [ "$kind" = win ]; then prog="$(wslpath -u "$prog")"; fi',
    'prog="${prog/#\\~/$HOME}"',
    'dir="$(mktemp -d /tmp/teslaterm-ud3sim.XXXXXX)" && cd "$dir" || exit 1',
    'if [ -n "$cfg" ]; then set -- "$@" --config "$(wslpath -u "$cfg")"; fi',
    'echo "UD3SIM_IP=$(hostname -I | awk \'{print $1}\')"',
    'echo "UD3SIM_PID=$$"',
    'if [ ! -x "$prog" ]; then echo "UD3SIM_MISSING=$prog"; exit 127; fi',
    'exec "$prog" "$@"',
].join('\n');

export interface SimulatorAddress {
    address: string;
    port: number;
}

class SimulatorProcess {
    public readonly key: string;
    public readonly ready: Promise<SimulatorAddress>;
    private readonly child: ChildProcessWithoutNullStreams;
    private readonly wslDistro?: string;
    private readonly output: string[] = [];
    private linuxPID?: number;
    private exited = false;

    constructor(key: string, command: string, args: string[], cwd: string | undefined, wslDistro?: string) {
        this.key = key;
        this.wslDistro = wslDistro;
        this.child = spawn(command, args, {cwd, windowsHide: true});
        // stdin stays open: the simulator's console reads it
        let address = wslDistro === undefined ? '127.0.0.1' : undefined;
        this.ready = new Promise<SimulatorAddress>((resolve, reject) => {
            const timeout = setTimeout(() => {
                reject(new Error('The simulator did not report its UDP port. It may be older than this Teslaterm ' +
                    '(it needs the option --port): rebuild it.' + this.lastOutput()));
                this.stop();
            }, START_TIMEOUT_MS);
            const onLine = (line: string) => {
                this.keep(line);
                if (/^(Simulated Fibernet|Settings)/.test(line)) {
                    // Dropped packets and settings file messages, for the log
                    console.log('UD3 simulator: ' + line);
                }
                const [name, value] = line.trim().split('=', 2);
                if (name === 'UD3SIM_IP') {
                    address = value;
                } else if (name === 'UD3SIM_PID') {
                    this.linuxPID = Number.parseInt(value, 10);
                } else if (name === 'UD3SIM_MISSING') {
                    clearTimeout(timeout);
                    reject(new Error(`The simulator program ${value} was not found. Choose another one in the ` +
                        `coil's settings, or switch "Simulator" there to "Built by Teslaterm".`));
                } else if (name === 'UD3SIM_PORT' && address) {
                    clearTimeout(timeout);
                    resolve({address, port: Number.parseInt(value, 10)});
                }
            };
            readLines(this.child.stdout, onLine);
            readLines(this.child.stderr, (line) => this.keep(line));
            this.child.on('error', (err: NodeJS.ErrnoException) => {
                clearTimeout(timeout);
                this.exited = true;
                reject(err.code === 'ENOENT' && wslDistro !== undefined ?
                    new Error('WSL was not found. On Windows the UD3 simulator runs in WSL (Windows Subsystem for ' +
                        'Linux): install it and build the simulator there.') :
                    new Error(`Could not start the simulator: ${err.message}`));
            });
            this.child.on('exit', (code) => {
                clearTimeout(timeout);
                this.exited = true;
                reject(new Error(`The simulator stopped (exit code ${code}).` + this.lastOutput()));
            });
        });
        // Nobody waits once it is running
        this.ready.catch(() => undefined);
    }

    public get running() {
        return !this.exited;
    }

    /** wait: before Teslaterm quits (it would end before an asynchronous kill in WSL ran) */
    public stop(wait = false) {
        if (this.exited) {
            return;
        }
        if (this.wslDistro !== undefined && this.linuxPID) {
            // Ending wsl.exe doesn't reliably end the process inside WSL
            const args = [...distroArgs(this.wslDistro), '-e', 'kill', String(this.linuxPID)];
            if (wait) {
                try {
                    execFileSync('wsl.exe', args, {timeout: 5000, windowsHide: true});
                } catch (e) {
                    console.warn('Stopping the simulator', e);
                }
                this.child.kill();
            } else {
                execFile('wsl.exe', args, {windowsHide: true}, () => this.child.kill());
            }
        } else {
            this.child.kill();
        }
        this.exited = true;
    }

    private keep(line: string) {
        this.output.push(line);
        if (this.output.length > KEPT_LINES) {
            this.output.shift();
        }
    }

    private lastOutput() {
        const lines = this.output.filter((line) => line.trim() && !line.startsWith('UD3SIM_')).slice(-6);
        return lines.length > 0 ? '\nIts last output:\n' + lines.join('\n') : '';
    }
}

function readLines(stream: NodeJS.ReadableStream, onLine: (line: string) => void) {
    let rest = '';
    stream.setEncoding('utf8');
    stream.on('data', (chunk: string) => {
        const lines = (rest + chunk).split(/\r?\n/);
        rest = lines.pop();
        // The console uses terminal colours
        lines.forEach((line) => onLine(line.replace(/\x1b\[[0-9;]*[A-Za-z]/g, '')));
    });
}

function distroArgs(distro: string) {
    return distro ? ['-d', distro] : [];
}

const simulators = new Map<CoilID, SimulatorProcess>();

/** Folder for the settings files Teslaterm writes for simulators */
function simulatorFolder() {
    const folder = path.join(app.getPath('userData'), 'simulator');
    fs.mkdirSync(folder, {recursive: true});
    return folder;
}

/** The settings Teslaterm cached for a coil as a settings file (the format of the settings export) */
function writeCachedSettings(coilName: string): string {
    const cache = getCoilCache(coilName);
    if (!cache) {
        throw new Error(`Teslaterm has no settings of the coil "${coilName}" (they are kept from its last connect)`);
    }
    const settings: {[name: string]: string} = {};
    for (const [name, value] of cache.config) {
        settings[name] = value;
    }
    // Text settings aren't cached; the name is what the cache is kept under
    settings.ud_name = coilName;
    const file = path.join(simulatorFolder(), `cached-${coilName.replace(/[^\w.-]+/g, '_')}.json`);
    fs.writeFileSync(file, JSON.stringify(settings, null, 2));
    return file;
}

function start(key: string, options: SimConnectionOptions, fibernet: boolean): SimulatorProcess {
    const args = ['--port', '0', '--no-pty'];
    if (fibernet) {
        args.push('--fibernet');
    }
    let settingsFile = '';
    if (options.configSource === 'cached') {
        settingsFile = writeCachedSettings(options.cachedCoil.trim());
        args.push('--config-readonly');
    } else if (options.configSource === 'file') {
        settingsFile = options.configFile.trim();
        if (!options.writeBack) {
            args.push('--config-readonly');
        }
    }
    // Teslaterm's own build is in WSL's default distribution
    const location = options.ownProgram ?
        locateSimProgram(options.program, process.platform === 'win32', options.wslDistro) :
        locateSimProgram(autoSimProgram(), process.platform === 'win32');
    const program = location.path;
    if (location.wsl) {
        return new SimulatorProcess(key, 'wsl.exe', [
            ...distroArgs(location.distro), '-e', 'bash', '-c', WSL_WRAPPER, 'teslaterm-ud3sim',
            program, settingsFile, location.windowsPath ? 'win' : 'linux', ...args,
        ], undefined, location.distro);
    }
    if (settingsFile) {
        args.push('--config', settingsFile);
    }
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'teslaterm-ud3sim-'));
    return new SimulatorProcess(key, program.replace(/^~(?=\/|$)/, os.homedir()), args, cwd);
}

/**
 * The simulator for this coil, started if it isn't running with these options yet. Resolves once it listens.
 * Throws (with a message for the user) if it can't be started.
 */
export async function ensureSimulator(
    coil: CoilID, type: UD3ConnectionType.sim_min | UD3ConnectionType.sim_fibernet, savedOptions: SimConnectionOptions,
): Promise<SimulatorAddress> {
    // Options saved by an older Teslaterm name their program and keep it
    const options = fixSimOptions(savedOptions);
    const key = JSON.stringify([type, options]);
    let simulator = simulators.get(coil);
    if (!simulator || !simulator.running || simulator.key !== key) {
        simulator?.stop();
        if (!options.ownProgram) {
            // First use: build it. Several coils connecting at once wait for the same build
            // (said again with every step: the first one can come before the coil's screen is there)
            const built = await ensureAutoSimulator((progress) => ipcs.coilMisc(coil).openToast(
                'Simulated Coil',
                'Building the UD3 simulator from the firmware source (only needed the first time; the coil ' +
                `connects when it is done). ${progress}`,
                ToastSeverity.info, 'sim-build',
            ));
            if (built) {
                ipcs.coilMisc(coil).openToast(
                    'Simulated Coil', 'The UD3 simulator is built. Connecting…', ToastSeverity.info, 'sim-build',
                );
            }
        }
        simulator = start(key, options, type === UD3ConnectionType.sim_fibernet);
        simulators.set(coil, simulator);
    }
    const address = await simulator.ready;
    if (options.ownProgram) {
        // The next coil with a program of the user's own starts with one that works
        setLastSimProgram(options.program.trim());
    }
    return address;
}

/** wait: Teslaterm quits */
export function stopAllSimulators(wait = false) {
    simulators.forEach((simulator) => simulator.stop(wait));
    simulators.clear();
}
