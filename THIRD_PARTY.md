# Materiál třetích stran

Licence MIT v souboru `LICENSE` se vztahuje na kód emulátoru (`src/`, `index.html`, `tests/`,
`tools/`), na jeho dokumentaci a na vlastní diagnostickou cartridge `carts/diagnostic.rom`
(vyrábí ji `tools/build-demo.cjs`), s výjimkami uvedenými níže.

| Soubory | Co to je | Licence / původ |
|---|---|---|
| `src/cpu/Z80.js` | interpretační jádro Z80, s místními úpravami | MIT, Molly Howell (DrGoldfire), `licenses/Z80-MIT.txt` |
| `src/video/TMS9918.js` | video TMS9918A, odvozené z datasheetu a z projektu vrEmuTms9918 | MIT, Troy Schrapel, `licenses/vrEmuTms9918-MIT.txt` |
| `firmware/cbios/`, `src/machine/CBios.js` | C-BIOS 0.29a (zdroje upstreamu, místní záplaty, sestavený obraz) | BSD 2-clause, autoři C-BIOS, `licenses/C-BIOS.txt` |
| `carts/Calebe Adventure (2026) … [MSXDev2025 - v1.3] [Original] [9787].rom` | hra Calebe Adventure, soutěž MSXdev'25 | Paulo Pereira Gonçalves a Calebe Rodrigues Gonçalves; volně šiřitelná, licence MIT se nevztahuje |
| `carts/Macarony Puppet Show (2025) Rutubo Gameworks [Original] [9339].rom` | hra Macarony Puppet Show | Rutubo Gameworks; volně šiřitelná, licence MIT se nevztahuje |
| `carts/Ondra_mezi_balvany_msx.rom` | hra Ondra mezi balvany, převod pro MSX | Jan Heřman (72ka), [github.com/72ka/Tesla_Ondra](https://github.com/72ka/Tesla_Ondra); přiloženo se svolením autora, licence MIT se nevztahuje |

Chování slotů, cartridge, klávesnice a AY vychází z projektu picoM8 (Petr Bláha, MIT,
`licenses/picoM8-MIT.txt`).

## Co v repozitáři není

Původní MSX BIOS / BASIC ani komerční hry se nešíří. Každý si je může dodat sám
z vlastního počítače do složky `private/` (vyřazená z gitu), viz README.

## Odkud kód vychází

- Emulátor je napsaný v tomto projektu podle katalogových listů (Z80, TMS9918A, 8255, AY-3-8910),
  dokumentace MSX a vlastního projektu picoM8.
- WebMSX posloužil jen jako inspirace pro funkce rozhraní; žádný jeho kód, ROM ani grafika
  projekt neobsahuje.
