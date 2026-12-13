# 3D Fighter Jet Models — Attribution

All three GLB models in this folder are **CC0 1.0 (public domain)**.

- **Source pack**: CC0 "fighter jets" pack (ysflight replacements) on OpenGameArt — https://opengameart.org/node/146570
- **Obtained from**: github.com/2betafactor/open-skies (README credits: "Typhoon, Tomcat and Sabre are from the CC0 'fighter jets' pack on OpenGameArt")
- **Files**: `tomcat.glb` (F-14), `typhoon.glb` (Eurofighter), `sabre.glb` (F-86)
- **Used by**: Warplane Action (`games/warplane-action`) — converted to embedded geometry by `tools/glb2js.mjs` into `jet-models.js`

CC0 requires no attribution, but this file documents provenance.

## Model 3D Tambahan (task 16) — `models/extra/*.glb`

Sumber utama: **[assapir/iaf-reborn](https://github.com/assapir/iaf-reborn)** (repo GPL-3.0,
dengan tabel lisensi per model di `docs/credits.md`). Diunduh via GitHub API, dimuat saat
runtime dari `dist/models/extra/`.

| File | Model | Lisensi | Sumber asal |
|---|---|---|---|
| `f16i.glb` | F-16I Sufa | GPL-2.0-or-later | FlightGear — [NikolaiVChr/f16](https://github.com/NikolaiVChr/f16) (sumber: `model.fbx`) |
| `mig29.glb` | MiG-29 9-12 | GPL-3.0 | FlightGear — [Mercenary-Mercury/mig29](https://github.com/Mercenary-Mercury/mig29) (sumber: `model.ac`) |
| `aim120.glb` | AIM-120 AMRAAM | GPL-2.0-or-later | FlightGear — [NikolaiVChr/f16](https://github.com/NikolaiVChr/f16) armament (sumber: `aim120.ac`) |
| `agm88.glb` | AGM-88 HARM | GPL-2.0-or-later | FlightGear — [NikolaiVChr/f16](https://github.com/NikolaiVChr/f16) armament (sumber: `agm88.ac`) |
| `aa11.glb` | R-73 (AA-11) | GPL-3.0 | FlightGear — [Mercenary-Mercury/mig21bis](https://github.com/Mercenary-Mercury/mig21bis) & [mig29](https://github.com/Mercenary-Mercury/mig29) |
| `zsu23_4.glb` | ZSU-23-4 Shilka | CC-BY 4.0 | Sketchfab "Lowpoly Zsu-23-4" oleh **SIpriv** ([53bea8003bfc4a80b429d4f1f5d9206c](https://sketchfab.com/3d-models/53bea8003bfc4a80b429d4f1f5d9206c)) |
| `tor_m1.glb` | Tor-M1 | CC-BY 4.0 | Sketchfab "Tor m1" oleh **xFORTUNAx** ([4cc7af0120ac460b96aabd5135f63b70](https://sketchfab.com/3d-models/4cc7af0120ac460b96aabd5135f63b70)) |
| `ural4320.glb` | Ural-4320 | CC-BY 4.0 | Sketchfab "URAL 4320" oleh **Brout** ([f953c51a5dbc4a15949f4dcc0905c4e8](https://sketchfab.com/3d-models/f953c51a5dbc4a15949f4dcc0905c4e8)) |
| `hardened_shelter.glb` | Hardened shelter | Milik repo iaf-reborn | Dibuat oleh tools konversi repo (`tools/enemy_models/targets.py`) |

Ketentuan lisensi:
- **GPL-2.0+/GPL-3.0** (FlightGear): model digunakan sebagai aset game — kode game ini tetap
  berlisensi seperti repo induk; salinan GPL disertakan di repo sumber.
- **CC-BY 4.0**: wajib mencantumkan kredit — tabel di atas memenuhinya (tautan ke halaman
  asli + nama pembuat).
- File `models/extra/*.glb` juga ikut ter-deploy ke Vercel sehingga atribusi tersedia publik.
