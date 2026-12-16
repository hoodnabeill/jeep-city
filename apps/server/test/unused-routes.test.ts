/**
 * H7: routes no app has called since at least 0.2.10 are gone (checked against the client, desktop, phone, e2e and
 * deploy code of every release from 0.2.18). Parts go on a work order through POST /work-orders/:id/lines.
 */
import { afterAll, beforeAll, expect, it } from "vitest";
import { uuidv7 } from "@jc/core";
import { setup } from "./helpers";

let t: Awaited<ReturnType<typeof setup>>;
beforeAll(async () => { t = await setup(); });
afterAll(async () => { await t?.close(); });

it("POST /work-orders/:id/issue, PATCH /technicians/:id, GET /server-time and POST /push/unsubscribe answer 404", async () => {
  const h = t.as(t.adminToken);
  const id = uuidv7();
  expect((await t.app.inject({ method: "POST", url: `/work-orders/${id}/issue`, headers: h, payload: { variantId: uuidv7(), qtyMilli: 1000 } })).statusCode).toBe(404);
  expect((await t.app.inject({ method: "PATCH", url: `/technicians/${id}`, headers: h, payload: { active: false } })).statusCode).toBe(404);
  expect((await t.app.inject({ method: "GET", url: "/server-time", headers: h })).statusCode).toBe(404);
  expect((await t.app.inject({ method: "POST", url: "/push/unsubscribe", headers: h, payload: { endpoint: "https://fcm.googleapis.com/x" } })).statusCode).toBe(404);
});
