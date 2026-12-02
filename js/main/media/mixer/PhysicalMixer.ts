import {PhysicalMixerConfig, PhysicalMixerType} from "../../../common/Options";
import type {MixerState} from "./MixerState";
import {XTouchSurface} from "./xtouch/XTouchSurface";

/** A hardware mixer / control surface; it reads the mixer state itself, refresh() says something changed */
export interface PhysicalMixer {
    close(): void;
    refresh(): void;
}

class NullMixer implements PhysicalMixer {
    public close() {
    }

    public refresh() {
    }
}

export function makeMixer(config: PhysicalMixerConfig, logic: MixerState): PhysicalMixer {
    switch (config.type) {
        case PhysicalMixerType.behringer_x_touch:
            return new XTouchSurface(config, logic);
    }
    return new NullMixer();
}
