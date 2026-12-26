import {UD3ConnectionType} from "./constants";
import {AdvancedOptions} from "./Options";

export interface SerialConnectionOptions {
    baudrate: number;
    serialPort: string;
    autoVendorID: string;
    autoProductID: string;
    autoconnect: boolean;
}

export interface UDPConnectionOptions {
    remoteIP: string;
    remoteDesc: string;
    useDesc: boolean;
    udpMinPort: number;
}

/** Where a simulated UD3 gets its settings (EEPROM) from */
export type SimConfigSource = 'default' | 'cached' | 'file';

export interface SimConnectionOptions {
    // default: the firmware's defaults (a fresh EEPROM each start); cached: the settings Teslaterm cached at the last
    // connect of a real coil (by its name, read only); file: a settings file (Export JSON of the UD3 settings)
    configSource: SimConfigSource;
    cachedCoil: string;
    configFile: string;
    // Settings file only: "Save to EEPROM" on the simulated UD3 writes into the file
    writeBack: boolean;
    // false: Teslaterm's own simulator, which it builds from the UD3 firmware source when it is missing
    // (main/connection/simulator/SimBuild.ts); true: the program below. Targets saved before this existed have a
    // program and count as true (ConnectionConfig.fixTarget)
    ownProgram: boolean;
    // The simulator program (ud3sim) if ownProgram. On Windows a path in WSL, see common/SimProgram.ts
    program: string;
    // Windows, for a program given as a Linux path: the WSL distribution ('' = the default one). Not shown any more:
    // a program chosen in the file dialog names its distribution (\\wsl.localhost\<distribution>\...)
    wslDistro: string;
}

export type UD3ConnectionOptions = {
    connectionType: UD3ConnectionType.serial_min | UD3ConnectionType.serial_plain;
    options: SerialConnectionOptions;
} | {
    connectionType: UD3ConnectionType.udp_min;
    options: UDPConnectionOptions;
} | {
    connectionType: UD3ConnectionType.sim_min | UD3ConnectionType.sim_fibernet;
    options: SimConnectionOptions;
};

export type SingleConnectionOptions = UD3ConnectionOptions & { advanced: AdvancedOptions };

export interface MultiConnectionOptions {
    ud3Options: UD3ConnectionOptions[];
    advanced: AdvancedOptions;
}
