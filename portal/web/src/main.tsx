import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter, Navigate, Outlet, Route, Routes } from "react-router";
import { ConfirmProvider } from "./components/Dialog";
import { RequireAuth } from "./components/Shell";
import { BASE } from "./lib";
import AccountingPage from "./pages/Accounting";
import CompanyPage from "./pages/Company";
import ContractorsPage from "./pages/Contractors";
import InspectionsPage from "./pages/Inspections";
import JobsPage from "./pages/Jobs";
import LeadsPage from "./pages/Leads";
import LoginPage from "./pages/Login";
import QuotesPage from "./pages/Quotes";
import { ToastProvider } from "./toast";
import "./style.css";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <BrowserRouter basename={BASE || undefined}>
      <ToastProvider>
        <ConfirmProvider>
          <Routes>
            <Route path="/login" element={<LoginPage />} />
            <Route element={<RequireAuth><Outlet /></RequireAuth>}>
              <Route path="/" element={<JobsPage />} />
              <Route path="/inspections" element={<InspectionsPage />} />
              <Route path="/company" element={<CompanyPage />} />
              <Route path="/contractors" element={<ContractorsPage />} />
              <Route path="/leads" element={<LeadsPage />} />
              <Route path="/quotes" element={<QuotesPage />} />
              <Route path="/accounting" element={<AccountingPage />} />
            </Route>
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </ConfirmProvider>
      </ToastProvider>
    </BrowserRouter>
  </StrictMode>,
);
