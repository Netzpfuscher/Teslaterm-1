import {CoilID} from "./constants";

/*
 * Version info of the UD3s and the update checks (main/updates/UpdateCheck.ts, render/updates/).
 *
 * Newer UD3 firmware reports its version as features (fw_version, fw_build, fw_commit, fw_ahead, fw_dirty, hw_target,
 * hw_rev, hw_chip). Teslaterm compares it with the newest release of the UD3 firmware on GitHub and its own version
 * with the newest Teslaterm release. Nothing is downloaded or installed without the user asking for it.
 */

export interface RepoName {
    owner: string;
    repo: string;
}

// Where the releases are looked up. Both can be replaced in tt-ui-config.json ("updates": {"firmwareRepo":
// "owner/name", "appRepo": "owner/name"})
export const FIRMWARE_REPO: RepoName = {owner: 'Netzpfuscher', repo: 'UD3'};
export const APP_REPO: RepoName = {owner: 'TMaxElectronics', repo: 'Teslaterm-1'};
// Firmware of Fibernet, the UD3's network interface ("fibernetRepo" in tt-ui-config.json replaces it)
export const FIBERNET_REPO: RepoName = {owner: 'TMaxElectronics', repo: 'UD3-Fibernet-Firmware'};
// The file of a Fibernet release that the firmware update window installs, and the list of the release's files
// with their sizes and checksums
export const FIBERNET_ASSET = 'UD3-Fibernet.hex';
export const RELEASE_MANIFEST = 'manifest.json';

export const FEATURE_FW_VERSION = 'fw_version';
export const FEATURE_FW_BUILD = 'fw_build';
export const FEATURE_FW_COMMIT = 'fw_commit';
export const FEATURE_FW_AHEAD = 'fw_ahead';
export const FEATURE_FW_DIRTY = 'fw_dirty';
export const FEATURE_HW_TARGET = 'hw_target';
export const FEATURE_HW_REV = 'hw_rev';
export const FEATURE_HW_CHIP = 'hw_chip';
export const FEATURE_BUILD_TIME = 'build_time';

/** The boards a UD3 release has a firmware file for (UD3_TQFP.cyacd, UD3_QFN.cyacd) */
export type FirmwareTarget = 'TQFP' | 'QFN';
export const FIRMWARE_TARGETS: FirmwareTarget[] = ['TQFP', 'QFN'];

/** What a UD3 reports about its firmware and hardware. Everything is missing with firmware from before version info */
export interface CoilVersion {
    // The release this build is (fwBuild release) or is based on (custom)
    fwVersion?: string;
    fwBuild?: 'release' | 'custom';
    fwCommit?: string;
    // Commits after the release it is based on
    fwAhead?: number;
    // Built from changed files
    fwDirty?: boolean;
    // TQFP, QFN or SIM (the simulator)
    hwTarget?: string;
    hwRev?: string;
    hwChip?: string;
    // When the firmware was built (all firmware versions report this)
    buildTime?: string;
}

export interface CoilVersionState {
    coil: CoilID;
    name: string;
    // For remembering choices about this UD3: its unique ID, or "name:<UD3 name>" where it reports none
    key: string;
    uid?: string;
    connected: boolean;
    // A simulated UD3 (connection type, or hw_target SIM): never part of a notice
    simulated: boolean;
    version: CoilVersion;
}

/**
 * The Fibernet (network interface) of a coil of the session and what it reports about its own firmware in its answer
 * to the UD3 search (FwVersion, FwBuild, FwCommit, FwAhead, FwDirty, HwTarget, BuildTime; main/connection/
 * FibernetLink.ts). Older Fibernet firmware reports none of them.
 */
export interface FibernetVersionState {
    coil: CoilID;
    // The coil's name (the UD3's, or "Coil 2")
    name: string;
    address: string;
    // For remembering choices about this Fibernet: "sn:<serial number>", else "mac:<address>", else "ip:<address>"
    key: string;
    serial?: string;
    mac?: string;
    version: CoilVersion;
    // A made-up Fibernet on this computer (development): nothing is said about one that reports no version fields
    fake: boolean;
    // It sent at least one of the version fields
    reportsVersion: boolean;
}

export interface ReleaseAsset {
    name: string;
    sizeBytes: number;
    url: string;
}

export interface ReleaseInfo {
    // Without a leading "v"
    version: string;
    tag: string;
    // ISO time
    publishedAt: string;
    // The release notes as plain text (shortened)
    notes: string;
    // The release's page on github.com
    url: string;
    assets: ReleaseAsset[];
}

export type FirmwareNoticeKind =
    // A release build, and a newer release exists
    | 'update'
    // A custom build based on an older release than the newest one: for information only
    | 'newerBase'
    // Firmware from before version numbers
    | 'noVersion';

export interface FirmwareNoticeLine {
    coil: CoilID;
    key: string;
    name: string;
    kind: FirmwareNoticeKind;
    text: string;
}

export interface FirmwareNotice {
    // The release the lines are about
    version: string;
    lines: FirmwareNoticeLine[];
}

export interface RememberedUD3 {
    key: string;
    name: string;
}

/** What tt-ui-config.json keeps for the update checks ("updates") */
export interface UpdateMemory {
    // Online checks (github.com) on or off; on unless switched off
    enabled?: boolean;
    // Releases the user doesn't want to hear about, on any UD3 / for Teslaterm
    skippedFirmware?: string[];
    skippedApp?: string[];
    // UD3s set to "Not for this UD3"
    dismissedUD3?: RememberedUD3[];
    // UD3s without version info that were told about once
    noVersionShown?: RememberedUD3[];
    // Time (ms since 1970) of the last successful check and of the last try
    lastCheck?: number;
    lastAttempt?: number;
    firmwareLatest?: ReleaseInfo;
    appLatest?: ReleaseInfo;
    // "owner/name", replacing FIRMWARE_REPO / APP_REPO
    firmwareRepo?: string;
    appRepo?: string;
    // What each UD3 reported at its last connect, by the address it was connected at (firmware update window)
    lastSeen?: {[address: string]: LastSeenUD3};
    // The same for Fibernet's firmware, kept apart from the UD3's choices
    skippedFibernet?: string[];
    dismissedFibernet?: RememberedUD3[];
    fibernetNoVersionShown?: RememberedUD3[];
    fibernetLatest?: ReleaseInfo;
    fibernetRepo?: string;
}

export interface LastSeenUD3 {
    name: string;
    key: string;
    version: CoilVersion;
    // ISO time
    seenAt: string;
}

export interface FirmwareDownloadState {
    phase: 'idle' | 'busy' | 'done' | 'error';
    text?: string;
}

/** Everything the window shows about versions and updates */
export interface UpdateState {
    enabled: boolean;
    checking: boolean;
    // Time of the last successful check
    lastCheck?: number;
    // Why the last check didn't work, in words (only shown where the user asked for a check)
    lastError?: string;
    appVersion: string;
    firmwareRepo: string;
    appRepo: string;
    firmwareLatest?: ReleaseInfo;
    appLatest?: ReleaseInfo;
    // A newer Teslaterm release that isn't skipped and wasn't closed with "Later" since Teslaterm started
    appNotice?: ReleaseInfo;
    // The coils of the session and what they report
    coils: CoilVersionState[];
    // UD3s with something pending; undefined until the session's coils are connected, and once it was answered
    firmwareNotice?: FirmwareNotice;
    skippedFirmware: string[];
    skippedApp: string[];
    dismissedUD3: RememberedUD3[];
    noVersionShown: RememberedUD3[];
    lastSeen: {[address: string]: LastSeenUD3};
    download: FirmwareDownloadState;
    // Fibernet's firmware: the same things once more
    fibernetRepo: string;
    fibernetLatest?: ReleaseInfo;
    fibernets: FibernetVersionState[];
    fibernetNotice?: FirmwareNotice;
    skippedFibernet: string[];
    dismissedFibernet: RememberedUD3[];
    fibernetNoVersionShown: RememberedUD3[];
    fibernetDownload: FirmwareDownloadState;
}

export type ForgetRequest =
    | {kind: 'firmwareVersion', value: string}
    | {kind: 'appVersion', value: string}
    | {kind: 'ud3', value: string}
    | {kind: 'noVersion', value: string}
    | {kind: 'fibernetVersion', value: string}
    | {kind: 'fibernet', value: string}
    | {kind: 'fibernetNoVersion', value: string};

// ---- Versions ----

/** "v3.0.1", "3.0.1", "2.1.0", "1.0" as numbers; undefined for anything else (branch names, "unknown", "3.1-rc1") */
export function parseVersion(text: string | undefined): number[] | undefined {
    const match = /^\s*v?(\d{1,6})(?:\.(\d{1,6}))?(?:\.(\d{1,6}))?(?:\.(\d{1,6}))?\s*$/i.exec(text ?? '');
    if (!match) {
        return undefined;
    }
    return match.slice(1).map((part) => part === undefined ? 0 : Number.parseInt(part, 10));
}

/** < 0: a is older than b; 0: the same; > 0: newer. undefined if one of them isn't a version */
export function compareVersions(a: string | undefined, b: string | undefined): number | undefined {
    const left = parseVersion(a);
    const right = parseVersion(b);
    if (!left || !right) {
        return undefined;
    }
    for (let i = 0; i < left.length; ++i) {
        if (left[i] !== right[i]) {
            return left[i] < right[i] ? -1 : 1;
        }
    }
    return 0;
}

/** "v3.0.1" -> "3.0.1" (only for tags that are versions) */
export function cleanVersion(text: string | undefined): string | undefined {
    return parseVersion(text) ? text.trim().replace(/^v/i, '') : undefined;
}

export function isNewer(candidate: string | undefined, than: string | undefined): boolean {
    return (compareVersions(candidate, than) ?? 0) > 0;
}

export function parseRepo(text: string | undefined, fallback: RepoName): RepoName {
    const match = /^\s*([A-Za-z0-9][A-Za-z0-9-]{0,38})\/([A-Za-z0-9._-]{1,100})\s*$/.exec(text ?? '');
    return match ? {owner: match[1], repo: match[2]} : fallback;
}

export function repoText(repo: RepoName) {
    return `${repo.owner}/${repo.repo}`;
}

// ---- What a UD3 reports ----

function known(value: string | undefined): string | undefined {
    const trimmed = (value ?? '').trim();
    return trimmed === '' || trimmed.toLowerCase() === 'unknown' ? undefined : trimmed;
}

export function versionFromFeatures(get: (feature: string) => string | undefined): CoilVersion {
    const result: CoilVersion = {};
    const fwVersion = cleanVersion(known(get(FEATURE_FW_VERSION)));
    if (fwVersion) {
        result.fwVersion = fwVersion;
        // Anything that doesn't say "release" is somebody's own build
        result.fwBuild = known(get(FEATURE_FW_BUILD)) === 'release' ? 'release' : 'custom';
        result.fwCommit = known(get(FEATURE_FW_COMMIT));
        const ahead = Number.parseInt(known(get(FEATURE_FW_AHEAD)) ?? '', 10);
        if (Number.isFinite(ahead) && ahead >= 0) {
            result.fwAhead = ahead;
        }
        const dirty = known(get(FEATURE_FW_DIRTY));
        if (dirty !== undefined) {
            result.fwDirty = dirty === '1';
        }
    }
    result.hwTarget = known(get(FEATURE_HW_TARGET))?.toUpperCase();
    result.hwRev = known(get(FEATURE_HW_REV));
    result.hwChip = known(get(FEATURE_HW_CHIP));
    // "Dec 13 2026;14:02:11"
    result.buildTime = known(get(FEATURE_BUILD_TIME))?.replace(';', ' ');
    for (const key of Object.keys(result) as Array<keyof CoilVersion>) {
        if (result[key] === undefined) {
            delete result[key];
        }
    }
    return result;
}

// The Fibernet's names for the same things, in its answer to the UD3 search
const FIBERNET_FIELDS: {[feature: string]: string} = {
    [FEATURE_BUILD_TIME]: 'BuildTime',
    [FEATURE_FW_AHEAD]: 'FwAhead',
    [FEATURE_FW_BUILD]: 'FwBuild',
    [FEATURE_FW_COMMIT]: 'FwCommit',
    [FEATURE_FW_DIRTY]: 'FwDirty',
    [FEATURE_FW_VERSION]: 'FwVersion',
    [FEATURE_HW_TARGET]: 'HwTarget',
};

/** What a Fibernet says about its firmware in its answer to the UD3 search; empty for older firmware */
export function fibernetVersionFromFields(fields: Map<string, string>): CoilVersion {
    return versionFromFeatures((feature) => {
        const field = FIBERNET_FIELDS[feature];
        return field ? fields.get(field) : undefined;
    });
}

export function reportsFibernetVersion(fields: Map<string, string>): boolean {
    return Object.values(FIBERNET_FIELDS).some((field) => fields.has(field));
}

/** "Fibernet firmware 0.9.0" / "Custom Fibernet firmware, based on 0.8 (+65 changes, modified)" / "... from before" */
export function describeFibernetFirmware(version: CoilVersion): string {
    const text = describeFirmware(version);
    return text.startsWith('Custom firmware') ? text.replace('Custom firmware', 'Custom Fibernet firmware') :
        text.replace('Firmware', 'Fibernet firmware');
}

export function isSimulatedVersion(version: CoilVersion) {
    return version.hwTarget === 'SIM';
}

/** "Firmware 3.1.0" / "Custom firmware, based on 3.0.1 (+119 changes, modified)" / "Firmware from before ..." */
export function describeFirmware(version: CoilVersion): string {
    if (!version.fwVersion) {
        return 'Firmware from before version numbers' + (version.buildTime ? ` (built ${version.buildTime})` : '');
    }
    if (version.fwBuild === 'release') {
        return `Firmware ${version.fwVersion}`;
    }
    const details: string[] = [];
    if (version.fwAhead !== undefined && version.fwAhead > 0) {
        details.push(`+${version.fwAhead} ${version.fwAhead === 1 ? 'change' : 'changes'}`);
    }
    if (version.fwDirty) {
        details.push('modified');
    }
    return `Custom firmware, based on ${version.fwVersion}` + (details.length > 0 ? ` (${details.join(', ')})` : '');
}

/** "Hardware: TQFP board, revision 2, chip CY8C5868AXI-LP032" */
export function describeHardware(version: CoilVersion): string {
    if (version.hwTarget === 'SIM') {
        return 'Hardware: simulator';
    }
    const parts: string[] = [];
    if (version.hwTarget) {
        parts.push(`${version.hwTarget} board`);
    }
    if (version.hwRev) {
        parts.push(`revision ${version.hwRev}`);
    }
    if (version.hwChip) {
        parts.push(`chip ${version.hwChip}`);
    }
    return parts.length > 0 ? `Hardware: ${parts.join(', ')}` : 'Hardware: not reported by this firmware';
}

/** "Chip PIC32MX270F256B · serial number 1a2b3c4d · MAC de:ad:be:ef:00:01" */
export function describeFibernetHardware(fibernet: FibernetVersionState): string {
    const parts: string[] = [];
    if (fibernet.version.hwTarget) {
        parts.push(`chip ${fibernet.version.hwTarget}`);
    }
    if (fibernet.serial) {
        parts.push(`serial number ${fibernet.serial}`);
    }
    if (fibernet.mac) {
        parts.push(`MAC ${fibernet.mac}`);
    }
    const text = parts.join(' · ');
    return text.charAt(0).toUpperCase() + text.slice(1);
}

export function firmwareTargetOf(version: CoilVersion | undefined): FirmwareTarget | undefined {
    return FIRMWARE_TARGETS.find((target) => target === version?.hwTarget);
}

export function firmwareAssetName(target: FirmwareTarget) {
    return `UD3_${target}.cyacd`;
}

// ---- The notice ----

export interface NoticeRules {
    enabled: boolean;
    latest?: string;
    skippedFirmware: string[];
    dismissedKeys: string[];
    noVersionShownKeys: string[];
}

/**
 * What there is to say about the Fibernet of one coil, if anything: the UD3's rules with the Fibernet's choices.
 * A made-up Fibernet (development) that reports no version fields is never mentioned.
 */
export function fibernetNoticeLine(fibernet: FibernetVersionState, rules: NoticeRules): FirmwareNoticeLine | undefined {
    if (fibernet.fake && !fibernet.reportsVersion) {
        return undefined;
    }
    return firmwareNoticeLine({
        coil: fibernet.coil, connected: true, key: fibernet.key, name: fibernet.name, simulated: false,
        version: fibernet.version,
    }, rules, true);
}

/** What there is to say about one UD3 (or, with fibernet, about the Fibernet of one coil), if anything */
export function firmwareNoticeLine(
    coil: CoilVersionState, rules: NoticeRules, fibernet: boolean = false,
): FirmwareNoticeLine | undefined {
    const latest = cleanVersion(rules.latest);
    if (!rules.enabled || !latest || !coil.connected || coil.simulated || isSimulatedVersion(coil.version)) {
        return undefined;
    }
    if (rules.skippedFirmware.includes(latest) || rules.dismissedKeys.includes(coil.key)) {
        return undefined;
    }
    const make = (kind: FirmwareNoticeKind, text: string): FirmwareNoticeLine =>
        ({coil: coil.coil, key: coil.key, kind, name: coil.name, text});
    const version = coil.version;
    if (!version.fwVersion) {
        if (rules.noVersionShownKeys.includes(coil.key)) {
            return undefined;
        }
        return make('noVersion', fibernet ?
            `The Fibernet of ${coil.name} runs firmware from before version numbers; the current release is ${latest}` :
            `${coil.name} runs firmware from before version numbers; the current release is ${latest}`);
    }
    if (!isNewer(latest, version.fwVersion)) {
        return undefined;
    }
    const who = fibernet ? `Fibernet of ${coil.name}` : coil.name;
    if (version.fwBuild === 'release') {
        return make('update', `${who}: firmware ${version.fwVersion}, ${latest} is available`);
    }
    return make('newerBase',
        `${who}: custom firmware based on ${version.fwVersion}; a newer release ${latest} exists`);
}

export function firmwareNoticeLines(coils: CoilVersionState[], rules: NoticeRules): FirmwareNoticeLine[] {
    return coils.map((coil) => firmwareNoticeLine(coil, rules)).filter((line): line is FirmwareNoticeLine => !!line);
}

/** The newest release that is a version, from GitHub's release list (drafts and prereleases are left out) */
export function pickLatestRelease(list: unknown): ReleaseInfo | undefined {
    if (!Array.isArray(list)) {
        return undefined;
    }
    let best: ReleaseInfo | undefined;
    for (const entry of list) {
        if (!entry || typeof entry !== 'object' || entry.draft || entry.prerelease) {
            continue;
        }
        const version = cleanVersion(typeof entry.tag_name === 'string' ? entry.tag_name : undefined);
        if (!version || (best && !isNewer(version, best.version))) {
            continue;
        }
        const assets: ReleaseAsset[] = [];
        for (const asset of Array.isArray(entry.assets) ? entry.assets : []) {
            if (asset && typeof asset.name === 'string' && typeof asset.browser_download_url === 'string') {
                assets.push({
                    name: asset.name.slice(0, 200),
                    sizeBytes: Number(asset.size) || 0,
                    url: asset.browser_download_url.slice(0, 500),
                });
            }
        }
        best = {
            assets: assets.slice(0, 40),
            notes: String(entry.body ?? '').replace(/\r\n?/g, '\n').slice(0, 4000),
            publishedAt: String(entry.published_at ?? entry.created_at ?? '').slice(0, 40),
            tag: entry.tag_name.slice(0, 60),
            url: String(entry.html_url ?? '').slice(0, 500),
            version,
        };
    }
    return best;
}
