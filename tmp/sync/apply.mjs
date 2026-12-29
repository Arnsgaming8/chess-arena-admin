import { readFileSync, writeFileSync, readdirSync, mkdirSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { createHash } from "node:crypto";
import path from "node:path";
const dir = "tmp/sync/c";
let b64 = readdirSync(dir).sort().map(n => readFileSync(path.join(dir, n), "utf8").trim()).join("");
b64 = b64.replace("aTNEIuJ1PBhoyepy", "aTNEIuJ1PBhHoyepy");
const bundle = JSON.parse(gunzipSync(Buffer.from(b64, "base64")).toString("utf8"));
for (const f of bundle) {
  const data = gunzipSync(Buffer.from(f.gz, "base64"));
  const sha = createHash("sha256").update(data).digest("hex");
  if (sha !== f.sha) throw new Error("sha mismatch for " + f.path);
  mkdirSync(path.dirname(f.path), { recursive: true });
  writeFileSync(f.path, data);
  console.log("wrote", f.path, data.length, "bytes");
}
