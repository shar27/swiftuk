import { useState } from "react";
import { Field } from "../../components/Dialog";
import { api } from "../../lib";
import { useToast } from "../../toast";
import type { Settings } from "../../types";
import type { AccountingData } from "../Accounting";

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

export function SettingsView({ acc }: { acc: AccountingData }) {
  const { toast, guard } = useToast();
  const s = acc.settings, v = (k: string) => s[k] ?? "";
  const [m0, d0] = (s.year_end || "03-31").split("-");
  const [f, setF] = useState({
    name: v("business_name"), addr: v("business_address"), email: v("business_email"), phone: v("business_phone"), co: v("company_number"),
    vat: s.vat_registered === "1", vatno: v("vat_number"), pay: v("payment_details"), prefix: v("invoice_prefix"), pad: v("number_pad"),
    next: v("next_number"), terms: v("payment_terms_days"), foot: v("invoice_footer"), ym: m0, yd: String(Number(d0)),
  });
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF((p) => ({ ...p, [k]: e.target.value }));

  const save = guard(async (e: React.FormEvent) => {
    e.preventDefault();
    const r = await api<{ settings: Settings }>("PUT", "/api/acc/settings", {
      business_name: f.name, business_address: f.addr, business_email: f.email, business_phone: f.phone, company_number: f.co, vat_registered: f.vat, vat_number: f.vatno,
      payment_details: f.pay, invoice_prefix: f.prefix, number_pad: Number(f.pad), next_number: Number(f.next), payment_terms_days: Number(f.terms), invoice_footer: f.foot,
      year_end: `${f.ym}-${String(f.yd).padStart(2, "0")}`,
    });
    acc.setSettings(r.settings);
    toast("Settings saved");
  });

  return (
    <div>
      <h2 className="pagehead">Settings</h2>
      <form className="card" noValidate onSubmit={save}>
        <h3>Your business (shown on invoices)</h3>
        <div className="grid2">
          <Field id="s-name" label="Business name"><input id="s-name" value={f.name} onChange={set("name")} /></Field>
          <Field id="s-co" label="Company number"><input id="s-co" value={f.co} onChange={set("co")} /></Field>
          <Field id="s-addr" label="Address"><textarea id="s-addr" rows={3} value={f.addr} onChange={set("addr")} /></Field>
          <div>
            <Field id="s-email" label="Email"><input id="s-email" type="email" value={f.email} onChange={set("email")} /></Field>
            <Field id="s-phone" label="Phone"><input id="s-phone" value={f.phone} onChange={set("phone")} /></Field>
          </div>
        </div>
        <div className="fld chk"><input id="s-vat" type="checkbox" checked={f.vat} onChange={(e) => setF((p) => ({ ...p, vat: e.target.checked }))} /><label htmlFor="s-vat">We’re VAT registered</label></div>
        <Field id="s-vatno" label="VAT number" hint="Shown on every VAT invoice."><input id="s-vatno" value={f.vatno} onChange={set("vatno")} placeholder="GB123456789" /></Field>
        <Field id="s-pay" label="How customers pay you" hint="Printed on invoices and in the email."><textarea id="s-pay" rows={4} value={f.pay} onChange={set("pay")} placeholder={"Account name\nSort code 00-00-00\nAccount number 00000000\nUse the invoice number as the reference"} /></Field>
        <h3>Invoice numbering</h3>
        <div className="grid3">
          <Field id="s-prefix" label="Prefix" hint="Can be blank."><input id="s-prefix" value={f.prefix} onChange={set("prefix")} /></Field>
          <Field id="s-pad" label="Digits" hint="3 gives 137; 4 gives 0137."><input id="s-pad" inputMode="numeric" value={f.pad} onChange={set("pad")} /></Field>
          <Field id="s-next" label="Next number" hint="Numbers never repeat or go backwards."><input id="s-next" inputMode="numeric" value={f.next} onChange={set("next")} /></Field>
          <Field id="s-terms" label="Payment terms (days)"><input id="s-terms" inputMode="numeric" value={f.terms} onChange={set("terms")} /></Field>
        </div>
        <Field id="s-foot" label="Footer on invoices"><textarea id="s-foot" rows={2} value={f.foot} onChange={set("foot")} placeholder="e.g. Registered in England and Wales. Registered office: …" /></Field>
        <h3>Financial year</h3>
        <div className="grid3">
          <Field id="s-ym" label="Year ends in"><select id="s-ym" value={f.ym} onChange={set("ym")}>{MONTHS.map((n, i) => <option key={n} value={String(i + 1).padStart(2, "0")}>{n}</option>)}</select></Field>
          <Field id="s-yd" label="On day" hint="Your company’s accounting reference date."><input id="s-yd" type="number" min={1} max={31} value={f.yd} onChange={set("yd")} /></Field>
        </div>
        <button className="btn primary" type="submit">Save settings</button>
      </form>
      <section className="card">
        <h3>What this section doesn’t do</h3>
        <ul className="plain">
          {["It does not file anything with HMRC or Companies House. Corporation Tax returns, statutory accounts and VAT submissions need HMRC-recognised software and official credentials.", "Use Reports and the CSV exports to give your accountant, or your filing software, the numbers.", "It doesn’t sync with your bank automatically. Download a CSV from your bank and import it (duplicates are skipped).", "There’s no payroll, no fixed-asset or depreciation tracking and no multi-currency."].map((t) => <li key={t}>{t}</li>)}
        </ul>
      </section>
      <section className="card">
        <h3>Your data</h3>
        <p>Everything is stored in one file, <code>portal/data/portal.db</code>. Copy that file somewhere safe regularly. If it’s lost, so are your records.</p>
      </section>
    </div>
  );
}
