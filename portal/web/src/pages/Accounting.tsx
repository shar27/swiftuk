import { useCallback, useEffect, useState } from "react";
import { Link, useLocation } from "react-router";
import { Shell } from "../components/Shell";
import { api, errMsg } from "../lib";
import { useToast } from "../toast";
import type { Category, Invoice, Job, Settings } from "../types";
import { InvoiceDialog } from "./accounting/InvoiceDialog";
import { InvoicesView } from "./accounting/Invoices";
import { OverviewView } from "./accounting/Overview";
import { ReportsView } from "./accounting/Reports";
import { SettingsView } from "./accounting/SettingsView";
import { SquareView } from "./accounting/Square";
import { SuggestDialog } from "./accounting/SuggestDialog";
import { AddTransactionDialog, ImportDialog, TransactionsView, type TxFilter } from "./accounting/Transactions";
import { TABS, type Tab } from "./accounting-helpers";

export interface AccountingData {
  settings: Settings; categories: Category[]; invoices: Invoice[]; jobs: Job[];
  refreshInvoices: () => Promise<void>; setSettings: (s: Settings) => void;
}
export type Dialogs = { openInvoice: (id: number | null) => void; openAddTx: () => void; openImport: () => void; openSuggest: () => void; goToTransactions: (f: TxFilter) => void };

type Open = { kind: "invoice"; id: number | null } | { kind: "tx" } | { kind: "import" } | { kind: "suggest" } | null;

export default function AccountingPage() {
  const { toast } = useToast();
  const { hash } = useLocation();
  const [data, setData] = useState<{ settings: Settings; categories: Category[]; invoices: Invoice[]; jobs: Job[] } | null>(null);
  const [open, setOpen] = useState<Open>(null);
  const [version, setVersion] = useState(0); // bumped when a dialog changes something, so the open tab reloads
  const [txFilter, setTxFilter] = useState<TxFilter | null>(null);

  const id = hash.slice(1);
  const tab: Tab = TABS.some(([t]) => t === id) ? (id as Tab) : "overview";
  const tabLabel = TABS.find(([t]) => t === tab)![1];

  useEffect(() => {
    Promise.all([api("GET", "/api/acc/meta"), api("GET", "/api/acc/invoices"), api("GET", "/api/board")])
      .then(([meta, inv, board]) => setData({ settings: meta.settings, categories: meta.categories, invoices: inv.invoices, jobs: board.jobs }))
      .catch((e) => toast(errMsg(e), true));
  }, [toast]);

  const refreshInvoices = useCallback(async () => {
    const inv = await api<{ invoices: Invoice[] }>("GET", "/api/acc/invoices");
    setData((d) => (d ? { ...d, invoices: inv.invoices } : d));
  }, []);

  const closeDialog = () => { setOpen(null); setVersion((v) => v + 1); };
  const dialogs: Dialogs = {
    openInvoice: (i) => setOpen({ kind: "invoice", id: i }),
    openAddTx: () => setOpen({ kind: "tx" }),
    openImport: () => setOpen({ kind: "import" }),
    openSuggest: () => setOpen({ kind: "suggest" }),
    goToTransactions: setTxFilter,
  };

  if (!data) return <Shell title="Accounting">{null}</Shell>;
  const acc: AccountingData = { ...data, refreshInvoices, setSettings: (settings) => setData({ ...data, settings }) };

  return (
    <Shell
      title={tab === "overview" ? "Accounting" : tabLabel}
      sub={tab === "overview" ? "Income, expenses and what you’re owed." : ""}
      tabs={
        <nav aria-label="Accounting sections" className="subtabs">
          {TABS.map(([t, label]) => <Link key={t} to={"#" + t} aria-current={tab === t ? "page" : undefined}>{label}</Link>)}
        </nav>
      }
    >
      <title>{tabLabel} | Accounting</title>
      <main id="main" className="page" tabIndex={-1}>
        <div id="view" key={tab + version}>
          {tab === "overview" && <OverviewView acc={acc} dialogs={dialogs} />}
          {tab === "invoices" && <InvoicesView acc={acc} dialogs={dialogs} />}
          {tab === "transactions" && <TransactionsView acc={acc} dialogs={dialogs} initial={txFilter} consumeFilter={() => setTxFilter(null)} />}
          {tab === "square" && <SquareView />}
          {tab === "reports" && <ReportsView acc={acc} dialogs={dialogs} />}
          {tab === "settings" && <SettingsView acc={acc} />}
        </div>
      </main>
      {open?.kind === "invoice" && <InvoiceDialog acc={acc} id={open.id} onClose={closeDialog} />}
      {open?.kind === "tx" && <AddTransactionDialog acc={acc} onClose={closeDialog} />}
      {open?.kind === "import" && <ImportDialog onClose={closeDialog} onImported={() => { setVersion((v) => v + 1); setOpen({ kind: "suggest" }); }} />}
      {open?.kind === "suggest" && <SuggestDialog categories={data.categories} onClose={closeDialog} />}
    </Shell>
  );
}
