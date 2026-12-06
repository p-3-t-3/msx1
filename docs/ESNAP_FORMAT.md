# MSX1 ESNAP snapshots

The container is ESNAP 1.0, copied unchanged from the SORD webulator. It has
magic `EMUSNAP\0`, a 32-byte file header, 24-byte chunk headers, little-endian
integers, and CRC32 checksums for the complete payload and each chunk.
See [`ESnap.js`](../src/snapshot/ESnap.js) for the shared container implementation.

This MSX schema has machine identity `msx1`, variant `pal-slot3-2`, and component
schema version 1. It describes this emulator's PAL slot layout. Sharing the
container and CPU encoding with SORD/Ondra does not make their snapshots, or
picoM8 snapshots, interchangeable with MSX1 snapshots.

## Chunks

Every component has instance 0. All chunks are required except `META` and the
paired cartridge chunks; `CART` and `MAPR` are present together only when a
cartridge is inserted. `ROM ` and `CART` have the embedded-media flag as well as
the required flag. Names below retain spaces where needed for four-byte IDs.

| Chunk | Encoding | Payload |
|---|---|---|
| `SYS ` | Raw | u16 identity length, u16 variant length, UTF-8 identity and variant |
| `META` | JSON | `format`, `machineId`, `variant`, `emulator` |
| `CPU ` | Raw, 40 bytes | Shared Z80 state version 1, described below |
| `TIME` | Raw, 16 bytes | u64 T-states, u64 frames |
| `RAM ` | Raw, 65,536 bytes | Complete RAM array, including addresses covered by ROM |
| `ROM ` | Raw, 32,768 bytes | Current firmware, C-BIOS or a personal dump |
| `VDP ` | Raw, 16,400 bytes | VRAM and TMS9918 state, described below |
| `PPI ` | Raw, 4 bytes | Primary slots, slot-3 secondary slots, PPI C, PPI control |
| `MACH` | JSON | `cpuHz`, `fps`, `cycleDebt`, `interruptCount`, `biosName`, `customBios` |
| `AY  ` | JSON | AY state, described below |
| `EXEC` | Raw, 1 byte | 0 running, 1 paused |
| `CART` | Raw | u16 UTF-8 filename length, filename, original ROM bytes |
| `MAPR` | JSON | `mapper`, `requested`, four `banks`, boolean `sccSelected`, 256-byte `scc` array |

## CPU and video state

`CPU ` begins with `Z80 `, u16 state version 1, and u16 flags 0. Offsets 8–23
contain A, packed F, B, C, D, E, H, L and their alternate registers. Offsets
24/26/28/30 contain u16 IX/IY/SP/PC. Bytes 32–34 hold I, R, and interrupt mode.
Byte 35 has IFF1, IFF2, HALT, delayed DI, delayed EI in bits 0–4; bits 5–7 are
zero. Offset 36 holds the pending instruction/interrupt cycle counter as u32.

`VDP ` contains 16,384 VRAM bytes, then eight register bytes. At offset 16,392
are status, control latch, first control byte, and read-ahead byte. Offset
16,396 holds the u16 VRAM address; the final u16 is reserved and zero. The
framebuffer and derived sprite list are rebuilt without changing saved status.

## AY audio state

`AY  ` stores 16 masked `regs`, selected register `address`, three `tonePhase`
values, `noisePhase`, 17-bit `lfsr`, `envPhase`, `envIndex`, `envLevel`, boolean
`envAttack` and `envHolding`, and `writeCount`. Phases are JSON numbers in
`[0, 1)` and preserve the renderer's floating-point state.

The browser freezes CPU advancement and disables synthesis while saving.
With AudioWorklet it requests live oscillator state after queued writes and
the disable message, retaining register selection from the CPU-side PSG.
The compatibility output already renders the main PSG. Restore sends the full
state, including noise and envelope phases, back to the audio output.

## Validation and restoration

Files are limited to 5 MiB. The parser checks checksums, machine identity,
versions, lengths, duplicate chunks, CPU/peripheral ranges, BIOS identity,
cartridge sizes, and bank indices before returning an immutable summary.
Unknown optional chunks may be skipped; unknown required chunks are rejected.
Validated payloads are kept private for `MsxSnapshot.apply`; unparsed objects
cannot be applied. Media allocations are staged before changing the machine.

Loading restores the saved pause state. It releases held keys and joystick
inputs. AudioContext objects, controller assignments, host sound preferences,
browser storage, and physical inputs are not snapshot state. Personal BIOS
images are embedded in exported snapshots but never added to the repository.
