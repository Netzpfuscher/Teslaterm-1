import JSZip from "jszip";

// Limits for zip files opened by the user (scripts, show bundles, flight recordings). Teslaterm only needs small
// files from them; anything beyond this is most likely a zip bomb.
export const MAX_ZIP_ENTRIES = 2000;
export const MAX_ZIP_UNCOMPRESSED_BYTES = 256 * 1024 * 1024;

/**
 * Reads the zip's directory and checks the number of entries and their total uncompressed size BEFORE anything is
 * decompressed. JSZip also verifies the real size of each entry against the declared one while decompressing, so a
 * lying header fails there.
 */
export async function loadZipSafely(data: Buffer | Uint8Array | number[]): Promise<JSZip> {
    const zip = await JSZip.loadAsync(data instanceof Array ? new Uint8Array(data) : data);
    const entries = Object.values(zip.files).filter((entry) => !entry.dir);
    if (entries.length > MAX_ZIP_ENTRIES) {
        throw new Error(`The zip file has ${entries.length} files, at most ${MAX_ZIP_ENTRIES} are allowed`);
    }
    let total = 0;
    for (const entry of entries) {
        // Not part of JSZip's public typings, but always set when loading an existing zip
        const size = (entry as any)._data?.uncompressedSize;
        if (typeof size !== 'number' || size < 0) {
            throw new Error(`Can't read the size of "${entry.name}" in the zip file`);
        }
        total += size;
        if (total > MAX_ZIP_UNCOMPRESSED_BYTES) {
            throw new Error(`The zip file unpacks to more than ${MAX_ZIP_UNCOMPRESSED_BYTES / 1024 / 1024} MB`);
        }
    }
    return zip;
}
