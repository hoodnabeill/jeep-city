#!/usr/bin/env node
/**
 * Writes web.json for the phone updates (S7b): {version, sha256, sig}. Run by CI (.github/workflows/apps.yml).
 *   node apps/mobile/scripts/web-bundle.mjs <web.zip> <web.json> [--public-key <file>] [--version <x.y.z>]
 *   node apps/mobile/scripts/web-bundle.mjs public-key <private-key.pem>   prints the public half for the key file
 * The private key comes from the environment (WEB_UPDATE_SIGNING_KEY, PEM), never from a file in the repository.
 * - No secret on an ordinary push: a warning, and an unsigned web.json (keeps CI green before the key exists).
 * - No secret, or no public key in the app, on a release tag (refs/tags/v*): fails, so no unsigned release ships.
 * - A secret that does not match the app's public key: fails on any build (every phone would refuse the update).
 */
import { createHash, createPrivateKey, createPublicKey } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { checkWebBundle, readUpdateKey, signWebBundle } from "../../../packages/core/src/web-bundle.ts";

const root = (p) => fileURLToPath(new URL(`../../../${p}`, import.meta.url));
const fail = (msg) => { console.log(`::error::${msg}`); process.exit(1); };
const warn = (msg) => console.log(`::warning::${msg}`);
const rawPublicKey = (key) => Buffer.from(createPublicKey(key).export({ format: "jwk" }).x, "base64url").toString("base64");

const args = process.argv.slice(2);
if (args[0] === "public-key") {
  if (!args[1]) fail("usage: web-bundle.mjs public-key <private-key.pem>");
  console.log(rawPublicKey(createPrivateKey(readFileSync(args[1], "utf8"))));
  process.exit(0);
}

const option = (name) => { const i = args.indexOf(name); return i >= 0 ? args.splice(i, 2)[1] : undefined; };
const keyFile = option("--public-key") ?? root("apps/client/src/web-update-key.txt");
const version = option("--version") ?? JSON.parse(readFileSync(root("apps/client/package.json"), "utf8")).version;
const [zipPath, outPath] = args;
if (!zipPath || !outPath) fail("usage: web-bundle.mjs <web.zip> <web.json> [--public-key <file>] [--version <x.y.z>]");

const release = (process.env.GITHUB_REF ?? "").startsWith("refs/tags/v");
const publicKey = readUpdateKey(readFileSync(keyFile, "utf8"));
const secret = (process.env.WEB_UPDATE_SIGNING_KEY ?? "").trim();
const info = { version, sha256: createHash("sha256").update(readFileSync(zipPath)).digest("hex") };

if (!secret) {
  if (release) fail("Phone update not signed: add the WEB_UPDATE_SIGNING_KEY secret before tagging a release.");
  warn("Phone update left unsigned: WEB_UPDATE_SIGNING_KEY is not set (fine for a test build, not for a release).");
  writeFileSync(outPath, JSON.stringify(info));
  process.exit(0);
}

let privateKey;
try {
  privateKey = createPrivateKey(secret).toCryptoKey("Ed25519", false, ["sign"]);
} catch {
  fail("WEB_UPDATE_SIGNING_KEY is not an Ed25519 private key in PEM form.");
}
const sig = await signWebBundle(info, privateKey);
if (!publicKey) {
  if (release) fail(`The app holds no public key, so phones would not check this release: put ${rawPublicKey(createPrivateKey(secret))} in apps/client/src/web-update-key.txt.`);
  warn("Phone update signed, but the app holds no public key yet, so phones do not check it.");
} else if ((await checkWebBundle({ ...info, sig }, publicKey)) !== "ok") {
  fail("WEB_UPDATE_SIGNING_KEY does not match the public key in apps/client/src/web-update-key.txt: every phone would refuse this update.");
}
writeFileSync(outPath, JSON.stringify({ ...info, sig }));
console.log(`web.json: ${info.version}, signed`);
