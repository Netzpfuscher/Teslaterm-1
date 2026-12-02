import {manager, Session} from "rtpmidi";
import {MidiConfig} from "../../common/Options";
import {playLiveMidi} from "./MidiComms";

export class MidiServer {
    private readonly session: Session;

    constructor(config: MidiConfig) {
        this.session = manager.createSession({
            bonjourName: config.bonjourName,
            localName: config.localName,
            port: config.port,
        });
        // Network MIDI is an input like the ones on this computer: it plays in Live mode only
        this.session.on("message", async (delta, data) => {
            await playLiveMidi(data);
        });
    }

    public close() {
        this.session.end();
    }
}
