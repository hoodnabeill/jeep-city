import { useEffect, useState } from "react";
import { egyptMobile } from "@jc/core";
import { Button, Dialog, Field, Input } from "@jc/ui";
import { api } from "../data/api";
import { useAction, useApi } from "../data/hooks";
import { useCan } from "../lib";
import type { Customer, Vehicle } from "../data/types";
import { usePlateTypes } from "../data/plates";
import { carName, ColorInput, EMPTY_PLATE, MakeSelect, ModelSelect, plateError, PlateInput } from "./common";

type CustomerForm = { name: string; mobile: string; whatsapp: string; officePhone: string; address: string; notes: string };

/** Edit a customer's name and contact details. Used on the customer page and at intake. */
export function EditCustomerDialog({ customerId, open, onClose, onSaved }: { customerId: string; open: boolean; onClose: () => void; onSaved?: (c: { name: string; mobile: string | null; whatsapp: string | null }) => void }) {
  const run = useAction();
  const phones = useCan("customer.viewPhone");
  const cq = useApi<Customer>(open ? `/customers/${customerId}` : null);
  const c = cq.data;
  const [edit, setEdit] = useState<CustomerForm | null>(null);
  useEffect(() => {
    if (open && c) setEdit({ name: c.name, mobile: c.mobile ?? "", whatsapp: c.whatsapp ?? "", officePhone: c.officePhone ?? "", address: c.address ?? "", notes: c.notes ?? "" });
    if (!open) setEdit(null);
  }, [open, c]);
  // WhatsApp follows the mobile when it was the same number (or empty) before the edit.
  const waFollowsMobile = !c?.whatsapp || (!!c.mobile && egyptMobile(c.mobile) === egyptMobile(c.whatsapp));
  return (
    <Dialog open={open} onClose={onClose} title={c ? `تعديل بيانات ${c.name}` : "تعديل بيانات العميل"}
      footer={<><Button onClick={onClose}>رجوع</Button><Button variant="primary" disabled={!edit || edit.name.trim().length < 2} onClick={async () => {
        const e = edit!;
        const wa = waFollowsMobile ? (egyptMobile(e.mobile) ? e.mobile : "") : e.whatsapp;
        const contact = phones ? { mobile: e.mobile.trim() || null, whatsapp: wa.trim() || null, officePhone: e.officePhone.trim() || null } : {};
        const body = { name: e.name.trim(), ...contact, address: e.address.trim() || null, notes: e.notes.trim() || null };
        const r = await run(() => api(`/customers/${customerId}`, { method: "PATCH", body }), "تم حفظ بيانات العميل.");
        if (r) { onSaved?.({ name: body.name, mobile: contact.mobile ?? null, whatsapp: contact.whatsapp ?? null }); onClose(); }
      }}>حفظ</Button></>}>
      {edit && <div className="form-grid" style={{ ["--cols" as string]: 2 }}>
        <Field label="الاسم" required><Input value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} /></Field>
        {phones && <><Field label="الموبايل"><Input num value={edit.mobile} onChange={(e) => setEdit({ ...edit, mobile: e.target.value })} placeholder="010xxxxxxxx" /></Field>
        {!waFollowsMobile && <Field label="واتساب"><Input num value={edit.whatsapp} onChange={(e) => setEdit({ ...edit, whatsapp: e.target.value })} placeholder="010xxxxxxxx" /></Field>}
        <Field label="تليفون المكتب"><Input num value={edit.officePhone} onChange={(e) => setEdit({ ...edit, officePhone: e.target.value })} /></Field></>}
        <Field label="العنوان" className="span-all"><Input value={edit.address} onChange={(e) => setEdit({ ...edit, address: e.target.value })} /></Field>
        <Field label="ملاحظات" className="span-all"><Input value={edit.notes} onChange={(e) => setEdit({ ...edit, notes: e.target.value })} /></Field>
      </div>}
    </Dialog>
  );
}

type CarForm = typeof EMPTY_PLATE & { chassis: string; make: string; model: string; year: string; color: string; licenseNo: string };

/** Edit a car: plate (type, letters, digits), chassis, make, model, year, colour, license. */
export function EditCarDialog({ car, open, onClose, onSaved }: { car: Vehicle; open: boolean; onClose: () => void; onSaved?: (v: Vehicle) => void }) {
  const run = useAction();
  const plateTypes = usePlateTypes();
  const [e, setE] = useState<CarForm | null>(null);
  useEffect(() => {
    setE(open ? { plateType: car.plateType, plateLetters: car.plateLetters ?? "", plateDigits: car.plateDigits ?? "", chassis: car.chassis ?? "", make: car.make ?? "", model: car.model ?? "", year: car.year ? String(car.year) : "", color: car.color ?? "", licenseNo: car.licenseNo ?? "" } : null);
  }, [open, car]);
  return (
    <Dialog open={open} onClose={onClose} title={`تعديل السيارة ${carName(car)}`}
      footer={<><Button onClick={onClose}>رجوع</Button><Button variant="primary" disabled={!e || !!plateError(e, plateTypes)} onClick={async () => {
        const body = { plateType: e!.plateType, plateLetters: e!.plateLetters, plateDigits: e!.plateDigits, chassis: e!.chassis.trim() || null, make: e!.make.trim() || null, model: e!.model || null, year: e!.year ? Number(e!.year) : null, color: e!.color.trim() || null, licenseNo: e!.licenseNo.trim() || null };
        const r = await run(() => api(`/vehicles/${car.id}`, { method: "PATCH", body }), "تم حفظ بيانات السيارة.");
        if (r) { onSaved?.({ ...car, ...body }); onClose(); }
      }}>حفظ</Button></>}>
      {e && <div className="form-grid" style={{ ["--cols" as string]: 2 }}>
        <PlateInput value={e} onChange={(p) => setE({ ...e, ...p })} />
        <Field label="الشاسيه"><Input className="lat" dir="ltr" maxLength={17} value={e.chassis} onChange={(x) => setE({ ...e, chassis: x.target.value })} /></Field>
        <Field label="الماركة"><MakeSelect value={e.make} onChange={(make) => setE({ ...e, make })} /></Field>
        <Field label="الموديل"><ModelSelect make={e.make} value={e.model} onChange={(model) => setE({ ...e, model })} /></Field>
        <Field label="السنة"><Input num value={e.year} onChange={(x) => setE({ ...e, year: x.target.value })} /></Field>
        <Field label="اللون"><ColorInput value={e.color} onChange={(x) => setE({ ...e, color: x.target.value })} /></Field>
        <Field label="رقم الرخصة"><Input num value={e.licenseNo} onChange={(x) => setE({ ...e, licenseNo: x.target.value })} /></Field>
      </div>}
    </Dialog>
  );
}
