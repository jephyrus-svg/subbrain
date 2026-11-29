#!/usr/bin/env node
// Build self-contained Subbrain installers for GitHub Releases.
//   node scripts/package-release.mjs [--version 0.1.0-alpha.1] [--outdir dist-release]
//
// Bundles an official portable Node (>=22.16, FTS5 verified on linux-x64) plus a
// prebuilt web UI and a compiled CLI (no tsx at runtime). Production npm
// dependencies are pure JavaScript (no native addons), so the same node_modules
// is used on every OS/arch. Users do not need to install Node or git.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync, chmodSync, cpSync } from 'node:fs';
import { tmpdir, homedir } from 'node:os';
import { dirname, join, resolve, basename } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : fallback;
};
const VERSION = (opt('--version') ?? JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).version).replace(/^v/, '');
const OUT = resolve(opt('--outdir') ?? join(ROOT, 'dist-release'));
const NODE_VERSION = opt('--node-version') ?? '22.23.5';
const CACHE = join(OUT, '.cache');
const STAGING = join(OUT, '.staging');

const TARGETS = [
  { id: 'linux-x64', node: `node-v${NODE_VERSION}-linux-x64`, ext: '.tar.xz', kind: 'linux', arch: 'x64', unpack: 'tar.xz' },
  { id: 'darwin-arm64', node: `node-v${NODE_VERSION}-darwin-arm64`, ext: '.tar.gz', kind: 'mac', arch: 'arm64', unpack: 'tar.gz' },
  { id: 'darwin-x64', node: `node-v${NODE_VERSION}-darwin-x64`, ext: '.tar.gz', kind: 'mac', arch: 'x64', unpack: 'tar.gz' },
  { id: 'win32-x64', node: `node-v${NODE_VERSION}-win-x64`, ext: '.zip', kind: 'win', arch: 'x64', unpack: 'zip' },
];

function run(cmd, argv, opts = {}) {
  const r = spawnSync(cmd, argv, { cwd: ROOT, stdio: 'inherit', ...opts });
  if (r.status !== 0) throw new Error(`${cmd} ${argv.join(' ')} failed (${r.status})`);
  return r;
}
function sh(cmd, argv, opts = {}) {
  const r = spawnSync(cmd, argv, { cwd: ROOT, encoding: 'utf8', ...opts });
  if (r.status !== 0) throw new Error(`${cmd} ${argv.join(' ')} failed: ${(r.stderr || r.stdout || '').slice(0, 4000)}`);
  return r;
}
function which(name) {
  const r = spawnSync('which', [name], { encoding: 'utf8' });
  return r.status === 0 ? r.stdout.trim() : null;
}

const PROD_DEPS = [
  '@ai-sdk/anthropic', '@ai-sdk/google', '@ai-sdk/openai', '@ai-sdk/xai',
  '@hono/node-server', '@modelcontextprotocol/sdk', 'ai', 'fflate', 'hono', 'yaml', 'zod',
];

function resolvedVersion(name) {
  const pkg = join(ROOT, 'packages/core/node_modules', ...name.split('/'), 'package.json');
  if (!existsSync(pkg)) throw new Error(`Could not resolve version of ${name} (missing ${pkg}). Run pnpm install first.`);
  return JSON.parse(readFileSync(pkg, 'utf8')).version;
}

function findEsbuild() {
  const candidates = [
    join(ROOT, 'node_modules/.pnpm/esbuild@0.28.2/node_modules/esbuild/bin/esbuild'),
    join(ROOT, 'extension/node_modules/esbuild/bin/esbuild'),
    which('esbuild'),
  ];
  for (const c of candidates) if (c && existsSync(c)) return c;
  throw new Error('esbuild not found — run pnpm install first');
}

function bundleCli(appDir) {
  const esbuild = findEsbuild();
  const outFile = join(appDir, 'packages/core/dist/cli.js');
  mkdirSync(dirname(outFile), { recursive: true });
  run(esbuild, [
    join(ROOT, 'packages/core/src/cli.ts'),
    '--bundle', '--platform=node', '--format=esm', '--target=node22',
    '--external:ai', '--external:fflate', '--external:hono', '--external:yaml', '--external:zod',
    '--external:@ai-sdk/*', '--external:@hono/*', '--external:@modelcontextprotocol/*',
    `--outfile=${outFile}`, '--legal-comments=none', '--log-level=info',
  ]);
  copyFileSync(join(ROOT, 'packages/core/src/seed-ontology.json'), join(appDir, 'packages/core/dist/seed-ontology.json'));
  writeFileSync(join(appDir, 'package.json'), JSON.stringify({ name: 'subbrain-app', private: true, type: 'module', version: VERSION }, null, 2) + '\n');
}

function installProdDeps(appDir) {
  const deps = {};
  for (const name of PROD_DEPS) deps[name] = resolvedVersion(name);
  const tmp = mkdtempSync(join(tmpdir(), 'subbrain-deps-'));
  writeFileSync(join(tmp, 'package.json'), JSON.stringify({ name: 'subbrain-runtime-deps', private: true, type: 'module', dependencies: deps }, null, 2));
  console.log('→ npm install production dependencies', deps);
  run('npm', ['install', '--omit=dev', '--no-fund', '--no-audit'], { cwd: tmp });
  const native = sh('bash', ['-lc', `find node_modules -name '*.node' -o -name '*.dylib' -o -name '*.dll' 2>/dev/null | head` ], { cwd: tmp }).stdout.trim();
  if (native) throw new Error(`Unexpected native addon in production deps (cannot cross-package):\n${native}`);
  cpSync(join(tmp, 'node_modules'), join(appDir, 'node_modules'), { recursive: true });
  rmSync(join(appDir, 'node_modules', '.bin'), { recursive: true, force: true });
  rmSync(tmp, { recursive: true, force: true });
}

function buildWebAndExtension() {
  if (!existsSync(join(ROOT, 'web/dist/index.html'))) {
    console.log('→ Building web app');
    const pnpm = which('pnpm') ? 'pnpm' : null;
    if (!pnpm) throw new Error('pnpm is required to build the web app');
    run(pnpm, ['--filter', '@subbrain/web', 'build:live']);
  } else {
    console.log('→ Reusing existing web/dist');
  }
  console.log('→ Building Chrome extension');
  const pnpm = which('pnpm') ? 'pnpm' : null;
  run(pnpm, ['--filter', '@subbrain/extension', 'build']);
}

function sha256File(path) {
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}

function downloadNode(target) {
  const fileName = target.node + target.ext;
  const url = `https://nodejs.org/dist/v${NODE_VERSION}/${fileName}`;
  const dest = join(CACHE, fileName);
  mkdirSync(CACHE, { recursive: true });
  if (!existsSync(dest)) {
    console.log('→ Downloading', url);
    run('curl', ['-fsSL', '-o', dest, url]);
  }
  const sumsPath = join(CACHE, `SHASUMS256-${NODE_VERSION}.txt`);
  if (!existsSync(sumsPath)) {
    run('curl', ['-fsSL', '-o', sumsPath, `https://nodejs.org/dist/v${NODE_VERSION}/SHASUMS256.txt`]);
  }
  const line = readFileSync(sumsPath, 'utf8').split('\n').find((l) => l.endsWith('  ' + fileName) || l.endsWith('\t' + fileName));
  if (!line) throw new Error(`No SHA256 for ${fileName} in official SHASUMS256.txt`);
  const expected = line.trim().split(/\s+/)[0];
  const actual = sha256File(dest);
  if (actual !== expected) {
    rmSync(dest, { force: true });
    throw new Error(`SHA256 mismatch for ${fileName}: got ${actual}, expected ${expected}`);
  }
  return dest;
}

function unpackNode(archive, target, runtimeDir) {
  rmSync(runtimeDir, { recursive: true, force: true });
  mkdirSync(runtimeDir, { recursive: true });
  const tmp = mkdtempSync(join(tmpdir(), 'node-unpack-'));
  try {
    if (target.unpack === 'tar.xz') run('tar', ['-xJf', archive, '-C', tmp]);
    else if (target.unpack === 'tar.gz') run('tar', ['-xzf', archive, '-C', tmp]);
    else run('python3', ['-c', 'import sys,zipfile; zipfile.ZipFile(sys.argv[1]).extractall(sys.argv[2])', archive, tmp]);
    const top = readdirSync(tmp).map((n) => join(tmp, n)).find((p) => statSync(p).isDirectory()) ?? tmp;
    if (target.kind === 'win') {
      copyFileSync(join(top, 'node.exe'), join(runtimeDir, 'node.exe'));
      if (existsSync(join(top, 'LICENSE'))) copyFileSync(join(top, 'LICENSE'), join(runtimeDir, 'LICENSE'));
    } else {
      mkdirSync(join(runtimeDir, 'bin'), { recursive: true });
      copyFileSync(join(top, 'bin/node'), join(runtimeDir, 'bin/node'));
      chmodSync(join(runtimeDir, 'bin/node'), 0o755);
      if (existsSync(join(top, 'LICENSE'))) copyFileSync(join(top, 'LICENSE'), join(runtimeDir, 'LICENSE'));
    }
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

function verifyNodeBinary(runtimeDir, target) {
  const bin = target.kind === 'win' ? join(runtimeDir, 'node.exe') : join(runtimeDir, 'bin/node');
  const info = sh('file', ['-b', bin]).stdout.trim();
  const expect = {
    'linux-x64': /ELF 64-bit LSB executable.*x86-64|ELF 64-bit LSB.*x86-64/,
    'darwin-arm64': /Mach-O 64-bit executable arm64|Mach-O 64-bit arm64/,
    'darwin-x64': /Mach-O 64-bit executable x86_64|Mach-O 64-bit x86_64/,
    'win32-x64': /PE32\+ executable.*x86-64|PE32\+ executable \(console\) x86-64|MS-DOS executable/,
  }[target.id];
  // Windows official binary is often "PE32+ executable (console) x86-64" or "MS-DOS executable, COFF" — accept PE32+ x86-64 or 80386
  const ok = expect ? expect.test(info) : true;
  if (!ok && target.id === 'win32-x64' && /PE32\+|x86-64|80386/.test(info)) {
    // ok
  } else if (!ok) {
    throw new Error(`Unexpected node binary for ${target.id}: ${info}`);
  }
  console.log(`  node ${target.id}: ${info}`);
  if (target.kind === 'linux') {
    const r = sh(bin, ['-e', "const {DatabaseSync}=require('node:sqlite'); const d=new DatabaseSync(':memory:'); d.exec(\"CREATE VIRTUAL TABLE t USING fts5(x, tokenize='trigram')\"); d.close(); const v=process.versions.node.split('.').map(Number); if (v[0]<22 || (v[0]===22 && v[1]<16)) process.exit(2); console.log('FTS5 ok, node', process.versions.node);"]);
    process.stdout.write('  ' + r.stdout);
  }
}

const README_TXT = `Subbrain ${VERSION}
==================

한국어 / English

시작 / Start
------------
macOS:  "Subbrain 시작.command" 를 더블클릭하세요.
        (확인되지 않은 개발자 경고: 우클릭 → 열기, 또는 시스템 설정 → 개인정보 보호 및 보안 → 확인 없이 열기)
Windows: "Subbrain 시작.bat" 를 더블클릭하세요.
        (SmartScreen: 추가 정보 → 실행)
Linux:  ./start.sh

종료 / Stop: macOS "Subbrain 종료.command" · Windows "종료.bat" · Linux ./stop.sh

첫 실행에서 ~/.subbrain (Windows: %USERPROFILE%\\.subbrain) 이 만들어지고
브라우저가 http://127.0.0.1:4545 를 엽니다. API 키는 필요 없습니다(오프라인 규칙 분류기).

포트를 바꾸려면 / Change the port
  SUBBRAIN_PORT=4747  (macOS/Linux: 실행 전 export, Windows: set SUBBRAIN_PORT=4747)
데이터 폴더 / Data folder
  SUBBRAIN_HOME, SUBBRAIN_VAULT   기본 볼트는 ~/.subbrain/vault 입니다.
상태 확인 / Health
  http://127.0.0.1:4545/api/v1/health   → {"status":"ok", ...}

포함된 Node.js v${NODE_VERSION} 는 nodejs.org 공식 빌드입니다.
이 앱은 아직 코드 서명이 없습니다(unsigned). MIT License — https://github.com/jephyrus-svg/subbrain
`;

function unixStartScript(kind) {
  const nodeBin = 'runtime/bin/node';
  const open = kind === 'mac'
    ? 'open "$URL" >/dev/null 2>&1 || true'
    : 'xdg-open "$URL" >/dev/null 2>&1 || true';
  const shebang = '#!/bin/bash';
  return `${shebang}
# Subbrain start (double-click on macOS: Subbrain 시작.command)
set -euo pipefail
ROOT="$(cd "$(dirname "$0")" && pwd)"
cd "$ROOT"
PORT="\${SUBBRAIN_PORT:-4545}"
NODE="$ROOT/${nodeBin}"
CLI="$ROOT/app/packages/core/dist/cli.js"
PIDFILE="$ROOT/subbrain.pid"
URL="http://127.0.0.1:\${PORT}"

echo "Subbrain ${VERSION}"
echo "UI: $URL"
echo "Health: $URL/api/v1/health"
echo "Data: \${SUBBRAIN_HOME:-\$HOME/.subbrain}"
echo "Port: change with SUBBRAIN_PORT (default 4545). No API key needed."
echo

if [ ! -x "$NODE" ]; then
  echo "ERROR: bundled Node not found: $NODE" >&2
  exit 1
fi

if [ -f "$PIDFILE" ]; then
  old="$(cat "$PIDFILE" 2>/dev/null || true)"
  if [ -n "\${old}" ] && kill -0 "$old" 2>/dev/null; then
    echo "Already running (pid $old). Opening $URL"
    ${open}
    exit 0
  fi
  rm -f "$PIDFILE"
fi

"$NODE" "$CLI" start --port "$PORT" &
PID=$!
echo "$PID" > "$PIDFILE"
cleanup() { kill "$PID" 2>/dev/null || true; rm -f "$PIDFILE"; }
trap cleanup EXIT INT TERM

ok=0
for i in $(seq 1 60); do
  if "$NODE" -e "fetch(process.argv[1]).then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))" "$URL/api/v1/health"; then
    ok=1
    break
  fi
  if ! kill -0 "$PID" 2>/dev/null; then
    echo "ERROR: Subbrain exited before it became ready." >&2
    exit 1
  fi
  sleep 0.25
done
if [ "$ok" -ne 1 ]; then
  echo "ERROR: timed out waiting for $URL/api/v1/health" >&2
  exit 1
fi

echo "Ready. Opening the browser…"
${open}
echo "Leave this window open while you use Subbrain. Close it (or run the stop script) to quit."
wait "$PID" || true
`;
}

function unixStopScript() {
  return `#!/bin/bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")" && pwd)"
PIDFILE="$ROOT/subbrain.pid"
if [ ! -f "$PIDFILE" ]; then
  echo "Subbrain is not running (no pid file)."
  exit 0
fi
PID="$(cat "$PIDFILE")"
if kill -0 "$PID" 2>/dev/null; then
  kill "$PID" 2>/dev/null || true
  sleep 0.5
  kill -9 "$PID" 2>/dev/null || true
  echo "Stopped Subbrain (pid $PID)."
else
  echo "Subbrain is not running."
fi
rm -f "$PIDFILE"
`;
}

function winStartBat() {
  // CRLF applied later
  return `@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"
if not defined SUBBRAIN_PORT set SUBBRAIN_PORT=4545
set "NODE=%~dp0runtime\\node.exe"
set "CLI=%~dp0app\\packages\\core\\dist\\cli.js"
set "PIDFILE=%~dp0subbrain.pid"
set "URL=http://127.0.0.1:%SUBBRAIN_PORT%"

echo Subbrain ${VERSION}
echo UI: %URL%
echo Health: %URL%/api/v1/health
echo Data: %USERPROFILE%\\.subbrain
echo Port: set SUBBRAIN_PORT=4747  (default 4545). No API key needed.
echo.

if not exist "%NODE%" (
  echo ERROR: bundled Node not found: %NODE%
  pause
  exit /b 1
)

echo Opening the browser in a few seconds…
start "" cmd /c "timeout /t 3 /nobreak >nul & start "" %URL%"
"%NODE%" "%CLI%" start --port %SUBBRAIN_PORT%
endlocal
`;
}

function winStopBat() {
  return `@echo off
chcp 65001 >nul
cd /d "%~dp0"
set "PORT=%SUBBRAIN_PORT%"
if "%PORT%"=="" set PORT=4545
echo Trying to stop Subbrain on port %PORT% …
powershell -NoProfile -Command "Get-NetTCPConnection -LocalPort %PORT% -ErrorAction SilentlyContinue | ForEach-Object { Stop-Process -Id $_.OwningProcess -Force -ErrorAction SilentlyContinue }"
echo Done.
`;
}

function writeLaunchers(pkgDir, kind) {
  writeFileSync(join(pkgDir, 'README.txt'), README_TXT);
  if (kind === 'win') {
    writeFileSync(join(pkgDir, 'Subbrain 시작.bat'), winStartBat().replace(/\n/g, '\r\n'));
    writeFileSync(join(pkgDir, '종료.bat'), winStopBat().replace(/\n/g, '\r\n'));
    writeFileSync(join(pkgDir, 'start.bat'), winStartBat().replace(/\n/g, '\r\n'));
    writeFileSync(join(pkgDir, 'stop.bat'), winStopBat().replace(/\n/g, '\r\n'));
  } else if (kind === 'mac') {
    const start = unixStartScript('mac');
    const stop = unixStopScript();
    for (const [name, body] of [
      ['Subbrain 시작.command', start],
      ['Subbrain 종료.command', stop],
      ['start.command', start],
      ['stop.command', stop],
    ]) {
      writeFileSync(join(pkgDir, name), body);
      chmodSync(join(pkgDir, name), 0o755);
    }
  } else {
    writeFileSync(join(pkgDir, 'start.sh'), unixStartScript('linux'));
    writeFileSync(join(pkgDir, 'stop.sh'), unixStopScript());
    chmodSync(join(pkgDir, 'start.sh'), 0o755);
    chmodSync(join(pkgDir, 'stop.sh'), 0o755);
  }
}

function pythonZip(srcDir, destZip, execGlobs) {
  // Create a zip whose top-level folder is the name of srcDir. Preserve +x on listed relative paths.
  const script = `
import os, sys, zipfile, stat
src, dest = sys.argv[1], sys.argv[2]
exec_names = set(sys.argv[3].split('|') if sys.argv[3] else [])
base = os.path.basename(os.path.abspath(src))
parent = os.path.dirname(os.path.abspath(src))
with zipfile.ZipFile(dest, 'w', compression=zipfile.ZIP_DEFLATED, compresslevel=9) as z:
    for root, dirs, files in os.walk(src):
        dirs.sort(); files.sort()
        for fn in files:
            path = os.path.join(root, fn)
            if not os.path.isfile(path): continue
            rel = os.path.join(base, os.path.relpath(path, src)).replace('\\\\', '/')
            st = os.stat(path)
            info = zipfile.ZipInfo(rel, date_time=__import__('time').localtime(st.st_mtime)[:6])
            info.compress_type = zipfile.ZIP_DEFLATED
            info.create_system = 3
            mode = stat.S_IMODE(st.st_mode)
            # mark executables
            name = os.path.basename(fn)
            rel_posix = os.path.relpath(path, src).replace('\\\\', '/')
            executable = bool(mode & 0o111) or name in exec_names or rel_posix in exec_names or '/bin/node' in rel_posix.replace('\\\\','/')
            info.external_attr = ((0o100755 if executable else 0o100644) << 16)
            with open(path, 'rb') as f:
                z.writestr(info, f.read())
print('wrote', dest, 'files', len(z.infolist()) if False else '')
`;
  run('python3', ['-c', script, srcDir, destZip, (execGlobs || []).join('|')]);
}

function tarGz(srcDir, dest) {
  const tmp = dest + '.partial';
  const r = spawnSync('tar', ['-czf', tmp, '-C', dirname(srcDir), basename(srcDir)], { cwd: ROOT, stdio: 'inherit' });
  // GNU tar exits 1 if a file's metadata changed while reading (harmless here).
  if (r.status !== 0 && r.status !== 1) throw new Error(`tar failed (${r.status})`);
  if (!existsSync(tmp) || statSync(tmp).size < 1024) throw new Error('tar produced an empty archive');
  rmSync(dest, { force: true });
  const mv = spawnSync('mv', [tmp, dest]);
  if (mv.status !== 0) throw new Error('failed to move tarball into place');
}

function zipExtension(dest) {
  const dist = join(ROOT, 'extension/dist');
  if (!existsSync(join(dist, 'manifest.json'))) throw new Error('extension/dist missing — build failed');
  const tmp = mkdtempSync(join(tmpdir(), 'sb-ext-'));
  const folder = join(tmp, 'subbrain-extension');
  mkdirSync(folder);
  for (const name of readdirSync(dist)) {
    if (name.endsWith('.map')) continue;
    const s = join(dist, name);
    if (statSync(s).isDirectory()) cpSync(s, join(folder, name), { recursive: true });
    else copyFileSync(s, join(folder, name));
  }
  pythonZip(folder, dest, []);
  rmSync(tmp, { recursive: true, force: true });
}

function assemble(target, appTemplate, destArchive) {
  const pkgName = 'subbrain';
  const pkgDir = join(STAGING, target.id, pkgName);
  rmSync(join(STAGING, target.id), { recursive: true, force: true });
  mkdirSync(pkgDir, { recursive: true });
  cpSync(appTemplate, join(pkgDir, 'app'), { recursive: true });
  unpackNode(downloadNode(target), target, join(pkgDir, 'runtime'));
  verifyNodeBinary(join(pkgDir, 'runtime'), target);
  writeLaunchers(pkgDir, target.kind);
  mkdirSync(dirname(destArchive), { recursive: true });
  if (target.kind === 'linux') tarGz(pkgDir, destArchive);
  else pythonZip(pkgDir, destArchive, ['Subbrain 시작.command', 'Subbrain 종료.command', 'start.command', 'stop.command', 'start.sh', 'stop.sh']);
  console.log('→', destArchive, (statSync(destArchive).size / 1e6).toFixed(1) + ' MB');
}

async function main() {
  mkdirSync(OUT, { recursive: true });
  mkdirSync(CACHE, { recursive: true });
  console.log(`Packaging Subbrain ${VERSION} (Node v${NODE_VERSION}) → ${OUT}`);

  if (!existsSync(join(ROOT, 'node_modules'))) throw new Error('Run pnpm install first');
  buildWebAndExtension();

  const appTemplate = join(STAGING, '_app');
  rmSync(STAGING, { recursive: true, force: true });
  mkdirSync(appTemplate, { recursive: true });
  bundleCli(appTemplate);
  installProdDeps(appTemplate);
  mkdirSync(join(appTemplate, 'web'), { recursive: true });
  cpSync(join(ROOT, 'web/dist'), join(appTemplate, 'web/dist'), { recursive: true });

  const artifacts = [];
  for (const target of TARGETS) {
    const ext = target.kind === 'linux' ? '.tar.gz' : '.zip';
    const dest = join(OUT, `subbrain-${VERSION}-${target.id}${ext}`);
    assemble(target, appTemplate, dest);
    artifacts.push(dest);
  }
  const extZip = join(OUT, `subbrain-extension-${VERSION}.zip`);
  zipExtension(extZip);
  artifacts.push(extZip);

  const sums = artifacts.map((f) => `${sha256File(f)}  ${basename(f)}`).join('\n') + '\n';
  const sumsPath = join(OUT, `SHA256SUMS-${VERSION}.txt`);
  writeFileSync(sumsPath, sums);
  artifacts.push(sumsPath);
  console.log('\nArtifacts:');
  for (const f of artifacts) console.log(`  ${basename(f)}  ${(statSync(f).size / 1e6).toFixed(1)} MB`);
  console.log('\nDone.');
}

main().catch((e) => { console.error(e); process.exit(1); });
