import { describe, expect, it } from "vitest";
import { appServers, isSafeServer, SERVER_ADDRESS_MSG } from "./index";

const BUILT_IN = ["https://lan.jeepcity-system.com/api", "https://app.jeepcity-system.com/api"];

describe("server addresses never carry passwords in the clear (S7a, D1)", () => {
  it("allows https, the web app's own /api and this machine, never plain http to another device", () => {
    expect(isSafeServer("https://lan.jeepcity-system.com/api")).toBe(true);
    expect(isSafeServer(" https://app.jeepcity-system.com/api ")).toBe(true);
    expect(isSafeServer("/api")).toBe(true);
    expect(isSafeServer("http://localhost:8787")).toBe(true);
    expect(isSafeServer("http://127.0.0.1:8787/api")).toBe(true);
    expect(isSafeServer("http://[::1]:8787")).toBe(true);
    expect(isSafeServer("http://192.168.1.24/api")).toBe(false);
    expect(isSafeServer("HTTP://192.168.1.24/api")).toBe(false);
    expect(isSafeServer("http://lan.jeepcity-system.com/api")).toBe(false);
    expect(isSafeServer("http://localhost.evil.com/api")).toBe(false);
    expect(isSafeServer("ftp://192.168.1.24")).toBe(false);
    expect(isSafeServer("//192.168.1.24/api")).toBe(false);
    expect(isSafeServer("")).toBe(false);
    expect(isSafeServer("not a url")).toBe(false);
  });

  it("drops an old saved list that still holds the plain-http shop address, so the device uses the built-in https ones", () => {
    expect(appServers(["http://192.168.1.24/api", "https://app.jeepcity-system.com/api"], BUILT_IN)).toEqual(BUILT_IN);
    expect(appServers(["http://192.168.1.10/api"], BUILT_IN)).toEqual(BUILT_IN);
  });

  it("keeps a saved list of safe addresses", () => {
    const saved = ["https://lan.example.com/api", "https://jc.example.com/api"];
    expect(appServers(saved, BUILT_IN)).toEqual(saved);
    expect(appServers(["http://localhost:8787"], BUILT_IN)).toEqual(["http://localhost:8787"]);
  });

  it("still ignores a stale list of temporary trycloudflare tunnels, and anything that is not a list", () => {
    expect(appServers(["https://abc.trycloudflare.com/api"], BUILT_IN)).toEqual(BUILT_IN);
    expect(appServers(null, BUILT_IN)).toEqual(BUILT_IN);
    expect(appServers([], BUILT_IN)).toEqual(BUILT_IN);
    expect(appServers("https://x/api", BUILT_IN)).toEqual(BUILT_IN);
    expect(appServers([42], BUILT_IN)).toEqual(BUILT_IN);
  });

  it("leaves a plain-http address baked in by an old build variable out of the built-in list", () => {
    expect(appServers(null, ["http://192.168.1.24/api", "https://app.jeepcity-system.com/api"])).toEqual(["https://app.jeepcity-system.com/api"]);
    expect(appServers(null, ["http://192.168.1.24/api"])).toEqual(["/api"]);
    expect(appServers(null, [])).toEqual(["/api"]);
  });

  it("has a short message for the address box", () => {
    expect(SERVER_ADDRESS_MSG).toMatch(/https/);
  });
});
