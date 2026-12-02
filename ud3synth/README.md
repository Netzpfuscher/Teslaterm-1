# ud3synth: UD3 sound preview on the PC

Plays MIDI through the UD3 firmware's own synth code (MIDI → VMS → signal generator) and turns the pulses the coil
would fire into audio. The VMS editor uses it for its preview; the coils are not involved.

## How it works

The firmware sources in `../UD3` are compiled **unchanged**; the files in `src/` only drive them the way the RTOS and
the hardware would:

| Firmware part | How the wrapper uses it |
|---|---|
| `tsk_eth_common.c` `process_midi()` | MIDI bytes go in exactly like a `MIN_ID_MIDI` frame from Teslaterm |
| `tsk_midi.c` queue + loop body | Messages are taken from `qMIDI_rx` and passed to `MidiProcessor_processCmd()` |
| `MidiProcessor.c`, `NoteMapper.c`, `VMSWrapper.c`, `VMS.c` | Unchanged; `VMS_run()` every 1 ms tick like `VMSW_task` |
| `DutyCompressor.c` | `COMP_compress()` every 10 ticks like `COMP_task` |
| `SignalGenerator.c` | Compiled inside `siggen_unit.c`, where `vTaskDelay` returns from the task: each call runs exactly one iteration of `SigGen_task` (one tick) |
| `tsk_min.c` `min_vms()` | VMS maps are uploaded with the same frames Teslaterm sends to a coil (`js/common/vms/VMSWireFormat.ts`) |
| `nvm.c` (simulator variant), `cli_common.c`, `interrupter.c`, `ZCDtoPWM.c` | Flash in RAM, default config (`init_config()`), parameter callbacks, current limit DAC values |

Per 1 ms tick the tasks run in the firmware's priority order: SigGen (idle+4), VMS (idle+3), compressor and MIDI
(idle+2). The pulses `SigGen_task` queues are then read in time order like the timer ISR does: each fires `period`
counts (32 MHz) after the previous one, an idle timer restarts "now", and `SigGen_killAudio` drops the loaded pulse.

**Audio:** each pulse is drawn as a rectangle of its ontime, scaled by its current (the same model as the simulator's
`tsk_audio.c`), followed by a 20 Hz DC blocker and a slight one-pole low pass at 5.52 kHz (the MIDIStick's
`ma = (x + ma) >> 1` at 48 kHz; the coefficient is recomputed for other sample rates) so the hard edges are less harsh. That is the drive signal of the coil, not an acoustic model of the arc.

**Not modelled:** faults, telemetry, the bus and QCW are stubbed (`src/hw_stubs.c`). In the VMS editor the coil
settings are the firmware defaults from `init_config()`; the coil twins below use the coil's own settings.

## Coil twins (main screen: Preview and Listen)

Every connected coil can get a simulated twin: its own instance of this engine, fed exactly what Teslaterm sends to
that coil (`js/main/preview/PreviewRouter.ts` decides, `js/render/preview/TwinHost.ts` runs the engines):

- the MIDI bytes (the same messages, incl. the per-coil channel volumes) and the MIN_ID_SYNTH switches,
- every `set`, `kill`, `tr` and `oneshot` command, run by the firmware's own `CMD_set`, `CMD_udkill`, `CMD_tr` and
  `CMD_oneshot` (`ud3synth_command`),
- the coil's configuration (`config_get`, applied with `set`) and the VMS map last sent from this PC (stored in the UI
  config, because a map can't be read back from a UD3).

**Preview** (headphones on a fader strip): the twin plays everything; the real coil gets no notes, no `tr start` and
no oneshots (parameters and the kill bit still go to it). **Listen** (headphones on a track): while any track is
listened to, the twins play only the listened tracks, each on the twins of the coils it is routed to, ignoring mute
and solo; the real coils are not affected. SID isn't previewed (a coil in preview just doesn't get SID frames).

Like on a real UD3, `kill set` sets the ontime (`pw`) to 0 (`interrupter_kill()`); Teslaterm now sends the ontime
again after a kill reset.

## Building

The WebAssembly module (`assets/ud3synth/ud3synth.wasm`, loaded by `assets/ud3synth/ud3synth-worklet.js`, about
100 KB) is built by `ud3synth/build.js` (Windows, Linux, macOS) from the UD3 sources in `./UD3`:

```sh
npm run build-preview                       # build now
node ud3synth/build.js --if-needed          # only if missing or older than a source
node ud3synth/build.js --ud3 ../path/to/UD3 # UD3 repository somewhere else
```

It builds automatically when needed: `npm start` and the VS Code debug launches (task "preview engine: build if
needed", run before "tsc: watch") call it with `--if-needed`, which never stops the start; without the UD3 sources it
just says the preview isn't built.

Compiler: Zig 0.13.0 (`zig cc`, which brings the WebAssembly C library). It uses `$ZIG` or a `zig` on the PATH, or
downloads Zig once into `ud3synth/.zig/` (git-ignored), checked against the SHA-256 listed by ziglang.org.

`ud3synth/build-native.sh` builds the same sources natively (gcc) together with `test/test_render.c`, which renders
notes to a WAV file and prints pulse counts and the running VMS blocks:

```sh
ud3synth/build-native.sh
node ud3synth/test/make_packets.js 1 ud3synth/build-native/adr.vms   # template 1 as upload frames
cd "$(mktemp -d)" && <repo>/ud3synth/build-native/test_render out.wav <repo>/ud3synth/build-native/adr.vms
```

Run the test in an empty folder: the simulator's `nvm.c` saves the VMS memory to `flash.data` and loads it at start.

The test also runs the terminal commands: `kill set` silences the synth (and `kill reset` alone leaves it silent,
because pw is 0), `set pwd 10000` / `4000` + `tr start` give exactly 100 / 250 pulses/s, `tr stop` stops them.

Verified natively: A4 plays at exactly 440 pulses/s, a C major chord gives 959 instead of 984 pulses/s (the firmware
merges pulses that fall into another pulse's ontime + holdoff), the vibrato template swings 431–449 Hz (±2 %), release
blocks run after note-off and envelopes follow the maps.
