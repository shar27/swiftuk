// "Pay by card" on a booking invoice. Card details are typed into Square's own frame.
const box = document.getElementById("pay-card");
const button = document.getElementById("pay-button");
const message = document.getElementById("pay-message");
const { app, location: place, amount, token, base } = box.dataset;
const key = () => crypto.randomUUID();
let attempt = key();

try {
  const card = await window.Square.payments(app, place).card();
  await card.attach("#card-container");
  button.disabled = false;
  button.onclick = async () => {
    button.disabled = true;
    message.textContent = "";
    try {
      const result = await card.tokenize({ amount, currencyCode: "GBP", intent: "CHARGE", customerInitiated: true, sellerKeyedIn: false, billingContact: {} });
      if (result.status !== "OK") throw new Error("Please check your card details.");
      const r = await fetch(`${base}/api/public/invoices/${token}/pay`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ source_id: result.token, key: attempt }) });
      if (r.ok) return location.reload();
      if (r.status === 402) attempt = key();
      throw new Error((await r.json().catch(() => ({}))).error || "Payment failed.");
    } catch (e) {
      message.textContent = e.message;
      button.disabled = false;
    }
  };
} catch {
  message.textContent = "The card form couldn't load. Please refresh the page.";
}
