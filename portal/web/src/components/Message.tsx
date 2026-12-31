import { useId, useState } from "react";
import { api } from "../lib";
import { useToast } from "../toast";
import { Field } from "./Dialog";

/** 07700 900123 -> 447700900123, the form WhatsApp links need. */
const international = (phone: string) => {
  const d = phone.replace(/\(0\)/g, "").replace(/\D/g, "");
  return phone.trim().startsWith("+") ? d : d.startsWith("00") ? d.slice(2) : d.startsWith("0") ? "44" + d.slice(1) : d;
};

// UK landlines (01, 02, 03) can't take WhatsApp or texts, so those buttons are only for mobiles.
const isMobile = (n: string) => n.length >= 10 && (!n.startsWith("44") || n.startsWith("447"));

// A phone opens the WhatsApp app; a computer goes straight to a WhatsApp Web tab.
const whatsappUrl = (n: string, text: string) =>
  (/Android|iPhone|iPad/i.test(navigator.userAgent) ? `https://wa.me/${n}?` : `https://web.whatsapp.com/send?phone=${n}&`) + `text=${encodeURIComponent(text)}`;

interface Props { name: string; about?: string; phone?: string; email?: string; emailUrl?: string; onDone?: (what: string) => void }

/** WhatsApp and Text open your own apps with the message written; Email sends from the portal. */
export function Message({ name, about, phone, email, emailUrl, onDone }: Props) {
  const { guard, toast } = useToast();
  const uid = useId();
  const hello = `Hi${name ? ` ${name.split(" ")[0]}` : ""}, this is Property Inspections UK${about ? ` about ${about}` : ""}.`;
  const [open, setOpen] = useState(false);
  const [subject, setSubject] = useState(about ? `Property Inspections UK: ${about}` : "Property Inspections UK");
  const [body, setBody] = useState(`${hello}\n\n\n\nThanks\nProperty Inspections UK\n0333 360 6113`);
  const [sending, setSending] = useState(false);
  const all = phone ? international(phone) : "";
  const number = isMobile(all) ? all : "";
  if (!number && !email) return null;
  const send = guard(async () => {
    setSending(true);
    try {
      await api("POST", emailUrl!, { subject, body });
      setOpen(false); toast("Email sent"); onDone?.("");
    } finally { setSending(false); }
  });
  return (
    <div>
      <div className="actions">
        {number && <a className="btn" href={whatsappUrl(number, hello + " ")} target="_blank" rel="noreferrer" onClick={() => onDone?.("Opened WhatsApp to message them")}>Open in WhatsApp</a>}
        {number && <a className="btn" href={`sms:+${number}?body=${encodeURIComponent(hello + " ")}`} onClick={() => onDone?.("Opened a text to them")}>Text</a>}
        {email && emailUrl && <button type="button" className="btn" aria-expanded={open} onClick={() => setOpen(!open)}>Email</button>}
      </div>
      {open && <>
        <Field id={uid + "subject"} label={`Subject (to ${email})`}><input id={uid + "subject"} value={subject} onChange={(e) => setSubject(e.target.value)} /></Field>
        <Field id={uid + "body"} label="Message (replies come to your inbox)"><textarea id={uid + "body"} rows={8} value={body} onChange={(e) => setBody(e.target.value)} /></Field>
        <div className="actions"><button type="button" className="btn primary" disabled={sending || !subject.trim() || !body.trim()} onClick={send}>{sending ? "Sending…" : "Send email"}</button></div>
      </>}
    </div>
  );
}
