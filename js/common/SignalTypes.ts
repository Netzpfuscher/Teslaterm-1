export interface SignalMetadata {
    id: number;
    kind: number;
    name: string;
    unit: string;
    min: number;
    max: number;
    divider: number;
}

export interface SignalValue {
    id: number;
    value: number;
}

export interface SignalStatePayload {
    coil: number;
    metadata: SignalMetadata[];
    values: SignalValue[];
    error?: string;
}
