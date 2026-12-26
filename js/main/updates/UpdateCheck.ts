import {app, shell} from "electron";
import * as fs from "fs";
import * as path from "path";
import {createHash} from "crypto";
import {describeTarget} from "../../common/ConnectionConfig";
import {CoilID, isSimulatorType} from "../../common/constants";
import {IPC_CONSTANTS_TO_MAIN} from "../../common/IPCConstantsToMain";
import {ConnectionStatus, IPC_CONSTANTS_TO_RENDERER} from "../../common/IPCConstantsToRenderer";
import {
    APP_REPO,
    cleanVersion,
    CoilVersion,
    CoilVersionState,
    FIBERNET_ASSET,
    FIBERNET_REPO,
    fibernetNoticeLine,
    FibernetVersionState,
    FIRMWARE_REPO,
    firmwareAssetName,
    FirmwareDownloadState,
    FirmwareNotice,
    firmwareNoticeLine,
    FirmwareTarget,
    FIRMWARE_TARGETS,
    ForgetRequest,
    isNewer,
    isSimulatedVersion,
    NoticeRules,
    parseRepo,
    RELEASE_MANIFEST,
    ReleaseInfo,
    RememberedUD3,
    repoText,
    UpdateState,
    versionFromFeatures,
} from "../../common/UpdateTypes";
import {parseCyacd} from "../connection/bootloader/bootloader";
import {prepareHexForFibernet} from "../connection/bootloader/FibernetFTP";
import {getFibernetVersions} from "../connection/FibernetLink";
import {getConnectionState, getCoils} from "../connection/connection";
import {
    isFirmwareUpdateBusy,
    useDownloadedFibernetFirmware,
    useDownloadedFirmware,
} from "../connection/firmware/FirmwareUpdater";
import {MainIPC} from "../ipc/IPCProvider";
import {getUIConfig, getUpdateMemory, setUpdateMemory} from "../UIConfigHandler";
import {downloadReleaseAsset, fetchLatestRelease, MAX_FIRMWARE_BYTES, UpdateRequestError} from "./GitHub";

/*
 * Update checks (common/UpdateTypes.ts has the rules and the texts).
 *
 * - Once a day at most (and when the user presses "Check now") the newest release of the UD3 firmware and of
 *   Teslaterm is looked up on GitHub; the result is kept in tt-ui-config.json. Offline, nothing happens.
 * - Once the coils of a session are connected, the UD3s with something pending are collected into one notice
 *   (render/updates/UpdateNotices.tsx). Nothing here flashes, disconnects or installs anything.
 * - The firmware update window can download the newest release's file for a board; it is checked and then used like a
 *   file chosen by hand.
 *
 * - The same for Fibernet, the network interface of network coils: it reports its own firmware version in its
 *   answer to the UD3 search (main/connection/FibernetLink.ts), its releases are in a repository of their own, and
 *   the choices made in its notice are kept apart from the UD3's. A repository without any release is normal.
 *
 * For tests: TT_UPDATE_API_BASE (see GitHub.ts) and TT_UPDATE_FAKE_COILS, a JSON file with what the session's coils
 * report instead of the real answers: [{"name": "...", "uid": "...", "features": {"fw_version": "3.0.1", ...}}, ...]
 * by position in the coil list.
 */

const DAY_MS = 24 * 60 * 60 * 1000;
// Not again right away after a failed try (offline, GitHub's limit of 60 requests per hour and internet connection)
const RETRY_MS = 60 * 60 * 1000;
// Between two "Check now"
const MANUAL_GAP_MS = 10_000;
// A coil's features and name have arrived this long after it connected
const SETTLE_MS = 3000;
// Coils that never connect don't hold the notice back longer than this
const SESSION_WAIT_MS = 30_000;
// A Fibernet is looked at this long after its first answer at the latest, even if its UD3 never connects (the
// notice then says "Coil 2" instead of the UD3's name)
const FIBERNET_WAIT_MS = 10_000;
// A Fibernet image is about 0.7 MB as .hex; the list of a release's files is tiny
const MAX_FIBERNET_BYTES = 4 * 1024 * 1024;
const MAX_MANIFEST_BYTES = 64 * 1024;

interface Session {
    start: number;
    connectedSince: Map<CoilID, number>;
    // What each coil reported last (kept while it is disconnected)
    versions: Map<CoilID, CoilVersionState>;
    // Coils the notice rules were applied to
    evaluated: Set<CoilID>;
    ready: boolean;
    notice?: FirmwareNotice;
    // Answered ("Later", "Ignore this version", or every UD3 set to "Not for this UD3")
    closed: boolean;
    // The same for the Fibernets (by their key)
    fibernets: FibernetVersionState[];
    fibernetEvaluated: Set<string>;
    fibernetNotice?: FirmwareNotice;
    fibernetClosed: boolean;
}

let send: (state: UpdateState) => void = () => {};
let session: Session | undefined;
let checking = false;
let lastError: string | undefined;
let lastManualCheck = 0;
let appLater = false;
let download: FirmwareDownloadState = {phase: 'idle'};
let fibernetDownload: FirmwareDownloadState = {phase: 'idle'};
let lastSent = '';

function firmwareRepo() {
    return parseRepo(getUpdateMemory().firmwareRepo, FIRMWARE_REPO);
}

function fibernetRepo() {
    return parseRepo(getUpdateMemory().fibernetRepo, FIBERNET_REPO);
}

function fibernetRules(): NoticeRules {
    const memory = getUpdateMemory();
    return {
        dismissedKeys: (memory.dismissedFibernet || []).map((entry) => entry.key),
        enabled: isEnabled(),
        latest: memory.fibernetLatest?.version,
        noVersionShownKeys: (memory.fibernetNoVersionShown || []).map((entry) => entry.key),
        skippedFirmware: memory.skippedFibernet || [],
    };
}

function appRepo() {
    return parseRepo(getUpdateMemory().appRepo, APP_REPO);
}

function isEnabled() {
    return getUpdateMemory().enabled !== false;
}

function rules(): NoticeRules {
    const memory = getUpdateMemory();
    return {
        dismissedKeys: (memory.dismissedUD3 || []).map((entry) => entry.key),
        enabled: isEnabled(),
        latest: memory.firmwareLatest?.version,
        noVersionShownKeys: (memory.noVersionShown || []).map((entry) => entry.key),
        skippedFirmware: memory.skippedFirmware || [],
    };
}

function buildState(): UpdateState {
    const memory = getUpdateMemory();
    const enabled = isEnabled();
    const appVersion = app.getVersion();
    const appLatest = memory.appLatest;
    const appPending = enabled && !appLater && appLatest && isNewer(appLatest.version, appVersion) &&
        !(memory.skippedApp || []).includes(appLatest.version);
    return {
        appLatest,
        appNotice: appPending ? appLatest : undefined,
        appRepo: repoText(appRepo()),
        appVersion,
        checking,
        coils: session ? [...session.versions.values()] : [],
        dismissedFibernet: memory.dismissedFibernet || [],
        dismissedUD3: memory.dismissedUD3 || [],
        download,
        fibernetDownload,
        fibernetLatest: memory.fibernetLatest,
        fibernetNoVersionShown: memory.fibernetNoVersionShown || [],
        fibernetNotice: enabled && session && !session.fibernetClosed && session.fibernetNotice?.lines.length ?
            session.fibernetNotice : undefined,
        fibernetRepo: repoText(fibernetRepo()),
        fibernets: session ? session.fibernets : [],
        enabled,
        firmwareLatest: memory.firmwareLatest,
        firmwareNotice: enabled && session?.ready && !session.closed && session.notice?.lines.length ?
            session.notice : undefined,
        firmwareRepo: repoText(firmwareRepo()),
        lastCheck: memory.lastCheck,
        lastError,
        lastSeen: memory.lastSeen || {},
        noVersionShown: memory.noVersionShown || [],
        skippedApp: memory.skippedApp || [],
        skippedFibernet: memory.skippedFibernet || [],
        skippedFirmware: memory.skippedFirmware || [],
    };
}

function sendState(force = false) {
    const state = buildState();
    const text = JSON.stringify(state);
    if (force || text !== lastSent) {
        lastSent = text;
        send(state);
    }
}

// ---- The online check ----

async function check(manual: boolean) {
    if (checking || !isEnabled()) {
        return;
    }
    const now = Date.now();
    const memory = getUpdateMemory();
    if (manual) {
        if (now - lastManualCheck < MANUAL_GAP_MS) {
            return;
        }
        lastManualCheck = now;
    } else {
        const fresh = memory.lastCheck !== undefined && now - memory.lastCheck < DAY_MS && now >= memory.lastCheck;
        const triedLately = memory.lastAttempt !== undefined && now - memory.lastAttempt < RETRY_MS &&
            now >= memory.lastAttempt;
        if (fresh || triedLately) {
            return;
        }
    }
    checking = true;
    lastError = undefined;
    setUpdateMemory({lastAttempt: now});
    sendState();
    try {
        // One after the other: three requests per check
        const firmwareLatest = await fetchLatestRelease(firmwareRepo());
        const appLatest = await fetchLatestRelease(appRepo());
        setUpdateMemory({appLatest, firmwareLatest, lastCheck: Date.now()});
        // The coils of a running session are looked at again with the new result
        if (session && !session.closed) {
            session.evaluated.clear();
            session.notice = undefined;
        }
        // Fibernet's releases last and on their own: a problem with that repository doesn't spoil the other two.
        // No release at all is normal (undefined): then there is simply nothing to compare with
        try {
            setUpdateMemory({fibernetLatest: await fetchLatestRelease(fibernetRepo())});
            if (session && !session.fibernetClosed) {
                session.fibernetEvaluated.clear();
                session.fibernetNotice = undefined;
            }
        } catch (e) {
            console.log('Fibernet release check failed:', e instanceof Error ? e.message : e);
            if (manual) {
                lastError = 'Fibernet firmware: ' +
                    (e instanceof UpdateRequestError ? e.message : 'the check did not work');
            }
        }
    } catch (e) {
        // Offline is normal: only the log, and the settings dialog if the user asked for the check there
        console.log('Update check failed:', e instanceof Error ? e.message : e);
        lastError = e instanceof UpdateRequestError ? e.message : 'The check did not work';
    } finally {
        checking = false;
        tick();
    }
}

// ---- The session's coils ----

interface FakeCoil {
    name?: string;
    uid?: string;
    features?: {[feature: string]: string};
}

let fakeCoils: FakeCoil[] | undefined;

function getFakeCoils(): FakeCoil[] {
    if (fakeCoils === undefined) {
        fakeCoils = [];
        const file = process.env.TT_UPDATE_FAKE_COILS;
        if (file) {
            try {
                const parsed = JSON.parse(fs.readFileSync(file, 'utf-8'));
                fakeCoils = Array.isArray(parsed) ? parsed : [];
            } catch (e) {
                console.warn('TT_UPDATE_FAKE_COILS could not be read:', e);
            }
        }
    }
    return fakeCoils;
}

function readCoil(coil: CoilID, previous: CoilVersionState | undefined): CoilVersionState {
    const state = getConnectionState(coil);
    const connection = state?.getActiveConnection();
    const connected = state?.getConnectionStatus() === ConnectionStatus.CONNECTED;
    const target = getUIConfig().syncedConfig.connectionList[coil];
    const fake = getFakeCoils()[coil];
    let version: CoilVersion = previous?.version ?? {};
    let name = previous?.name ?? `Coil ${coil + 1}`;
    let uid = previous?.uid;
    if (connection && connected) {
        version = versionFromFeatures((feature) => fake?.features ? fake.features[feature] :
            connection.getFeatureValue(feature));
        name = fake?.name || connection.getUDName() || name;
        uid = fake?.uid || connection.getUID();
    }
    return {
        coil,
        connected,
        key: uid || `name:${name}`,
        name,
        simulated: (!fake && !!target && isSimulatorType(target.type)) || isSimulatedVersion(version),
        uid,
        version,
    };
}

function rememberLastSeen(coil: CoilVersionState) {
    const target = getUIConfig().syncedConfig.connectionList[coil.coil];
    if (!target || coil.simulated) {
        return;
    }
    const address = describeTarget(target);
    const old = getUpdateMemory().lastSeen || {};
    const entry = {key: coil.key, name: coil.name, seenAt: new Date().toISOString(), version: coil.version};
    const before = old[address];
    if (before && before.key === entry.key && before.name === entry.name &&
        JSON.stringify(before.version) === JSON.stringify(entry.version)) {
        return;
    }
    const all = {...old, [address]: entry};
    // Addresses that were not used for a long time go first
    const kept = Object.entries(all).sort((a, b) => b[1].seenAt.localeCompare(a[1].seenAt)).slice(0, 60);
    setUpdateMemory({lastSeen: Object.fromEntries(kept)});
}

/** The Fibernets of the session's network coils, with the coil's name for the texts */
function readFibernets(coils: CoilID[]): FibernetVersionState[] {
    const result: FibernetVersionState[] = [];
    for (const fibernet of getFibernetVersions()) {
        if (!coils.includes(fibernet.coil)) {
            continue;
        }
        result.push({
            address: fibernet.address,
            coil: fibernet.coil,
            fake: fibernet.fake,
            key: fibernet.serial ? `sn:${fibernet.serial}` : fibernet.mac ? `mac:${fibernet.mac}` :
                `ip:${fibernet.address}`,
            mac: fibernet.mac,
            name: session?.versions.get(fibernet.coil)?.name ?? `Coil ${fibernet.coil + 1}`,
            reportsVersion: fibernet.reportsVersion,
            serial: fibernet.serial,
            version: fibernet.version,
        });
    }
    return result;
}

function evaluateFibernets(settled: CoilID[], now: number) {
    const latest = cleanVersion(getUpdateMemory().fibernetLatest?.version);
    if (!latest || checking) {
        return;
    }
    const since = new Map(getFibernetVersions().map((fibernet) => [fibernet.coil, fibernet.since]));
    for (const fibernet of session.fibernets) {
        // With the UD3's name if it comes; a Fibernet whose UD3 stays silent is not held back for long
        const due = settled.includes(fibernet.coil) || now - (since.get(fibernet.coil) ?? now) >= FIBERNET_WAIT_MS;
        if (!due || session.fibernetEvaluated.has(fibernet.key)) {
            continue;
        }
        session.fibernetEvaluated.add(fibernet.key);
        const line = fibernetNoticeLine(fibernet, fibernetRules());
        if (line && !session.fibernetClosed) {
            if (!session.fibernetNotice || session.fibernetNotice.version !== latest) {
                session.fibernetNotice = {lines: [], version: latest};
            }
            const others = session.fibernetNotice.lines.filter((old) => old.key !== line.key);
            session.fibernetNotice.lines = [...others, line];
        }
    }
}

function tick() {
    let coils: CoilID[] = [];
    try {
        // The firmware updater's coils are not a session
        coils = isFirmwareUpdateBusy() ? [] : [...getCoils()];
    } catch (e) {
        coils = [];
    }
    if (coils.length === 0) {
        session = undefined;
        sendState();
        return;
    }
    const now = Date.now();
    if (!session) {
        session = {
            closed: false, connectedSince: new Map(), evaluated: new Set(), fibernetClosed: false,
            fibernetEvaluated: new Set(), fibernets: [], ready: false, start: now, versions: new Map(),
        };
        // A Teslaterm that runs for days still checks once a day
        check(false).catch((e) => console.error('Update check', e));
    }
    const settled: CoilID[] = [];
    for (const coil of coils) {
        const info = readCoil(coil, session.versions.get(coil));
        session.versions.set(coil, info);
        if (info.connected) {
            if (!session.connectedSince.has(coil)) {
                session.connectedSince.set(coil, now);
            }
            if (now - session.connectedSince.get(coil) >= SETTLE_MS) {
                settled.push(coil);
            }
        } else {
            session.connectedSince.delete(coil);
        }
    }
    if (!session.ready) {
        session.ready = settled.length === coils.length ||
            (settled.length > 0 && now - session.start >= SESSION_WAIT_MS);
    }
    // For the firmware update window (also without any online check)
    settled.forEach((coil) => rememberLastSeen(session.versions.get(coil)));
    const latest = getUpdateMemory().firmwareLatest?.version;
    if (session.ready && latest && !checking) {
        for (const coil of settled) {
            if (session.evaluated.has(coil)) {
                continue;
            }
            session.evaluated.add(coil);
            const info = session.versions.get(coil);
            const line = firmwareNoticeLine(info, rules());
            if (line && !session.closed) {
                if (!session.notice || session.notice.version !== latest) {
                    session.notice = {lines: [], version: latest};
                }
                session.notice.lines = [...session.notice.lines.filter((old) => old.coil !== coil), line];
            }
        }
    }
    session.fibernets = readFibernets(coils);
    evaluateFibernets(settled, now);
    sendState();
}

// ---- Remembered choices ----

function addRemembered(list: RememberedUD3[] | undefined, entry: RememberedUD3): RememberedUD3[] {
    return [...(list || []).filter((old) => old.key !== entry.key), entry];
}

function closeNotice() {
    if (session) {
        session.closed = true;
        session.notice = undefined;
    }
}

function skipFirmware() {
    const version = session?.notice?.version;
    if (version) {
        const memory = getUpdateMemory();
        setUpdateMemory({skippedFirmware: [...new Set([...(memory.skippedFirmware || []), version])]});
        closeNotice();
    }
    sendState();
}

function dismissUD3(key: string) {
    const line = session?.notice?.lines.find((candidate) => candidate.key === key);
    if (line) {
        setUpdateMemory({dismissedUD3: addRemembered(getUpdateMemory().dismissedUD3, {key, name: line.name})});
        session.notice.lines = session.notice.lines.filter((candidate) => candidate.key !== key);
        if (session.notice.lines.length === 0) {
            closeNotice();
        }
    }
    sendState();
}

function firmwareNoticeShown() {
    const lines = session?.notice?.lines.filter((line) => line.kind === 'noVersion') || [];
    if (lines.length > 0) {
        let list = getUpdateMemory().noVersionShown;
        for (const line of lines) {
            list = addRemembered(list, {key: line.key, name: line.name});
        }
        setUpdateMemory({noVersionShown: list});
        sendState();
    }
}

function closeFibernetNotice() {
    if (session) {
        session.fibernetClosed = true;
        session.fibernetNotice = undefined;
    }
}

function skipFibernet() {
    const version = session?.fibernetNotice?.version;
    if (version) {
        const memory = getUpdateMemory();
        setUpdateMemory({skippedFibernet: [...new Set([...(memory.skippedFibernet || []), version])]});
        closeFibernetNotice();
    }
    sendState();
}

function dismissFibernet(key: string) {
    const line = session?.fibernetNotice?.lines.find((candidate) => candidate.key === key);
    if (line) {
        setUpdateMemory({
            dismissedFibernet: addRemembered(getUpdateMemory().dismissedFibernet, {key, name: line.name}),
        });
        session.fibernetNotice.lines = session.fibernetNotice.lines.filter((candidate) => candidate.key !== key);
        if (session.fibernetNotice.lines.length === 0) {
            closeFibernetNotice();
        }
    }
    sendState();
}

function fibernetNoticeShown() {
    const lines = session?.fibernetNotice?.lines.filter((line) => line.kind === 'noVersion') || [];
    if (lines.length > 0) {
        let list = getUpdateMemory().fibernetNoVersionShown;
        for (const line of lines) {
            list = addRemembered(list, {key: line.key, name: line.name});
        }
        setUpdateMemory({fibernetNoVersionShown: list});
        sendState();
    }
}

function forget(request: ForgetRequest) {
    const memory = getUpdateMemory();
    switch (request.kind) {
        case 'firmwareVersion':
            setUpdateMemory({skippedFirmware: (memory.skippedFirmware || []).filter((v) => v !== request.value)});
            break;
        case 'appVersion':
            setUpdateMemory({skippedApp: (memory.skippedApp || []).filter((v) => v !== request.value)});
            break;
        case 'ud3':
            setUpdateMemory({dismissedUD3: (memory.dismissedUD3 || []).filter((e) => e.key !== request.value)});
            break;
        case 'noVersion':
            setUpdateMemory({noVersionShown: (memory.noVersionShown || []).filter((e) => e.key !== request.value)});
            break;
        case 'fibernetVersion':
            setUpdateMemory({skippedFibernet: (memory.skippedFibernet || []).filter((v) => v !== request.value)});
            break;
        case 'fibernet':
            setUpdateMemory({
                dismissedFibernet: (memory.dismissedFibernet || []).filter((e) => e.key !== request.value),
            });
            break;
        case 'fibernetNoVersion':
            setUpdateMemory({
                fibernetNoVersionShown: (memory.fibernetNoVersionShown || []).filter((e) => e.key !== request.value),
            });
            break;
    }
    sendState();
}

function openAppRelease() {
    const release = getUpdateMemory().appLatest;
    const repo = appRepo();
    const prefix = `https://github.com/${repo.owner}/${repo.repo}/releases/`;
    // Only the release's own page on github.com is ever opened
    if (release && release.url.toLowerCase().startsWith(prefix.toLowerCase()) && !/[\s"'<>\\]/.test(release.url)) {
        shell.openExternal(release.url).catch((e) => console.error('Opening the release page', e));
    }
}

// ---- Firmware download ----

function downloadFolder() {
    return path.join(app.getPath('userData'), 'firmware-downloads');
}

async function downloadFirmware(target: FirmwareTarget) {
    if (download.phase === 'busy' || !FIRMWARE_TARGETS.includes(target)) {
        return;
    }
    const fail = (text: string) => {
        download = {phase: 'error', text};
        sendState();
    };
    if (isFirmwareUpdateBusy()) {
        fail('A firmware update is running');
        return;
    }
    if (!isEnabled()) {
        fail('Online checks are switched off (Updates and versions)');
        return;
    }
    download = {phase: 'busy', text: 'Looking up the newest release…'};
    sendState();
    try {
        // Always a fresh look: the file has to belong to what GitHub lists right now
        const repo = firmwareRepo();
        const release = await fetchLatestRelease(repo);
        if (!release) {
            throw new UpdateRequestError(`${repoText(repo)} has no release yet`);
        }
        setUpdateMemory({firmwareLatest: release});
        const assetName = firmwareAssetName(target);
        const asset = release.assets.find((candidate) => candidate.name === assetName);
        if (!asset) {
            throw new UpdateRequestError(`Release ${release.version} has no file for ${target} boards (${assetName})`);
        }
        download = {phase: 'busy', text: `Downloading ${assetName} of release ${release.version}…`};
        sendState();
        const data = await downloadReleaseAsset(asset, repo, MAX_FIRMWARE_BYTES);
        const bytes = [...data];
        try {
            // Chip-ID line and the checksum of every flash row
            parseCyacd(bytes);
        } catch (e) {
            throw new UpdateRequestError('The downloaded file is not a complete UD3 firmware file (' +
                (e instanceof Error ? e.message : String(e)) + '). It was not used.');
        }
        const folder = downloadFolder();
        await fs.promises.mkdir(folder, {recursive: true});
        const name = `UD3_${target}_${release.version}.cyacd`;
        const file = path.join(folder, name);
        await fs.promises.writeFile(file, data);
        useDownloadedFirmware({bytes, name, path: file}, {target, version: release.version});
        download = {phase: 'done', text: `Release ${release.version} for ${target} boards is chosen`};
    } catch (e) {
        console.log('Firmware download failed:', e instanceof Error ? e.message : e);
        download = {
            phase: 'error',
            text: e instanceof UpdateRequestError ? e.message : 'The download did not work. Nothing was changed.',
        };
    }
    sendState();
}

/**
 * The release's own list of its files (manifest.json, written by the release script): the size and SHA-256 of the
 * image. A release without the list, or a list without this file, is used unchecked (GitHub's size still has to
 * match); a list that names the file and disagrees with the download stops it.
 */
async function checkAgainstManifest(release: ReleaseInfo, repo: ReturnType<typeof fibernetRepo>, data: Buffer) {
    const asset = release.assets.find((candidate) => candidate.name === RELEASE_MANIFEST);
    if (!asset) {
        return false;
    }
    let manifest: any;
    try {
        manifest = JSON.parse((await downloadReleaseAsset(asset, repo, MAX_MANIFEST_BYTES)).toString('utf-8'));
    } catch (e) {
        if (e instanceof UpdateRequestError) {
            throw e;
        }
        throw new UpdateRequestError(`The release's file list (${RELEASE_MANIFEST}) could not be read. Nothing ` +
            'was used.');
    }
    // One file may be written as an object instead of a list (PowerShell)
    const listed = manifest?.assets ?? manifest?.files;
    const entries: any[] = Array.isArray(listed) ? listed : listed && typeof listed === 'object' ? [listed] : [];
    const entry = entries.find((candidate) => candidate && candidate.name === FIBERNET_ASSET);
    if (!entry) {
        return false;
    }
    if (Number.isFinite(Number(entry.size)) && Number(entry.size) !== data.length) {
        throw new UpdateRequestError(`${FIBERNET_ASSET} has ${data.length} bytes, but the release's file list says ` +
            `${entry.size}. It was not used.`);
    }
    if (typeof entry.sha256 !== 'string' || !/^[0-9a-f]{64}$/i.test(entry.sha256.trim())) {
        return false;
    }
    const actual = createHash('sha256').update(data).digest('hex');
    if (actual !== entry.sha256.trim().toLowerCase()) {
        throw new UpdateRequestError(`${FIBERNET_ASSET} does not match the checksum in the release's file list ` +
            '(the file is damaged or was replaced). It was not used.');
    }
    return true;
}

async function downloadFibernet() {
    if (fibernetDownload.phase === 'busy') {
        return;
    }
    const fail = (text: string) => {
        fibernetDownload = {phase: 'error', text};
        sendState();
    };
    if (isFirmwareUpdateBusy()) {
        fail('A firmware update is running');
        return;
    }
    if (!isEnabled()) {
        fail('Online checks are switched off (Updates and versions)');
        return;
    }
    fibernetDownload = {phase: 'busy', text: 'Looking up the newest Fibernet release…'};
    sendState();
    try {
        const repo = fibernetRepo();
        const release = await fetchLatestRelease(repo);
        setUpdateMemory({fibernetLatest: release});
        if (!release) {
            throw new UpdateRequestError('No Fibernet firmware release has been published yet ' +
                `(${repoText(repo)}). Choose a file yourself.`);
        }
        const asset = release.assets.find((candidate) => candidate.name === FIBERNET_ASSET);
        if (!asset) {
            throw new UpdateRequestError(`Release ${release.version} has no ${FIBERNET_ASSET}`);
        }
        fibernetDownload = {phase: 'busy', text: `Downloading ${FIBERNET_ASSET} of release ${release.version}…`};
        sendState();
        const data = await downloadReleaseAsset(asset, repo, MAX_FIBERNET_BYTES);
        const checked = await checkAgainstManifest(release, repo, data);
        const bytes = [...data];
        try {
            // Every line's checksum, and that it is an image Fibernet's own bootloader can install
            prepareHexForFibernet(bytes);
        } catch (e) {
            throw new UpdateRequestError('The downloaded file is not a Fibernet firmware image Teslaterm can install ' +
                `(${e instanceof Error ? e.message : String(e)}). It was not used.`);
        }
        const folder = downloadFolder();
        await fs.promises.mkdir(folder, {recursive: true});
        const name = `UD3-Fibernet_${release.version}.hex`;
        const file = path.join(folder, name);
        await fs.promises.writeFile(file, data);
        useDownloadedFibernetFirmware({bytes, name, path: file});
        fibernetDownload = {
            phase: 'done',
            text: `Fibernet release ${release.version} is chosen` +
                (checked ? ' (size and checksum match the release\'s file list)' : ''),
        };
    } catch (e) {
        console.log('Fibernet firmware download failed:', e instanceof Error ? e.message : e);
        fibernetDownload = {
            phase: 'error',
            text: e instanceof UpdateRequestError ? e.message : 'The download did not work. Nothing was changed.',
        };
    }
    sendState();
}

// ---- Setup ----

export function registerUpdateIPC(ipc: MainIPC) {
    const channels = IPC_CONSTANTS_TO_MAIN.updates;
    send = (state) => ipc.send(IPC_CONSTANTS_TO_RENDERER.updateState, state);
    const guarded = (what: string, run: () => Promise<void>) => run().catch((e) => console.error(what, e));
    ipc.on(channels.requestState, () => {
        // Asking again doesn't clear a finished download's message; a new window starts without it
        sendState(true);
    });
    ipc.on(channels.setEnabled, (on: boolean) => {
        setUpdateMemory({enabled: !!on});
        lastError = undefined;
        if (on) {
            guarded('Update check', () => check(false));
        }
        sendState();
    });
    ipc.on(channels.checkNow, () => guarded('Update check', () => check(true)));
    ipc.on(channels.firmwareNoticeShown, firmwareNoticeShown);
    ipc.on(channels.skipFirmware, skipFirmware);
    ipc.on(channels.dismissUD3, dismissUD3);
    ipc.on(channels.firmwareLater, () => {
        closeNotice();
        sendState();
    });
    ipc.on(channels.skipApp, () => {
        const memory = getUpdateMemory();
        if (memory.appLatest) {
            setUpdateMemory({skippedApp: [...new Set([...(memory.skippedApp || []), memory.appLatest.version])]});
        }
        sendState();
    });
    ipc.on(channels.appLater, () => {
        appLater = true;
        sendState();
    });
    ipc.on(channels.openAppRelease, openAppRelease);
    ipc.on(channels.forget, forget);
    ipc.on(channels.fibernetNoticeShown, fibernetNoticeShown);
    ipc.on(channels.skipFibernet, skipFibernet);
    ipc.on(channels.dismissFibernet, dismissFibernet);
    ipc.on(channels.fibernetLater, () => {
        closeFibernetNotice();
        sendState();
    });
    ipc.on(channels.downloadFibernet, () => guarded('Fibernet firmware download', downloadFibernet));
    ipc.on(channels.downloadFirmware, (target: FirmwareTarget) =>
        guarded('Firmware download', () => downloadFirmware(target)));
    setInterval(tick, 1000);
    // Once per start, a moment after the window is up (the cached result is used if it is less than a day old)
    setTimeout(() => guarded('Update check', () => check(false)), 4000);
}
