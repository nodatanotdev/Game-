#!/bin/sh
# Sandbox-local helper (NOT part of upstream DSH Game Studio).
#
# This sandbox has no apt access, so headless Chrome for `game_studio_playtest`
# comes from the npm package @sparticuz/chromium (self-contained Chromium binary).
# /tmp and /usr/bin are wiped when the sandbox restarts — run this script again
# after a restart to restore the wrapper:
#
#   sh dsh-game-studio/scripts/sandbox-chrome-setup.sh
#
set -eu

CHROME_WRAPPER=/usr/bin/google-chrome
CHROME_BIN=/tmp/chromium
BROWSER_PKG_DIR=/opt/dsh-browser

if [ -x "$CHROME_WRAPPER" ] && "$CHROME_WRAPPER" --version >/dev/null 2>&1; then
  echo "Chrome already available: $("$CHROME_WRAPPER" --version 2>/dev/null | head -1)"
  exit 0
fi

# 1. Fetch the self-contained Chromium package (x86_64).
if [ ! -d "$BROWSER_PKG_DIR/node_modules/@sparticuz/chromium" ]; then
  mkdir -p "$BROWSER_PKG_DIR"
  cd "$BROWSER_PKG_DIR"
  [ -f package.json ] || echo '{"name":"dsh-browser","private":true}' > package.json
  npm install @sparticuz/chromium --no-audit --no-fund
fi

# 2. Extract the Chromium binary, SwiftShader, fonts, and Amazon Linux 2023
#    compat libraries (nss, nspr, expat, etc.) into /tmp.
node --input-type=module -e '
const pkg = "/opt/dsh-browser/node_modules/@sparticuz/chromium";
const { inflate } = await import(pkg + "/build/lambdafs.js");
for (const archive of ["chromium.br", "swiftshader.tar.br", "fonts.tar.br", "al2023.tar.br"]) {
  await inflate(`${pkg}/bin/${archive}`);
}
console.log("extracted chromium + swiftshader + fonts + al2023 libs");
'

# 3. Wrapper so playwright-core's `chromium.launch({ channel: "chrome" })`
#    finds a browser (it looks at /opt/google/chrome/chrome and PATH).
cat > /tmp/chrome-wrapper.sh <<'EOF'
#!/bin/sh
export FONTCONFIG_PATH=/tmp/fonts
export LD_LIBRARY_PATH=/tmp/al2023/lib${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}
exec /tmp/chromium --no-sandbox --no-zygote --disable-setuid-sandbox "$@"
EOF
chmod +x /tmp/chrome-wrapper.sh

if [ -w /usr/bin ] 2>/dev/null || sudo -n true 2>/dev/null; then
  sudo cp /tmp/chrome-wrapper.sh "$CHROME_WRAPPER" && sudo chmod +x "$CHROME_WRAPPER"
  sudo mkdir -p /opt/google/chrome
  sudo ln -sf "$CHROME_WRAPPER" /opt/google/chrome/chrome
else
  # No root: put it on PATH and let PLAYWRIGHT find it via the channel fallback.
  mkdir -p "$HOME/.local/bin"
  cp /tmp/chrome-wrapper.sh "$HOME/.local/bin/google-chrome"
  chmod +x "$HOME/.local/bin/google-chrome"
  echo "NOTE: installed to ~/.local/bin/google-chrome (no root access)"
fi

echo "Chrome ready: $(LD_LIBRARY_PATH=/tmp/al2023/lib "$CHROME_BIN" --version 2>/dev/null | head -1)"
echo "Verify with: cd dsh-game-studio && npm run doctor"
