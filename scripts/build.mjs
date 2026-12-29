// Builds chess-arena-admin-worker.zip from the static site in site/.
// The zip has all files at the top level so Cloudflare's
// "Deployments -> Upload static files" accepts it directly.
// Usage: node scripts/build.mjs
import { readdir, readFile, writeFile, stat } from "node:fs/promises";
import { createHash } from "node:crypto";
import { deflateRawSync } from "node:zlib";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const siteDir = path.join(root, "site");
const outFile = path.join(root, "chess-arena-admin-worker.zip");

const REQUIRED = [
  "index.html", "style.css", "bot.js", "offline1v1.js", "script.js",
  "admin-addon.js", "groups.js", "moderation.js", "admin/index.html", "admin/admin.css", "admin/admin.js"
];

async function walk(dir, base = "") {
  const out = [];
  for (const entry of (await readdir(dir, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
    const rel = base ? `${base}/${entry.name}` : entry.name;
    if (entry.isDirectory()) out.push(...(await walk(path.join(dir, entry.name), rel)));
    else if (entry.isFile()) out.push(rel);
  }
  return out;
}

const files = await walk(siteDir);
for (const name of REQUIRED) {
  if (!files.includes(name)) throw new Error(`Missing required file in site/: ${name}`);
}
for (const name of files) {
  if (name.startsWith(".") || name.includes("..") || name.includes("\\")) throw new Error(`Bad file name: ${name}`);
}

const indexHtml = await readFile(path.join(siteDir, "index.html"), "utf8");
if (!indexHtml.includes('<script src="admin-addon.js"></script>')) throw new Error("site/index.html does not load admin-addon.js");
if (!indexHtml.includes('<script src="groups.js"></script>')) throw new Error("site/index.html does not load groups.js");
const scriptJs = await readFile(path.join(siteDir, "script.js"), "utf8");
if (!scriptJs.includes("finished online games only")) throw new Error("site/script.js does not limit the groups hook to online games");
const offlineJs = await readFile(path.join(siteDir, "offline1v1.js"), "utf8");
if (!offlineJs.includes('mode: "offline1v1"')) throw new Error("site/offline1v1.js does not report Offline 1v1 results");
const adminHtml = await readFile(path.join(siteDir, "admin/index.html"), "utf8");
for (const needle of ['href="../style.css"', 'href="admin.css"', 'src="../moderation.js"', 'src="admin.js"', 'id="gate"', 'id="adminList"', 'data-tab="admins"']) {
  if (!adminHtml.includes(needle)) throw new Error(`site/admin/index.html is missing ${needle}`);
}

const CRC_TABLE = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  CRC_TABLE[n] = c >>> 0;
}
function crc32(buf) {
  let c = 0xffffffff;
  for (const byte of buf) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

// Fixed timestamp keeps the zip byte-for-byte reproducible (2026-12-28 00:00 UTC).
const DOS_TIME = 0;
const DOS_DATE = ((2026 - 1980) << 9) | (12 << 5) | 28;

function makeZip(entries) {
  const parts = [];
  const central = [];
  let offset = 0;
  for (const { name, data } of entries) {
    const nameBuf = Buffer.from(name, "utf8");
    const deflated = deflateRawSync(data, { level: 9 });
    const useDeflate = deflated.length < data.length;
    const body = useDeflate ? deflated : data;
    const method = useDeflate ? 8 : 0;
    const crc = crc32(data);

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(DOS_TIME, 10);
    local.writeUInt16LE(DOS_DATE, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    parts.push(local, nameBuf, body);

    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(0x0314, 4);
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(0, 8);
    cd.writeUInt16LE(method, 10);
    cd.writeUInt16LE(DOS_TIME, 12);
    cd.writeUInt16LE(DOS_DATE, 14);
    cd.writeUInt32LE(crc, 16);
    cd.writeUInt32LE(body.length, 20);
    cd.writeUInt32LE(data.length, 24);
    cd.writeUInt16LE(nameBuf.length, 28);
    cd.writeUInt16LE(0, 30);
    cd.writeUInt16LE(0, 32);
    cd.writeUInt16LE(0, 34);
    cd.writeUInt16LE(0, 36);
    cd.writeUInt32LE(0, 38);
    cd.writeUInt32LE(offset, 42);
    central.push(cd, nameBuf);

    offset += local.length + nameBuf.length + body.length;
  }
  const centralBuf = Buffer.concat(central);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);
  return Buffer.concat([...parts, centralBuf, eocd]);
}

const entries = [];
console.log("Files in zip:");
for (const name of files) {
  const full = path.join(siteDir, name);
  const data = await readFile(full);
  entries.push({ name, data });
  console.log(`  ${name.padEnd(22)} ${String(data.length).padStart(8)} bytes`);
}
const zip = makeZip(entries);
await writeFile(outFile, zip);
const sha = createHash("sha256").update(zip).digest("hex");
const st = await stat(outFile);
console.log(`\nBuilt ${path.basename(outFile)}: ${st.size} bytes, sha256 ${sha}`);
