import {spawn} from "child_process";
import {app} from "electron";
import fs from "fs";
import path from "path";
import {SimBuildState} from "../../../common/SimProgram";
import {ipcs} from "../../ipc/IPCProvider";
import {getSimSourceFolder, setSimSourceFolder} from "../../UIConfigHandler";

/*
 * Teslaterm's own UD3 simulator ("Simulated Coil" with the simulator "Built by Teslaterm"): built from the UD3
 * firmware source when it is missing, so nobody has to build and choose it by hand. The source folder is copied into
 * a folder of Teslaterm's own (~/.cache/teslaterm/ud3sim, on Windows inside WSL's default distribution: the simulator
 * is a POSIX program) and built there with make; the source folder itself is only read. Building again copies what
 * changed and compiles only that.
 *
 * The source is a UD3 clone on this PC: next to the Teslaterm folder (../UD3, where the PC preview's build looks too,
 * see ud3synth/build.js) or the folder the user chose.
 */

const BUILD_FOLDER = '~/.cache/teslaterm/ud3sim';
const PROGRAM = BUILD_FOLDER + '/src/simulator/build/ud3sim';
const IS_WINDOWS = process.platform === 'win32';

/*
 * $1: the source folder ($2 = win: a Windows path), $3: "check" only says whether the simulator is built.
 * Lines starting with UD3SIM_ are for Teslaterm, everything else is the tools' output.
 */
const BUILD_SCRIPT = [
    'src="$1"; kind="$2"; mode="$3"',
    `dir="$HOME/${BUILD_FOLDER.substring(2)}"; dst="$dir/src"; prog="$dst/simulator/build/ud3sim"`,
    'if [ "$mode" = check ]; then',
    '  if [ -x "$prog" ]; then echo "UD3SIM_BUILT=yes"; else echo "UD3SIM_BUILT=no"; fi',
    '  exit 0',
    'fi',
    'if [ "$kind" = win ]; then src="$(wslpath -u "$src")"; fi',
    'missing=""',
    'for tool in make gcc tar; do command -v "$tool" >/dev/null 2>&1 || missing="$missing $tool"; done',
    'if [ -n "$missing" ]; then echo "UD3SIM_NEEDS=$missing"; exit 3; fi',
    'if [ ! -f "$src/simulator/Makefile" ]; then echo "UD3SIM_NOSOURCE=$src"; exit 4; fi',
    'mkdir -p "$dst" || exit 5',
    'echo "UD3SIM_STEP=copy"',
    // The PSoC projects and git history aren't needed; what is excluded is never deleted in the copy (the build)
    'if command -v rsync >/dev/null 2>&1; then',
    '  rsync -a --delete --exclude .git --exclude "*.cydsn" --exclude "*.cylib" --exclude common/binary ' +
    '--exclude simulator/build --exclude "simulator/*.data" --exclude simulator/eeprom.txt "$src/" "$dst/" || exit 5',
    'else',
    '  (cd "$src" && tar cf - --exclude=./.git --exclude="*.cydsn" --exclude="*.cylib" --exclude=./common/binary ' +
    '--exclude=./simulator/build .) | (cd "$dst" && tar xf -) || exit 5',
    'fi',
    'echo "UD3SIM_STEP=compile"',
    'make -C "$dst/simulator" -j"$(nproc)" 2>&1 || exit 6',
    'if [ ! -x "$prog" ]; then exit 6; fi',
    'echo "UD3SIM_DONE=$prog"',
].join('\n');

/** The program Teslaterm builds, as a path for Simulator.ts (in WSL's default distribution on Windows) */
export function autoSimProgram() {
    return PROGRAM;
}

let state: SimBuildState = {built: undefined, source: ''};
let running: Promise<void> | undefined;
let checked: Promise<void> | undefined;

// Told what a running build is doing (coils that wait for it)
const progressListeners = new Set<(text: string) => void>();

function setState(patch: Partial<SimBuildState>) {
    state = {...state, ...patch};
    if (patch.building) {
        progressListeners.forEach((listener) => listener(patch.building));
    }
    ipcs?.connectionUI?.sendSimBuildState(state);
}

function isUD3Source(folder: string) {
    return fs.existsSync(path.join(folder, 'simulator', 'Makefile'));
}

/** The UD3 firmware source to build from: the chosen folder, else a UD3 clone next to (or in) the Teslaterm folder */
function findSource(): {source: string, sourceProblem?: string} {
    const chosen = getSimSourceFolder();
    const appFolder = app.getAppPath();
    const candidates = [chosen, path.join(appFolder, '..', 'UD3'), path.join(appFolder, 'UD3')].filter((f) => f);
    const source = candidates.find(isUD3Source);
    if (!source) {
        return {
            source: '',
            sourceProblem: 'Teslaterm needs the UD3 firmware source to build the simulator: choose the folder of ' +
                'your UD3 clone (the one with the folders "common" and "simulator") with "Source folder…".',
        };
    }
    if (!fs.existsSync(path.join(source, 'simulator', 'sim_config.h'))) {
        return {
            source: path.resolve(source),
            sourceProblem: 'This UD3 firmware source is older than this Teslaterm needs: its simulator can\'t be ' +
                'started by Teslaterm yet (no sim_config.h). Update the source or choose a newer one.',
        };
    }
    return {source: path.resolve(source)};
}

function runScript(args: string[], onLine: (line: string) => void): Promise<number> {
    const bashArgs = ['-c', BUILD_SCRIPT, 'teslaterm-ud3sim-build', ...args];
    const child = IS_WINDOWS ?
        spawn('wsl.exe', ['-e', 'bash', ...bashArgs], {windowsHide: true}) :
        spawn('bash', bashArgs);
    return new Promise<number>((resolve, reject) => {
        const read = (stream: NodeJS.ReadableStream) => {
            let rest = '';
            stream.setEncoding('utf8');
            stream.on('data', (chunk: string) => {
                // wsl.exe's own messages are UTF-16
                const lines = (rest + chunk.replace(/\0/g, '')).split(/\r?\n/);
                rest = lines.pop();
                lines.forEach(onLine);
            });
            stream.on('end', () => rest && onLine(rest));
        };
        read(child.stdout);
        read(child.stderr);
        child.on('error', (err: NodeJS.ErrnoException) => reject(
            err.code === 'ENOENT' && IS_WINDOWS ?
                new Error('WSL was not found. On Windows the simulator runs in WSL (Windows Subsystem for Linux): ' +
                    'install it (in a terminal: wsl --install), then try again.') :
                new Error(`Could not start the build: ${err.message}`),
        ));
        child.on('close', (code) => resolve(code ?? -1));
    });
}

/** Looks whether the simulator is built already (once; a build knows the answer afterwards) */
function check(): Promise<void> {
    checked ??= (async () => {
        const found = findSource();
        setState({...found, sourceProblem: found.sourceProblem});
        let built = false;
        try {
            await runScript(['', IS_WINDOWS ? 'win' : 'posix', 'check'], (line) => {
                if (line.trim() === 'UD3SIM_BUILT=yes') {
                    built = true;
                }
            });
        } catch (e) {
            // No WSL: said when building
        }
        if (!running) {
            setState({built});
        }
    })();
    return checked;
}

async function build(): Promise<void> {
    const found = findSource();
    setState({...found, building: 'Starting…', error: undefined, sourceProblem: found.sourceProblem});
    if (found.sourceProblem) {
        throw new Error(found.sourceProblem);
    }
    const kept: string[] = [];
    let compiled = 0;
    let needs: string | undefined;
    let noSource: string | undefined;
    let done = false;
    const code = await runScript([found.source, IS_WINDOWS ? 'win' : 'posix', 'build'], (line) => {
        const [name, value] = line.trim().split('=', 2);
        if (name === 'UD3SIM_STEP') {
            setState({building: value === 'copy' ? 'Copying the firmware source…' : 'Compiling…'});
        } else if (name === 'UD3SIM_NEEDS') {
            needs = value.trim();
        } else if (name === 'UD3SIM_NOSOURCE') {
            noSource = value;
        } else if (name === 'UD3SIM_DONE') {
            done = true;
        } else if (/^(gcc|cc)\s.*\s-c\s/.test(line)) {
            compiled++;
            if (compiled % 5 === 0) {
                setState({building: `Compiling… (${compiled} files)`});
            }
        } else if (line.trim() && !/^(mkdir|gcc|cc|make(\[\d+\])?: (Entering|Leaving))\b/.test(line)) {
            kept.push(line);
        }
    });
    if (done) {
        return;
    }
    if (needs) {
        throw new Error(`Building the simulator needs ${needs.split(/\s+/).join(', ')}` +
            (IS_WINDOWS ? ' in WSL' : '') + ', which ' + (needs.includes(' ') ? 'are' : 'is') + ' not installed. ' +
            'On Ubuntu or Debian' + (IS_WINDOWS ? ' (the usual WSL system)' : '') + ' install them with: ' +
            'sudo apt install build-essential');
    }
    if (noSource) {
        throw new Error(`The UD3 firmware source was not found${IS_WINDOWS ? ' from WSL' : ''} (${noSource}).`);
    }
    const errors = kept.filter((line) => /\berror:/i.test(line));
    const shown = (errors.length > 0 ? errors.slice(0, 6) : kept.slice(-6)).join('\n');
    throw new Error((code === 5 ? 'Copying the UD3 firmware source failed.' :
        code === 6 ? 'The UD3 firmware source did not compile.' :
            `Building the simulator failed (exit code ${code}).` +
            (IS_WINDOWS ? ' Is a Linux system installed in WSL (wsl --install)?' : '')) +
        (shown ? '\n' + shown : ''));
}

/** Builds (or updates) Teslaterm's own simulator; one build at a time. Rejects with a message for the user */
export function buildSimulator(): Promise<void> {
    running ??= build().then(
        () => {
            running = undefined;
            setState({building: undefined, built: true, builtAt: new Date().toISOString(), error: undefined});
        },
        (e) => {
            running = undefined;
            const message = e instanceof Error ? e.message : String(e);
            // A source that can't be used is said by the state already
            const error = message === state.sourceProblem ? undefined : 'The last build failed. ' + message;
            setState({building: undefined, error});
            throw new Error('The simulator could not be built. ' + message);
        },
    );
    return running;
}

/**
 * For a connecting simulated coil: builds the simulator if it isn't built yet, telling onProgress what the build is
 * doing. true if it had to be built
 */
export async function ensureAutoSimulator(onProgress: (text: string) => void): Promise<boolean> {
    if (!running) {
        await check();
        if (state.built) {
            return false;
        }
    }
    progressListeners.add(onProgress);
    try {
        onProgress(state.building || 'Starting…');
        await buildSimulator();
    } finally {
        progressListeners.delete(onProgress);
    }
    return true;
}

/** For the connect screen */
export function requestSimBuildState() {
    if (!checked) {
        check();
    } else {
        if (!running) {
            const found = findSource();
            state = {...state, ...found, sourceProblem: found.sourceProblem};
        }
        ipcs?.connectionUI?.sendSimBuildState(state);
    }
}

export function chooseSimSource(folder: string) {
    if (!isUD3Source(folder)) {
        // The folder in use stays
        setState({error: `${folder} is not the UD3 firmware source: it has no folder "simulator" with a Makefile. ` +
            'Choose the top folder of the UD3 clone.'});
        return;
    }
    setSimSourceFolder(folder);
    const found = findSource();
    setState({...found, error: undefined, sourceProblem: found.sourceProblem});
}
