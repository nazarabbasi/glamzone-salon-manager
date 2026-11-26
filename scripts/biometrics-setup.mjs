/**
 * Prepares the fingerprint matcher that is shipped with Glamzone (developer machine only).
 *
 *   node scripts/biometrics-setup.mjs
 *
 * Produces resources/biometrics/{lib,build,runtime,licenses,manifest.json} (all git-ignored):
 *   - lib/       SourceAFIS 3.18.1 and its 13 dependencies, downloaded from Maven Central and
 *                checked against the SHA-256 values pinned below
 *   - build/     the compiled helper (resources/biometrics/src/AfisHelper.java), Java 21 bytecode
 *   - runtime/   a minimal Java runtime (Eclipse Temurin 21, only java.base + java.desktop) made with
 *                jlink, including its legal/ notices
 *   - licenses/  licence and NOTICE files of every bundled component
 *
 * Needs internet once (Maven Central + Adoptium). The installed app never downloads anything.
 * The JDK is cached outside the project, in <workspace>\Temp\build-cache (e.g. E:\Glamzone\Temp\build-cache).
 */
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const BIO = join(ROOT, 'resources', 'biometrics')
// The development workspace's Temp folder (e.g. E:\Glamzone\Temp\build-cache), not C:.
const CACHE = resolve(process.env.GLAMZONE_BUILD_CACHE || join(ROOT, '..', 'Temp', 'build-cache'))

const MAVEN = 'https://repo1.maven.org/maven2'
/** group:artifact:version -> SHA-256 (verified against Maven Central's SHA-1 when first pinned, 2026-11-18). */
const JARS = {
  'com.machinezoo.sourceafis:sourceafis:3.18.1': '850582c842a7c7bf4ab87d8e8785674d9e092eb379a021d46bc053d2fc6028c0',
  'com.machinezoo.stagean:stagean:1.3.0': '19a77e39c6db01950c6caedc72323995f4be38368a16f72ffce5ea49ef3c7650',
  'com.machinezoo.closeablescope:closeablescope:1.0.1': '3e3554e56a831a68e168ee0e267b7e5ede9a9623c5814065888de49de0debfc8',
  'com.machinezoo.noexception:noexception:1.9.1': '29b002c8ccb17e73f06e2a237b083a38ca8e83cf833e0483c2366ff492965a8d',
  'com.machinezoo.fingerprintio:fingerprintio:1.3.1': '2c2b1e3a35eb12317a75966e2b33e27d68d6b79e21120de8220f9fb20b20429c',
  'it.unimi.dsi:fastutil:8.5.12': 'b5543ee08d062d551cf0a5c9bc0fb70588b0382079029ba48941fa9c9be8a5d4',
  'commons-io:commons-io:2.15.0': 'a328dad730921d197b6a9b195dffa00e41c974c2dac8fe37e84d31706bca7792',
  'com.google.code.gson:gson:2.10.1': '4241c14a7727c34feea6507ec801318a3d4a90f070e4525681079fb94ee4c593',
  'com.fasterxml.jackson.core:jackson-databind:2.15.3': 'c3c53333a2172a80678bda1803e39cff45bec6ae3e9c7d4f44a81ec4e2ab18dc',
  'com.fasterxml.jackson.core:jackson-core:2.15.3': '51fab7aad51ed588482edc507fd542747936c5094d1ab76ed21ddb63b96b610d',
  'com.fasterxml.jackson.core:jackson-annotations:2.15.3': 'aae865c3d88256d61b11523cb1e88bd48d5b9ad5855fa1fc859504fd2204708a',
  'com.fasterxml.jackson.dataformat:jackson-dataformat-cbor:2.15.3': 'b8c7ae4a9d82e3fd0aecfd4599f42eaf503d0faf99e2f97abfb8b2c33bc09da7',
  'com.github.mhshams:jnbis:2.1.2': '275046559dbfcf11adf0811fcc71646627f00964b8421029b2d1e8340b292fe5',
  'org.slf4j:slf4j-api:2.0.9': '0818930dc8d7debb403204611691da58e49d42c50b6ffcfdce02dadb7c3c2b6c'
}
/** Eclipse Temurin 21 LTS JDK (GPLv2 with Classpath Exception), Windows x64 — only used to build the runtime. */
const JDK = {
  release: 'jdk-21.0.13+9',
  url: 'https://github.com/adoptium/temurin21-binaries/releases/download/jdk-21.0.13%2B9/OpenJDK21U-jdk_x64_windows_hotspot_21.0.13_9.zip',
  sha256: 'a4dbaa05fca4bd89d84584e58c459bd732efebb1722af80ab13c6516832004f9'
}
const LICENSES = {
  'Apache-2.0': ['sourceafis', 'stagean', 'closeablescope', 'noexception', 'fingerprintio', 'fastutil', 'commons-io', 'gson', 'jackson-databind', 'jackson-core', 'jackson-annotations', 'jackson-dataformat-cbor', 'jnbis'],
  MIT: ['slf4j-api']
}

const sha256 = (buf) => createHash('sha256').update(buf).digest('hex')
async function download(url) {
  const res = await fetch(url, { redirect: 'follow' })
  if (!res.ok) throw new Error(`Download failed (${res.status}): ${url}`)
  return Buffer.from(await res.arrayBuffer())
}
const log = (...a) => console.log('[biometrics]', ...a)
// Windows' own tar (bsdtar) understands zip files and drive letters; Git's GNU tar does not.
const WINDOWS_TAR = join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe')
const TAR = existsSync(WINDOWS_TAR) ? WINDOWS_TAR : 'tar'

async function main() {
  mkdirSync(CACHE, { recursive: true })

  // 1. JDK (cached, verified)
  const jdkZip = join(CACHE, `${JDK.release}.zip`)
  if (!existsSync(jdkZip) || sha256(readFileSync(jdkZip)) !== JDK.sha256) {
    log('downloading', JDK.release, '(~205 MB, once)')
    const buf = await download(JDK.url)
    if (sha256(buf) !== JDK.sha256) throw new Error('JDK checksum mismatch — refusing to use it')
    writeFileSync(jdkZip, buf)
  }
  const jdkDir = join(CACHE, JDK.release)
  if (!existsSync(join(jdkDir, 'bin', 'jlink.exe'))) {
    log('extracting JDK')
    execFileSync(TAR, ['-xf', jdkZip, '-C', CACHE], { stdio: 'inherit' })
  }
  const bin = (t) => join(jdkDir, 'bin', `${t}.exe`)

  // 2. Jars (verified)
  const libDir = join(BIO, 'lib')
  rmSync(libDir, { recursive: true, force: true })
  mkdirSync(libDir, { recursive: true })
  const jarFiles = []
  for (const [coord, expected] of Object.entries(JARS)) {
    const [g, a, v] = coord.split(':')
    const file = `${a}-${v}.jar`
    const cached = join(CACHE, 'jars', file)
    let buf = existsSync(cached) ? readFileSync(cached) : null
    if (!buf || sha256(buf) !== expected) {
      log('downloading', coord)
      buf = await download(`${MAVEN}/${g.replace(/\./g, '/')}/${a}/${v}/${file}`)
      if (sha256(buf) !== expected) throw new Error(`Checksum mismatch for ${coord} — refusing to use it`)
      mkdirSync(dirname(cached), { recursive: true })
      writeFileSync(cached, buf)
    }
    writeFileSync(join(libDir, file), buf)
    jarFiles.push(file)
  }

  // 3. Compile the helper for Java 21
  const buildDir = join(BIO, 'build')
  rmSync(buildDir, { recursive: true, force: true })
  log('compiling AfisHelper')
  execFileSync(bin('javac'), ['--release', '21', '-encoding', 'UTF-8', '-d', buildDir, '-cp', join(libDir, '*'), join(BIO, 'src', 'AfisHelper.java')], { stdio: 'inherit' })

  // 4. Minimal runtime. Uncompressed modules: the installer's LZMA compresses them far better
  //    (measured: +17 MB installer instead of +30 MB).
  const rtDir = join(BIO, 'runtime')
  rmSync(rtDir, { recursive: true, force: true })
  log('building Java runtime (java.base, java.desktop)')
  execFileSync(bin('jlink'), ['--add-modules', 'java.base,java.desktop', '--strip-debug', '--no-header-files', '--no-man-pages', '--compress=zip-0', '--output', rtDir], { stdio: 'inherit' })

  // 5. Licence files of every bundled component
  const licDir = join(BIO, 'licenses')
  rmSync(licDir, { recursive: true, force: true })
  mkdirSync(licDir, { recursive: true })
  for (const file of jarFiles) {
    const dest = join(licDir, file.replace(/\.jar$/, ''))
    mkdirSync(dest, { recursive: true })
    try {
      execFileSync(TAR, ['-xf', join(libDir, file), '-C', dest, '--include', 'META-INF/LICENSE*', '--include', 'META-INF/NOTICE*'], { stdio: 'ignore' })
    } catch {
      /* jar has no licence files of its own; the licence text below covers it */
    }
  }
  // Full licence texts (taken from the jars that ship them).
  const findIn = (dir, re) => {
    const stack = [dir]
    while (stack.length) {
      const d = stack.pop()
      for (const e of readdirSync(d, { withFileTypes: true })) {
        const p = join(d, e.name)
        if (e.isDirectory()) stack.push(p)
        else if (re.test(e.name)) return p
      }
    }
    return null
  }
  const apache = findIn(join(licDir, 'commons-io-2.15.0'), /^LICENSE/i)
  const mit = findIn(join(licDir, 'slf4j-api-2.0.9'), /^LICENSE/i)
  if (!apache || !mit) throw new Error('Could not find the Apache-2.0 / MIT licence texts in the jars')
  cpSync(apache, join(licDir, 'APACHE-2.0.txt'))
  cpSync(mit, join(licDir, 'MIT-slf4j.txt'))
  for (const pkg of ['fingerprint', 'websdk']) {
    const f = join(ROOT, 'node_modules', '@digitalpersona', pkg, 'LICENSE')
    if (existsSync(f)) cpSync(f, join(licDir, `MIT-digitalpersona-${pkg}.txt`))
  }

  // 6. Manifest (checked by the app at start-up)
  const manifest = {
    engine: 'sourceafis-3.18.1-java',
    dpi: 700,
    builtAt: new Date().toISOString(),
    jdk: JDK.release,
    jars: Object.fromEntries(Object.entries(JARS).map(([c, h]) => [c, h])),
    licenses: LICENSES
  }
  writeFileSync(join(BIO, 'manifest.json'), JSON.stringify(manifest, null, 2))
  log('done →', BIO)
}

main().catch((err) => {
  console.error('[biometrics] FAILED:', err.message)
  process.exit(1)
})
