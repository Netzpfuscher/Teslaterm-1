import * as http from "http";
import * as https from "https";
import {pickLatestRelease, ReleaseAsset, ReleaseInfo, RepoName} from "../../common/UpdateTypes";

/*
 * The only place Teslaterm talks to the internet: GitHub's public release list of a repository, and release files.
 * Requests carry a fixed User-Agent and nothing about the user, the computer or the coils. Only https, only GitHub's
 * hosts, with size and time limits.
 *
 * For tests, TT_UPDATE_API_BASE can point the requests to a server on this computer (http://127.0.0.1:<port> or
 * http://localhost:<port>, nothing else is accepted): release lists come from <base>/repos/..., and release files may
 * then come from that server too.
 */

const API_HOST = 'https://api.github.com';
const USER_AGENT = 'Teslaterm-update-check';
const TIMEOUT_MS = 15_000;
const MAX_JSON_BYTES = 3 * 1024 * 1024;
const MAX_REDIRECTS = 3;
// A UD3 firmware file is about 0.3 MB
export const MAX_FIRMWARE_BYTES = 4 * 1024 * 1024;

// Where a release file may come from: the release's own address, and the storage GitHub redirects it to
const DOWNLOAD_HOSTS = [
    'github.com',
    'objects.githubusercontent.com',
    'release-assets.githubusercontent.com',
    'github-releases.githubusercontent.com',
];

export class UpdateRequestError extends Error {
    // For the user ("GitHub didn't answer"), without internals
    constructor(message: string, public readonly kind: 'offline' | 'limited' | 'other' = 'other') {
        super(message);
    }
}

function testBase(): URL | undefined {
    const text = process.env.TT_UPDATE_API_BASE;
    if (!text) {
        return undefined;
    }
    try {
        const url = new URL(text);
        const local = url.hostname === '127.0.0.1' || url.hostname === 'localhost';
        return local && url.protocol === 'http:' ? url : undefined;
    } catch (e) {
        return undefined;
    }
}

function isTestURL(url: URL) {
    const base = testBase();
    return !!base && url.protocol === 'http:' && url.host === base.host;
}

interface Response {
    status: number;
    headers: http.IncomingHttpHeaders;
    body: Buffer;
}

function requestOnce(url: URL, accept: string, maxBytes: number): Promise<Response> {
    return new Promise<Response>((resolve, reject) => {
        const module = url.protocol === 'http:' ? http : https;
        const request = module.get(url, {
            headers: {'Accept': accept, 'User-Agent': USER_AGENT},
            timeout: TIMEOUT_MS,
        }, (response) => {
            const status = response.statusCode ?? 0;
            const declared = Number(response.headers['content-length']);
            if (status === 200 && Number.isFinite(declared) && declared > maxBytes) {
                request.destroy();
                reject(new UpdateRequestError(`The file is larger than allowed (${declared} bytes, the limit is ` +
                    `${maxBytes})`));
                return;
            }
            const chunks: Buffer[] = [];
            let size = 0;
            response.on('data', (chunk: Buffer) => {
                size += chunk.length;
                if (size > maxBytes) {
                    request.destroy();
                    reject(new UpdateRequestError(`The file is larger than allowed (more than ${maxBytes} bytes)`));
                } else {
                    chunks.push(chunk);
                }
            });
            response.on('end', () => {
                const body = Buffer.concat(chunks);
                if (status === 200 && Number.isFinite(declared) && body.length !== declared) {
                    reject(new UpdateRequestError('The download was cut off. Try again.'));
                } else if (!response.complete) {
                    reject(new UpdateRequestError('The download was cut off. Try again.'));
                } else {
                    resolve({body, headers: response.headers, status});
                }
            });
            response.on('error', () => reject(new UpdateRequestError('The download was cut off. Try again.')));
        });
        request.on('timeout', () => {
            request.destroy();
            reject(new UpdateRequestError('GitHub did not answer in time', 'offline'));
        });
        request.on('error', (e: NodeJS.ErrnoException) => {
            reject(e instanceof UpdateRequestError ? e :
                new UpdateRequestError(`GitHub can't be reached (${e.code || e.message})`, 'offline'));
        });
    });
}

function statusError(response: Response, what: string): UpdateRequestError {
    const remaining = response.headers['x-ratelimit-remaining'];
    if (response.status === 429 || (response.status === 403 && (remaining === '0' || remaining === undefined))) {
        return new UpdateRequestError('GitHub allows only a few checks per hour from one internet connection, and ' +
            'they are used up. Try again in an hour.', 'limited');
    }
    if (response.status === 404) {
        return new UpdateRequestError(`${what} was not found on GitHub`);
    }
    return new UpdateRequestError(`GitHub answered with an error (${response.status})`);
}

function repoPath(repo: RepoName) {
    return `${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.repo)}`;
}

/** The newest release (no drafts, no prereleases) of a repository; undefined if it has none with a version as tag */
export async function fetchLatestRelease(repo: RepoName): Promise<ReleaseInfo | undefined> {
    const base = testBase()?.origin ?? API_HOST;
    const url = new URL(`${base}/repos/${repoPath(repo)}/releases?per_page=30`);
    const response = await requestOnce(url, 'application/vnd.github+json', MAX_JSON_BYTES);
    if (response.status !== 200) {
        throw statusError(response, `The repository ${repo.owner}/${repo.repo}`);
    }
    let list: unknown;
    try {
        list = JSON.parse(response.body.toString('utf-8'));
    } catch (e) {
        throw new UpdateRequestError('GitHub\'s answer could not be read');
    }
    return pickLatestRelease(list);
}

/** Is this the address of a file of a release of this repository on github.com? */
export function isReleaseAssetURL(text: string, repo: RepoName): boolean {
    let url: URL;
    try {
        url = new URL(text);
    } catch (e) {
        return false;
    }
    if (isTestURL(url)) {
        return true;
    }
    const prefix = `/${repo.owner}/${repo.repo}/releases/download/`.toLowerCase();
    return url.protocol === 'https:' && url.hostname === 'github.com' && url.username === '' && url.port === '' &&
        url.pathname.toLowerCase().startsWith(prefix);
}

function isDownloadHost(url: URL) {
    return isTestURL(url) ||
        (url.protocol === 'https:' && url.port === '' && url.username === '' && DOWNLOAD_HOSTS.includes(url.hostname));
}

/**
 * Downloads a file of a release. Only from the release's address on github.com, following GitHub's redirect to its
 * own file storage and nowhere else; no more than maxBytes; the size has to be the one the release list states.
 */
export async function downloadReleaseAsset(asset: ReleaseAsset, repo: RepoName, maxBytes: number): Promise<Buffer> {
    if (!isReleaseAssetURL(asset.url, repo)) {
        throw new UpdateRequestError('The release lists a file address that is not on github.com. Nothing was ' +
            'downloaded.');
    }
    if (asset.sizeBytes > maxBytes) {
        throw new UpdateRequestError(`${asset.name} is larger than a firmware file can be (${asset.sizeBytes} bytes, ` +
            `the limit is ${maxBytes}). Nothing was downloaded.`);
    }
    let url = new URL(asset.url);
    for (let hop = 0; ; ++hop) {
        const response = await requestOnce(url, 'application/octet-stream', maxBytes);
        if (response.status >= 300 && response.status < 400 && response.headers.location) {
            if (hop >= MAX_REDIRECTS) {
                throw new UpdateRequestError('Too many redirects while downloading. Nothing was used.');
            }
            const next = new URL(response.headers.location, url);
            if (!isDownloadHost(next)) {
                throw new UpdateRequestError(`GitHub redirected the download to "${next.hostname}", which is not ` +
                    'one of its file servers. Nothing was downloaded.');
            }
            url = next;
            continue;
        }
        if (response.status !== 200) {
            throw statusError(response, asset.name);
        }
        if (asset.sizeBytes > 0 && response.body.length !== asset.sizeBytes) {
            throw new UpdateRequestError(`The download is incomplete (${response.body.length} of ${asset.sizeBytes} ` +
                'bytes). Try again.');
        }
        return response.body;
    }
}
