import * as crypto from "crypto";
import * as path from "path";
import {DroppedFile} from "../../common/IPCConstantsToMain";

/**
 * The key a song's settings (mixer, presets, coil assignments) are stored under in Teslaterm's settings and in show
 * bundles.
 * - MIDI: the file name without extension (the settings are also stored in the MIDI file itself).
 * - SID / DMP: "sid:<MD5 of the file>:<file name>". The tune itself stays untouched (changing it would change its
 *   MD5, which players use to find its length in the HVSC database). The file name is part of the key, so a copy of a
 *   tune under another name can have its own settings.
 */
export function songSettingsKey(file: DroppedFile): string {
    const name = path.basename(file.name);
    const extension = path.extname(name).toLowerCase();
    if (extension === '.sid' || extension === '.dmp') {
        const md5 = crypto.createHash('md5').update(Buffer.from(file.bytes)).digest('hex');
        return `sid:${md5}:${name}`;
    }
    return name.replace(/\.[^.]*$/, '');
}
