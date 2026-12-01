import * as crypto from "crypto";
import * as fs from "fs";
import {getUIConfig} from "../UIConfigHandler";

/*
 * Song lengths from the HVSC song length database (Songlengths.md5, as used by ACID64, SIDPlay and others). The user
 * points Teslaterm to the file in the advanced options; without it (or for tunes not in it) the length comes from
 * the preview scan (SidPreview.ts).
 *
 * Format (HVSC #68 and later): an INI-style text file; each tune is a line "<md5 of the whole .sid file>=<length>
 * <length> ...", one length per subtune as m:ss or m:ss.mmm (older files add markers like "(G)", which are ignored).
 * Comment lines start with ";" (the tune's path), sections with "[".
 */

let loaded: {path: string, mtimeMs: number, lengths: Map<string, number[]>} | undefined;

function parseTime(text: string): number | undefined {
    const match = /^(\d+):(\d{1,2})(?:\.(\d{1,3}))?/.exec(text.trim());
    if (!match) {
        return undefined;
    }
    const ms = match[3] ? Number(match[3].padEnd(3, '0')) : 0;
    return (Number(match[1]) * 60 + Number(match[2])) * 1000 + ms;
}

export function parseSongLengths(content: string): Map<string, number[]> {
    const lengths = new Map<string, number[]>();
    for (const line of content.split(/\r?\n/)) {
        const separator = line.indexOf('=');
        if (separator !== 32 || line.startsWith(';') || line.startsWith('[')) {
            continue;
        }
        const md5 = line.substring(0, 32).toLowerCase();
        const times = line.substring(33).trim().split(/\s+/).map(parseTime).filter((t) => t !== undefined);
        if (times.length > 0) {
            lengths.set(md5, times);
        }
    }
    return lengths;
}

async function database(): Promise<Map<string, number[]> | undefined> {
    const path = getUIConfig().syncedConfig.advancedOptions?.sidSongLengthsFile;
    if (!path) {
        return undefined;
    }
    try {
        const stat = await fs.promises.stat(path);
        if (!loaded || loaded.path !== path || loaded.mtimeMs !== stat.mtimeMs) {
            const content = await fs.promises.readFile(path, 'latin1');
            loaded = {lengths: parseSongLengths(content), mtimeMs: stat.mtimeMs, path};
            console.log(`Loaded ${loaded.lengths.size} SID song lengths from ${path}`);
        }
        return loaded.lengths;
    } catch (e) {
        console.warn('Reading the SID song length database', e);
        return undefined;
    }
}

/** Length of a subtune (0-based) in ms from the database, or undefined if unknown */
export async function sidSongLength(bytes: number[], subtune: number): Promise<number | undefined> {
    const lengths = await database();
    if (!lengths) {
        return undefined;
    }
    const md5 = crypto.createHash('md5').update(Buffer.from(bytes)).digest('hex');
    return lengths.get(md5)?.[subtune];
}
