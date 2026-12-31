export interface Task { id: number; title: string; done: boolean | number; due_date: string | null }
export interface JobReport { id: number; filename: string; iteration: number; date_text: string }
export interface Job {
  id: number; title: string; customer_name: string; customer_phone: string; customer_email: string; address: string;
  description: string; due_date: string | null; priority: string; status: string; tasks: Task[]; reports?: JobReport[];
  contractor_id?: number | null; price_pence?: number; pay_pence?: number; access?: string; repeat_weeks?: number; contractor_name?: string; report_files?: number; last_update?: string; photos?: number; photos_done?: boolean;
}
export interface Board { jobs: Job[]; statuses: string[]; emailEnabled: boolean; notifyTo: string }
export interface EmailLogRow { status: string; subject: string; to_addr: string; created_at: string; detail?: string }

export interface InvoiceLine { description: string; qty: number; unit_pence: number }
export interface Invoice {
  id: number; number: string | null; status: "draft" | "issued" | "void"; state: string; token: string; link: string; job_id: number | null;
  customer_name: string; customer_email: string; customer_address: string; issue_date: string; due_date: string; notes: string;
  vat_rate: number; net_pence: number; vat_pence: number; total_pence: number; paid_pence: number; balance_pence: number;
  lines: InvoiceLine[]; payments?: { date: string; amount_pence: number }[];
  emails?: EmailAttempt[]; last_email?: EmailAttempt | null;
}
export interface EmailAttempt { at: string; to: string; status: "sent" | "failed" | "skipped"; error: string; withReport: boolean }
export interface Category { id: string; label: string; kind: "income" | "expense" | "other" }
export interface Transaction { id: number; date: string; description: string; amount_pence: number; category: string | null; vat_pence: number; invoice_id: number | null; source?: string }
export interface BankStatus {
  configured: boolean; sandbox: boolean; syncing: boolean; last_ok: string | null; last_error: string | null; last_error_at: string | null;
  accounts: { name: string; balance_pence: number }[]; last: { added: number; matched: number; skipped: number } | null; every_minutes: number;
}
export type Settings = Record<string, string>;

export interface Report {
  from: string; to: string;
  owed: { total: number; count: number; overdue: number };
  income: { total: number; invoice_count: number; invoiced_net: number; cash_sales: number; other: number };
  expenses: { total: number; by_category: { label: string; pence: number }[] };
  profit: number; corporation_tax_estimate: number; uncategorised: { count: number };
  cash: { in: number; out: number };
  vat?: { box1_output: number; box4_input: number; box5_net_due: number; box6_sales_ex_vat: number; box7_purchases_ex_vat: number } | null;
}

export interface Scan {
  token: string; address: string; photos: { n: number; caption: string; thumb: string; width: number; height: number }[];
  knownAddresses: { address: string; iteration: number }[]; warnings: string[]; hasTemplate: boolean;
  layoutFrom: { address: string; iteration: number } | null; client: { name: string; email: string; phone: string } | null;
  createdIso?: string; dateIso?: string; dateText?: string; preparedFor?: string;
}
export interface InspectionReport { id: number; address: string; iteration: number; date_text: string; created_at: string; source: string; filename: string }

export interface Lead {
  id: number; source: string; status: string; name: string; email: string; phone: string; address: string; service: string; message: string;
  value_pence: number; follow_up: string; note: string; lost_reason: string; job_id: number | null; created_at: string; updated_at: string;
  company: string; website: string; found_via: string; draft?: string; kind: "inbound" | "outreach"; o_state: string; o_step: number; o_next: string; o_subject: string; o_body: string;
}
export interface LeadList { leads: Lead[]; counts: Record<string, number>; statuses: string[]; sources: string[] }
export interface OutreachStatus { ready: boolean; sender: string; reply_to: string; per_day: number; sent_today: number; due: number; followups: boolean; ai: boolean; gaps: number[] }
export interface Contractor { id: number; email: string; name: string; phone: string; trade: string; approved: number; invited?: number; percent?: number; missing?: string[]; created_at?: string; open_jobs: number }
export interface ContractorInvoice { id: number; job_id: number; number: string; from_name: string; address: string; issue_date: string; total_pence: number; paid_at: string; paid_by: string }
export interface Payables { invoices: ContractorInvoice[]; waiting: { job_id: number; address: string; title: string; pay_pence: number; contractor: string }[] }
export interface PortalExtras { rooms: { id: number; title: string; notes: string; unsure: number }[]; photos_done_at: string; accepted_at: string; files: { id: number; kind: string; filename: string; size: number; created_at: string }[]; updates: { id: number; author: string; text: string; created_at: string }[] }
