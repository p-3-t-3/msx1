# MSX1 Implementation Notes

## Scope and source of truth

These notes describe the current implementation, based on the local SORD webulator
and picoM8 sources. The machine follows picoM8's MSX1 PAL configuration rather
than every MSX variant. WebMSX is an ideas-only reference; none of its code,
ROMs, or assets are copied.

Reference roots:

- Web template: `../sordm5` relative to the repository root.
- Machine reference: `~/Documents/PlatformIO/Projects/picoM8`.

The SORD README contains historical phase descriptions; inspect its current
source before treating an old limitation as current behavior.

## Component origins

| SORD component | MSX1 treatment |
|---|---|
| `src/cpu/Z80.js` | Reused with HALT timing/refresh, DI, and ignored DD/FD prefix corrections. |
| `src/video/TMS9918.js` | Reused VDP with MSX port wiring and direct IRQ integration. |
| `index.html`, `src/ui/app.js` | Adapted CRT layout, controls, frame scheduling, and file handling. |
| `src/snapshot/ESnap.js` | Copied unchanged, with a separate MSX schema in `MsxSnapshot.js`. |
| `tests/sord-esnap-roundtrip.test.js` | Its Node `assert`/`vm` approach is used with MSX fixtures. |
| `SordMemory`, `SordKeyboard`, `SordJoystick`, `SordMachine` | Replaced with MSX-specific classes. |
| `Z80CTC`, `SN76489`, `SN76489Audio`, `DefaultMonitorRom` | Excluded; MSX uses AY sound and C-BIOS. |
| `SordSnapshot` | Reused identity/Z80 encoding helpers; MSX peripherals use a separate codec. |

The implementation retains `src/cpu`, `src/video`, `src/machine`, `src/audio`,
`src/ui`, `tests`, `carts`, and `licenses`. Machine classes are `MsxMachine`,
`MsxMemory`, `MsxKeyboard`, `MsxJoystick`, and `MsxCartridge`. `AYAudio` bridges
register writes into an AudioWorklet; `AY8910` runs in both contexts. Audio
rendering is not yet synchronized to individual T-states.

`AYAudio` resumes its AudioContext inside the sound-button gesture before
asynchronous module loading. If AudioWorklet is unavailable, module loading
fails, or the processor stops, it uses a ScriptProcessorNode rendering the same
PSG on the main thread. The fallback retains the SORD template's compatible
output path; AudioWorklet remains preferred. Both paths stop synthesis while
disabled. The sound toggle returns focus to the screen so Space reaches the MSX
keyboard. Its ON/OFF label and debugger context/backend state aid diagnosis.
See the API references for [AudioWorklet](https://developer.mozilla.org/en-US/docs/Web/API/BaseAudioContext/audioWorklet)
and [ScriptProcessor](https://developer.mozilla.org/en-US/docs/Web/API/BaseAudioContext/createScriptProcessor).

## Memory and reset

picoM8 reference: `src/machines/msx1/msx1_bus.c` and `msx1.h`.

The Z80 address space has four 16 KiB pages. PPI port A supplies two primary
slot-selection bits per page:
`slot = (ppiA >> ((address >> 14) * 2)) & 3`.

- Slot 0 exposes BIOS at `$0000–$7FFF`; higher addresses read `$FF`.
- Slot 1 delegates reads and writes to the cartridge mapper.
- Slot 2 reads `$FF` and ignores writes.
- Slot 3 is expanded. Each page's two secondary-slot bits select its subslot;
  only subslot 2 exposes the corresponding address in the 64 KiB RAM array.

When slot 3 is selected for the top page, `$FFFF` accesses its secondary-slot
register: reads return its complemented value and writes replace it. Handle
this before ordinary RAM access.

Reset initializes primary and secondary slot registers to zero, PPI C to zero,
and PPI control to `$9B`. A cold reset fills RAM with alternating `$00, $FF`
bytes, matching picoM8's boot behavior. Its warm reset preserves RAM. Reset also
resets the CPU, VDP, AY, keyboard, and cartridge banks while retaining mounted
media.

## I/O map

Decode the low byte of the Z80 I/O address, as picoM8 does.

| Port | Read | Write |
|---|---|---|
| `$98` | VDP data | VDP data |
| `$99` | VDP status | VDP control/address |
| `$A0` | Unhandled | AY register select |
| `$A1` | Unhandled | AY register data |
| `$A2` | AY register data | Unhandled |
| `$A8` | PPI A latch | Primary slot selection |
| `$A9` | Selected keyboard row | Ignored |
| `$AA` | PPI C latch | PPI C output |
| `$AB` | PPI control latch in picoM8 | Mode set or bit set/reset |

Unhandled reads return `$FF`; unhandled writes have no effect. The control
latch read is a picoM8 simplification: its source notes that real hardware's
control word is write-only.

PPI C bits 0–3 select keyboard rows 0–10. Rows are active-low and idle at
`$FF`; out-of-range rows also read `$FF`. Mode-set writes clear the A/C output
latches. Bit set/reset writes change the selected C bit without replacing the
others. Upper C bits retain cassette, CAPS LED, and key-click outputs; picoM8
does not implement their external effects.

Use `msx1_keyboard.c` for matrix positions and modifier mappings. Browser
events replace USB HID polling; release held input on focus loss.

## Timing, interrupts, and audio

Run the CPU at 3,579,545 Hz and target 50 Hz PAL frames. The picoM8 loop uses
71,591 cycles per frame, allowing instruction-boundary overshoot. The webulator
alternates integer targets to preserve the exact average and carries overshoot
into the next frame. Emulated timing is independent of the display refresh rate.
VDP rendering and sprite status advance every emulated frame, even when browser
presentation is skipped.

VDP VBlank raises a level-sensitive interrupt directly on Z80 INT. Recheck
pending interrupts between instructions, respecting IFF1 and delayed EI.
The request remains active until VDP status is read, provided interrupts are
enabled in the VDP. There is no CTC in this machine.

The browser PSG follows `src/devices/ay8910.c` behavior.
The PSG clock is CPU/2 (picoM8's integer constant is 1,789,772 Hz). Include
tone, noise, envelope, and register 14/15 I/O behavior. Joystick input is
active-low through AY port A; port B selects the connector and controls return
and trigger outputs. Follow the bus callback rather than copying SORD's
joystick port. Start audio after user interaction and suspend it while paused
or hidden.

## Firmware and cartridge scope

Firmware sources: `rom_cbios_msx1.c`, `docs/roms.md`, and the C-BIOS section of
`THIRD-PARTY.md`. Preserve the BSD notice when extracting the embedded image.
C-BIOS remains the only bundled firmware. The default is rebuilt from pinned
0.29a PAL sources with deterministic bytes in unused padding to resolve Monkey
Academy's BIOS-dependent random loop (upstream issue 14). A second patch
preserves the scanner slot ID before its VBlank poll when a cartridge returns
from initialization. The build verifies that changes are limited to padding
and this reviewed seven-byte PUSH relocation; public entry addresses and all
other code/table bytes are unchanged.
See [firmware build notes](../firmware/cbios/README.md). The BIOS file loader accepts a personal
32 KiB dump, copies it into the machine, and cold-resets without replacing the
cartridge. The image stays in memory for this browser session; the C-BIOS button
restores the bundled image. BIOS bytes are not written to browser storage or the
repository. An exported snapshot embeds its selected BIOS. C-BIOS development
and cartridge validation continue to work without any original BIOS dump.

Cartridge reference: `msx1_cartridge.c` and `msx1_cartridge.h`. Normal mapping
includes header placement and mirroring. ASCII8, ASCII16, Konami, and Konami SCC
bank switching are implemented, with filename hints and manual override. Auto
detection ranks register addresses found in `LD (nn),A` instructions; unlike
picoM8 it omits the secondary range-based scoring pass. Ambiguous large ROMs
fall back to ASCII8.

picoM8 stores SCC registers but does not synthesize SCC audio. Treat SCC sound
as separate future work. Disk, cassette transport, MSX2 hardware, and extended
RAM mappers are outside the initial milestone.

## Input, persistence, and snapshots

Cartridges use `msx1.cartridge.v1` (one JSON record with name, mapper request,
and base64 ROM); scanlines use `msx1.scanlines`. The URL loader accepts safe
basenames for `?CART=name`. Failed file or mapper validation preserves the
inserted cartridge. Storage failures are reported while the loaded ROM remains
usable. BIOS selection is session-only.

Browser gamepads are polled once per animation callback and feed two active-low
joystick connectors. Assignments stay stable if the first controller disconnects.
Keyboard joystick mirroring can be disabled without disabling the MSX keyboard.
Focus loss, pause, and snapshot load release host inputs. Browser API details:
[Navigator.getGamepads](https://developer.mozilla.org/en-US/docs/Web/API/Navigator/getGamepads).

The ESNAP container is copied unchanged from SORD; the MSX identity is `msx1`
and variant `pal-slot3-2`. [`ESNAP_FORMAT.md`](ESNAP_FORMAT.md) describes the
component schema. It includes CPU, complete RAM, BIOS, cartridge and mapper,
VDP ports/VRAM, PPI/slots, AY state, and the emulated timeline. Parse validates
before apply and privately retains decoded payloads; apply stages media before
changing the live machine. Unknown required components are rejected.

The UI freezes CPU advancement during export and requests live oscillator
state from the audio worklet after disabling synthesis. It combines that state
with CPU-side register selection, which is independent of rendering. Restore
rebuilds pixels without changing saved VDP status, releases physical input,
restores the saved pause state, and sends complete AY state to the renderer.
Host sound preferences remain unchanged. Sharing the container alone does not
establish compatibility with picoM8 or other emulators' MSX snapshots.

Earlier snapshots containing the stock C-BIOS are still accepted and preserve
their embedded firmware. The C-BIOS button detects that older image and permits
a cold restart with the fixed default. Firmware is never silently replaced
inside a restored running state.

Execution entering declared unused C-BIOS padding stops with a firmware
requirement message. A precomputed ROM bitmap and the CPU's `getPC()` accessor
keep this check allocation-free in the instruction loop. It does not affect
ROM data reads, cartridge code in other slots, or user-selected BIOS execution.
MSXBAS2ROM's `MSXB2R` header tag refines the error text; it does not prevent a
cartridge from running unless execution actually reaches an unavailable entry.
