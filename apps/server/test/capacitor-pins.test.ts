/**
 * The native plugins are pinned twice: apps/mobile (what `cap sync` builds into the app) and apps/client (where the JS imports
 * them). apps/mobile is the source of truth. A plugin bumped in one and not the other would ship web code calling native code
 * of another version, so `npm test` (and CI) fails until both say the same version.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

type Pkg = { dependencies?: Record<string, string>; devDependencies?: Record<string, string> };
const NATIVE = /^@(capacitor|capacitor-community|capacitor-mlkit|capgo)\//;
const read = (app: string): Pkg => JSON.parse(readFileSync(fileURLToPath(new URL(`../../${app}/package.json`, import.meta.url)), "utf8"));
const deps = (p: Pkg) => ({ ...p.devDependencies, ...p.dependencies });

/** One line per native plugin of the client that the mobile app lacks or pins at another version. */
function pinMismatches(client: Pkg, mobile: Pkg): string[] {
  const c = deps(client), m = deps(mobile);
  return Object.keys(c).filter((name) => NATIVE.test(name)).sort().flatMap((name) =>
    m[name] === undefined ? [`${name}: ${c[name]} in apps/client, missing from apps/mobile`]
      : m[name] !== c[name] ? [`${name}: ${c[name]} in apps/client, ${m[name]} in apps/mobile (the source of truth)`] : []);
}

describe("Capacitor plugin pins", () => {
  it("finds a plugin pinned at another version, or missing from the mobile app", () => {
    const mobile = { dependencies: { "@capacitor/app": "8.1.2", "@capacitor/core": "8.6.0" } };
    expect(pinMismatches({ dependencies: { "@capacitor/app": "8.1.2", "@capacitor/core": "8.6.0", react: "19.0.0" } }, mobile)).toEqual([]);
    expect(pinMismatches({ dependencies: { "@capacitor/app": "8.1.3", "@capgo/capacitor-updater": "8.54.2" } }, mobile)).toEqual([
      "@capacitor/app: 8.1.3 in apps/client, 8.1.2 in apps/mobile (the source of truth)",
      "@capgo/capacitor-updater: 8.54.2 in apps/client, missing from apps/mobile",
    ]);
  });

  it("apps/client pins every native plugin at the version apps/mobile builds", () => {
    const client = read("client");
    expect(Object.keys(deps(client)).some((n) => NATIVE.test(n))).toBe(true); // the check reads the real file
    expect(pinMismatches(client, read("mobile"))).toEqual([]);
  });
});
