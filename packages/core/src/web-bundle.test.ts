import { execFileSync, spawnSync } from "node:child_process";
import { createHash, generateKeyPairSync, type KeyObject } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { checkWebBundle, readUpdateKey, readWebBundleInfo, signWebBundle, webBundleMessage } from "./web-bundle";

// Throwaway test keys only: made fresh on every run, never written outside the temp folder below.
const pair = () => generateKeyPairSync("ed25519");
const rawPublic = (k: KeyObject) => Buffer.from(k.export({ format: "jwk" }).x!, "base64url").toString("base64");
const asCryptoKey = (k: KeyObject) => k.toCryptoKey("Ed25519", false, ["sign"]);
const { publicKey, privateKey } = pair();
const PUB = rawPublic(publicKey);
const SHA = "a".repeat(64);

describe("phone update signatures (S7b)", () => {
  it("accepts a bundle signed with the shop key", async () => {
    const sig = await signWebBundle({ version: "0.2.18", sha256: SHA }, asCryptoKey(privateKey));
    expect(await checkWebBundle({ version: "0.2.18", sha256: SHA, sig }, PUB)).toBe("ok");
  });

  it("refuses a changed checksum, a changed version, another key, or a missing or broken signature", async () => {
    const sig = await signWebBundle({ version: "0.2.18", sha256: SHA }, asCryptoKey(privateKey));
    expect(await checkWebBundle({ version: "0.2.18", sha256: "b".repeat(64), sig }, PUB)).toBe("bad");
    expect(await checkWebBundle({ version: "0.2.19", sha256: SHA, sig }, PUB)).toBe("bad");
    expect(await checkWebBundle({ version: "0.2.18", sha256: SHA, sig }, rawPublic(pair().publicKey))).toBe("bad");
    expect(await checkWebBundle({ version: "0.2.18", sha256: SHA }, PUB)).toBe("bad");
    expect(await checkWebBundle({ version: "0.2.18", sha256: SHA, sig: "not base64!" }, PUB)).toBe("bad");
    expect(await checkWebBundle({ version: "0.2.18", sha256: SHA, sig: sig.slice(0, 20) }, PUB)).toBe("bad");
    const other = await signWebBundle({ version: "0.2.18", sha256: SHA }, asCryptoKey(pair().privateKey));
    expect(await checkWebBundle({ version: "0.2.18", sha256: SHA, sig: other }, PUB)).toBe("bad");
  });

  it("refuses everything when the built-in key itself is broken", async () => {
    const sig = await signWebBundle({ version: "0.2.18", sha256: SHA }, asCryptoKey(privateKey));
    expect(await checkWebBundle({ version: "0.2.18", sha256: SHA, sig }, "abc")).toBe("bad");
    expect(await checkWebBundle({ version: "0.2.18", sha256: SHA, sig }, "%%%%")).toBe("bad");
  });

  it("keeps today's checksum-only check while the app holds no key", async () => {
    expect(await checkWebBundle({ version: "0.2.18", sha256: SHA }, "")).toBe("no-key");
  });

  it("reads web.json strictly (plain version, lowercase sha256, optional signature)", () => {
    expect(readWebBundleInfo({ version: "0.2.18", sha256: SHA })).toEqual({ version: "0.2.18", sha256: SHA });
    expect(readWebBundleInfo({ version: "0.2.18", sha256: SHA, sig: "eA==" })).toEqual({ version: "0.2.18", sha256: SHA, sig: "eA==" });
    expect(readWebBundleInfo(null)).toBeNull();
    expect(readWebBundleInfo("x")).toBeNull();
    expect(readWebBundleInfo({ version: "../0.2.18", sha256: SHA })).toBeNull();
    expect(readWebBundleInfo({ version: "0.2.18", sha256: SHA.toUpperCase() })).toBeNull();
    expect(readWebBundleInfo({ version: "0.2.18", sha256: SHA.slice(1) })).toBeNull();
    expect(readWebBundleInfo({ version: "0.2.18", sha256: SHA, sig: 5 })).toBeNull();
  });

  it("signs the version and checksum together, under a fixed label", () => {
    expect(new TextDecoder().decode(webBundleMessage({ version: "0.2.18", sha256: SHA }))).toBe(`jeep-city web.zip v1\n0.2.18\n${SHA}`);
  });

  it("reads the key file: comments and blank lines are skipped, empty means no key yet", () => {
    expect(readUpdateKey("# comment\n\n")).toBe("");
    expect(readUpdateKey(`# comment\n  ${PUB}  \n`)).toBe(PUB);
  });

  it("the committed key file is empty or holds one valid public key", async () => {
    const key = readUpdateKey(readFileSync(fileURLToPath(new URL("../../../apps/client/src/web-update-key.txt", import.meta.url)), "utf8"));
    if (key) expect(Buffer.from(key, "base64")).toHaveLength(32);
  });
});

describe("the CI script that writes web.json (S7b)", () => {
  const script = fileURLToPath(new URL("../../../apps/mobile/scripts/web-bundle.mjs", import.meta.url));
  const dir = mkdtempSync(join(tmpdir(), "jc-web-bundle-"));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  const zip = join(dir, "web.zip");
  writeFileSync(zip, "pretend zip");
  const zipSha = createHash("sha256").update("pretend zip").digest("hex");
  const keyFile = join(dir, "key.txt");
  const pem = privateKey.export({ format: "pem", type: "pkcs8" }).toString();
  const run = (env: Record<string, string>, pub: string) => {
    writeFileSync(keyFile, `# test key\n${pub}\n`);
    const out = join(dir, "web.json");
    rmSync(out, { force: true });
    const { GITHUB_REF: _r, WEB_UPDATE_SIGNING_KEY: _k, ...base } = process.env;
    const r = spawnSync(process.execPath, [script, zip, out, "--public-key", keyFile, "--version", "0.2.18"], { env: { ...base, ...env }, encoding: "utf8" });
    let json: unknown = null;
    try { json = JSON.parse(readFileSync(out, "utf8")); } catch { /* not written */ }
    return { code: r.status, log: r.stdout + r.stderr, json };
  };

  it("signs with the key from the secret, and phones with the matching key accept it", async () => {
    const r = run({ WEB_UPDATE_SIGNING_KEY: pem, GITHUB_REF: "refs/tags/v0.2.18" }, PUB);
    expect(r.code).toBe(0);
    const info = readWebBundleInfo(r.json)!;
    expect(info).toMatchObject({ version: "0.2.18", sha256: zipSha });
    expect(await checkWebBundle(info, PUB)).toBe("ok");
  });

  it("an ordinary push without the secret still passes, unsigned, with a warning", () => {
    const r = run({ GITHUB_REF: "refs/heads/main" }, "");
    expect(r.code).toBe(0);
    expect(r.log).toContain("::warning::");
    expect(r.json).toEqual({ version: "0.2.18", sha256: zipSha });
  });

  it("a release tag without the secret fails", () => {
    const r = run({ GITHUB_REF: "refs/tags/v0.2.18" }, PUB);
    expect(r.code).not.toBe(0);
    expect(r.log).toContain("::error::");
    expect(r.json).toBeNull();
  });

  it("a release tag with the secret but no public key in the app fails (phones would not check)", () => {
    const r = run({ WEB_UPDATE_SIGNING_KEY: pem, GITHUB_REF: "refs/tags/v0.2.18" }, "");
    expect(r.code).not.toBe(0);
    expect(r.json).toBeNull();
  });

  it("a secret that does not match the app's public key fails, even on a normal push", () => {
    const r = run({ WEB_UPDATE_SIGNING_KEY: pem, GITHUB_REF: "refs/heads/main" }, rawPublic(pair().publicKey));
    expect(r.code).not.toBe(0);
    expect(r.log).toContain("::error::");
    expect(r.json).toBeNull();
  });

  it("prints the public half of a private key for the app's key file", () => {
    const pemFile = join(dir, "test.pem");
    writeFileSync(pemFile, pem);
    expect(execFileSync(process.execPath, [script, "public-key", pemFile], { encoding: "utf8" }).trim()).toBe(PUB);
  });
});
