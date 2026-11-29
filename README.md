# Game-

Repositori kerja game. Berisi **DSH Game Studio** (`@zseven-w/dsh-game-studio` v0.1.0-rc.6) yang sudah terpasang (vendored) dari https://github.com/ZSeven-W/dsh-game-studio — plugin MCP untuk membuat game 2D Canvas & 3D Three.js, memainkannya otomatis di headless Chrome, mengganti sprite dengan AI art, mengekspor WeChat Mini Game (< 4 MB), dan publish ke GitHub Pages.

## Status Instalasi (terverifikasi)

| Cek | Hasil |
| --- | --- |
| Server MCP dimuat | ✅ `dsh-game-studio` — **15/15 tools** |
| `npm install` (playwright-core, pngjs, undici) | ✅ Node v22.22.3 |
| `npm run build` | ✅ `lib/`, `plugins/game-studio/scripts/mcp-server.mjs`, vendor three.js 0.187.0 |
| `npm run doctor` | ✅ `ok: true` |
| Headless Chrome (untuk `game_studio_playtest`) | ✅ Chromium 158 (via `@sparticuz/chromium`) |
| Uji end-to-end | ✅ create → build → playtest otomatis: game **menang**, skor 4, FPS rata-rata 49, 0 error, 3 screenshot |
| Contoh game hasil uji | `games/smoke-test/` (collector 720×1280) + `games/smoke-test/playtest-title.png` |

## Struktur

```
dsh-game-studio/          ← plugin (vendored, MIT, README lengkap di dalamnya)
├── plugins/game-studio/scripts/mcp-server.mjs   ← entry MCP stdio server
├── skills/game-studio/SKILL.md                  ← panduan workflow 15 tools
├── template/collector/  template/voxel/         ← template game 2D & 3D
├── src/ → lib/                                  ← source TypeScript & hasil build (lib di-gitignore)
└── scripts/sandbox-chrome-setup.sh              ← helper sandbox LOKAL (bukan bagian upstream)
games/smoke-test/         ← contoh game hasil smoke test (boleh dihapus)
```

## Cara pakai

### Di host agent (Claude Code / Codex / Antigravity / DeepSeek Harness)

```bash
cd dsh-game-studio
npm install && npm run build
node scripts/install-hosts.mjs claude   # atau: codex / agy / grok / all
npm run doctor                          # health check
```

### Di workspace agent ini

Server MCP berjalan lewat stdio; agent memanggilnya dengan spawn:

```bash
node dsh-game-studio/plugins/game-studio/scripts/mcp-server.mjs
```

Alur kerja standar (selalu sertakan `workspaceDir`):

1. `game_studio_create` — `{ path: "<folder-baru>", workspaceDir, template: "collector"|"voxel", title, portrait }`
2. Edit `game.js` / `game.json` (baca dulu; pertahankan `window.__gameState()` dan `window.__autoplay(state)`), lalu `game_studio_build` dengan `note`.
3. `game_studio_playtest` — `rules: '{"duration":4}'` untuk verifikasi cepat; hasilnya screenshot title/mid/end + close-up karakter.
4. Opsional: `game_studio_generate_asset` → `game_studio_apply_asset` (butuh `OPENAI_API_KEY` atau Codex CLI).
5. Publikasi: `game_studio_share` (preview lokal) atau `game_studio_publish` (GitHub Pages, `gh` sudah tersedia).

Lihat `dsh-game-studio/skills/game-studio/SKILL.md` untuk detail lengkap (termasuk target WeChat Mini Game).

## Catatan environment

- **Chrome**: sandbox tidak punya apt, jadi Chromium diambil dari paket npm `@sparticuz/chromium` dan dibungkus wrapper di `/usr/bin/google-chrome`. `/tmp` & wrapper terhapus saat sandbox restart — jalankan ulang:
  ```bash
  sh dsh-game-studio/scripts/sandbox-chrome-setup.sh
  ```
- **AI art** (`game_studio_generate_asset`): belum aktif sampai `OPENAI_API_KEY` diset.
- **WeChat upload**: butuh WeChat DevTools CLI (tidak tersedia di sandbox); `game_studio_export_wechat` tetap jalan tanpa CLI.
- `node_modules/` dan `lib/` di-gitignore (bangun ulang dengan `npm install && npm run build`).

## Update plugin

Vendoring ulang dari upstream:

```bash
git clone --depth 1 https://github.com/ZSeven-W/dsh-game-studio.git /tmp/dsh
rm -rf dsh-game-studio && cp -a /tmp/dsh dsh-game-studio && rm -rf dsh-game-studio/.git
cd dsh-game-studio && npm install && npm run build && npm run doctor
```

---

Plugin upstream: [ZSeven-W/dsh-game-studio](https://github.com/ZSeven-W/dsh-game-studio) oleh ZSeven-W, lisensi MIT (lihat `dsh-game-studio/LICENSE` dan `dsh-game-studio/THIRD_PARTY_NOTICES.md`). Helper `sandbox-chrome-setup.sh` adalah tambahan lokal untuk sandbox ini.
