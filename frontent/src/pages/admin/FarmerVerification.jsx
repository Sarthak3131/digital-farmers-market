import React, { useState, useEffect, useCallback, useRef } from "react";
import {
  CheckCircle,
  XCircle,
  FileText,
  ChevronRight,
  ChevronLeft,
  Search,
  ShieldCheck,
  AlertTriangle,
  User,
  MapPin,
  Eye,
  ArrowLeft,
  RotateCcw,
  Clock,
  Phone,
  Mail,
  ExternalLink,
} from "lucide-react";
import { useNavigate } from "react-router-dom";
import { format } from "date-fns";
import { adminService } from "../../services/adminService";
import {
  closePopupSafely,
  isTrustedKycDocumentUrl,
  runKycDocAccessWithPreOpen,
} from "../../utils/farmerKyc";

const PAGE_LIMIT = 15;

const DOC_TYPE_LABELS = {
  identity_proof: "Identity Proof",
  land_record: "Land Record (7/12 / RoR)",
  pan_card: "PAN Card",
  kcc: "Kisan Credit Card (KCC)",
};

const formatFileSize = (bytes) => {
  const num = Number(bytes) || 0;
  if (num < 1024) return `${num} B`;
  if (num < 1024 * 1024) return `${(num / 1024).toFixed(1)} KB`;
  return `${(num / (1024 * 1024)).toFixed(2)} MB`;
};

const formatFarmLocation = (app) => {
  const addr = app?.applicantDetails?.farmAddress || app?.farmer?.farmAddress || {};
  const parts = [addr.city, addr.state].filter(Boolean);
  if (parts.length > 0) return parts.join(", ");
  return app?.farmer?.location || "Location unspecified";
};

export default function FarmerVerification() {
  const navigate = useNavigate();

  const [applications, setApplications] = useState([]);
  const [selectedApp, setSelectedApp] = useState(null);
  const [pagination, setPagination] = useState({
    page: 1,
    limit: PAGE_LIMIT,
    total: 0,
    totalPages: 1,
    hasMore: false,
  });
  const [dashboardStats, setDashboardStats] = useState({
    verificationQueue: 0,
    unverifiedFarmers: 0,
  });

  const [page, setPage] = useState(1);
  const [searchInput, setSearchInput] = useState("");
  const [activeSearch, setActiveSearch] = useState("");

  const [loading, setLoading] = useState(true);
  const [queueError, setQueueError] = useState("");
  const [actionError, setActionError] = useState("");
  const [actionSuccess, setActionSuccess] = useState("");
  const [inspectingDocId, setInspectingDocId] = useState(null);
  const [blockedDocAccess, setBlockedDocAccess] = useState(null);

  const [reviewMode, setReviewMode] = useState(null); // null | "approve" | "reject"
  const [rejectionReason, setRejectionReason] = useState("");
  const [submittingAction, setSubmittingAction] = useState(false);

  const mountedRef = useRef(true);
  const fetchIdRef = useRef(0);
  const inspectingDocRef = useRef(false);
  const inspectionRequestIdRef = useRef(0);
  const pendingPopupRef = useRef(null);

  const resetDocumentAccessState = useCallback(() => {
    inspectionRequestIdRef.current += 1;
    closePopupSafely(pendingPopupRef.current);
    pendingPopupRef.current = null;
    setBlockedDocAccess(null);
  }, []);

  useEffect(() => {
    return () => {
      closePopupSafely(pendingPopupRef.current);
      pendingPopupRef.current = null;
      setBlockedDocAccess(null);
    };
  }, []);

  const loadStats = useCallback(async () => {
    try {
      const data = await adminService.getStats();
      if (!mountedRef.current) return;
      setDashboardStats({
        verificationQueue: Number(data?.verificationQueue) || 0,
        unverifiedFarmers: Number(data?.unverifiedFarmers) || 0,
      });
    } catch {
      // Non-blocking metrics refresh failure
    }
  }, []);

  const loadQueue = useCallback(
    async ({ targetPage = 1, targetSearch = "", preserveSelectionId = null } = {}) => {
      const requestId = ++fetchIdRef.current;
      resetDocumentAccessState();
      setLoading(true);
      setQueueError("");

      try {
        const params = {
          status: "pending_review",
          page: targetPage,
          limit: PAGE_LIMIT,
        };
        if (targetSearch.trim()) {
          params.search = targetSearch.trim();
        }

        const data = await adminService.getKycApplications(params);
        if (!mountedRef.current || fetchIdRef.current !== requestId) return;

        const list = Array.isArray(data?.applications) ? data.applications : [];
        const nextPagination = data?.pagination || {
          page: targetPage,
          limit: PAGE_LIMIT,
          total: list.length,
          totalPages: 1,
          hasMore: false,
        };

        setApplications(list);
        setPagination(nextPagination);
        setSelectedApp((prev) => {
          const wantedId = preserveSelectionId || prev?._id;
          const match = wantedId ? list.find((item) => item._id === wantedId) : null;
          return match || list[0] || null;
        });
      } catch (err) {
        if (!mountedRef.current || fetchIdRef.current !== requestId) return;
        const msg =
          err.response?.data?.message ||
          err.message ||
          "Failed to load pending KYC applications.";
        setQueueError(msg);
      } finally {
        if (mountedRef.current && fetchIdRef.current === requestId) {
          setLoading(false);
        }
      }
    },
    [resetDocumentAccessState]
  );

  useEffect(() => {
    mountedRef.current = true;
    void loadQueue({ targetPage: page, targetSearch: activeSearch });
    void loadStats();
    return () => {
      mountedRef.current = false;
    };
  }, [page, activeSearch, loadQueue, loadStats]);

  const handleSelectApplication = (app) => {
    resetDocumentAccessState();
    setSelectedApp(app);
    setReviewMode(null);
    setRejectionReason("");
    setActionError("");
    setActionSuccess("");
  };

  const handleSearchSubmit = (e) => {
    e.preventDefault();
    const trimmed = searchInput.trim();
    if (trimmed === activeSearch && page === 1) {
      void loadQueue({ targetPage: 1, targetSearch: trimmed });
      return;
    }
    setPage(1);
    setActiveSearch(trimmed);
  };

  const handleClearSearch = () => {
    setSearchInput("");
    if (activeSearch !== "" || page !== 1) {
      setPage(1);
      setActiveSearch("");
    }
  };

  const handleInspectDocument = async (doc) => {
    if (
      !selectedApp ||
      !doc?._id ||
      doc.isActive === false ||
      doc.storageDeleted ||
      inspectingDocId ||
      inspectingDocRef.current
    ) {
      return;
    }

    inspectingDocRef.current = true;
    const targetAppId = selectedApp._id;
    const inspectionId = ++inspectionRequestIdRef.current;
    setInspectingDocId(doc._id);
    setActionError("");
    setBlockedDocAccess(null);

    try {
      const accessResult = await runKycDocAccessWithPreOpen({
        fetchAccessUrl: () => adminService.getKycDocumentAccessUrl(targetAppId, doc._id),
        onPreOpen: (popup) => {
          pendingPopupRef.current = popup;
        },
        isStillActive: () =>
          mountedRef.current && inspectionRequestIdRef.current === inspectionId,
      });

      pendingPopupRef.current = null;
      if (!mountedRef.current || inspectionRequestIdRef.current !== inspectionId) {
        return;
      }

      if (accessResult.status === "invalid_url") {
        setActionError(accessResult.error);
        return;
      }

      if (accessResult.status === "fallback" && accessResult.url) {
        setBlockedDocAccess({
          appId: targetAppId,
          docId: doc._id,
          url: accessResult.url,
        });
        return;
      }

      if (accessResult.status === "error") {
        const err = accessResult.error;
        const status = err?.response?.status;
        const msg =
          err?.response?.data?.message ||
          err?.message ||
          "Unable to open private KYC document.";
        setActionError(msg);
        if (status === 409) {
          await Promise.all([
            loadQueue({ targetPage: page, targetSearch: activeSearch }),
            loadStats(),
          ]);
        }
      }
    } finally {
      inspectingDocRef.current = false;
      if (mountedRef.current) {
        setInspectingDocId(null);
      }
    }
  };

  const handleConfirmApprove = async () => {
    if (!selectedApp || submittingAction) return;
    setSubmittingAction(true);
    setActionError("");
    setActionSuccess("");

    try {
      const res = await adminService.approveKycApplication(selectedApp._id, {});
      if (!mountedRef.current) return;

      setReviewMode(null);
      setActionSuccess(res?.message || "Farmer KYC application approved.");

      const nextPage = applications.length === 1 && page > 1 ? page - 1 : page;
      if (nextPage !== page) {
        setPage(nextPage);
      } else {
        await loadQueue({ targetPage: nextPage, targetSearch: activeSearch });
      }
      await loadStats();
    } catch (err) {
      if (!mountedRef.current) return;
      const status = err.response?.status;
      const msg =
        err.response?.data?.message ||
        err.message ||
        "Failed to approve KYC application.";
      setActionError(
        status === 409
          ? `${msg} The queue has been refreshed with the latest status.`
          : msg
      );
      if (status === 409) {
        setReviewMode(null);
        await Promise.all([
          loadQueue({ targetPage: page, targetSearch: activeSearch }),
          loadStats(),
        ]);
      }
    } finally {
      if (mountedRef.current) {
        setSubmittingAction(false);
      }
    }
  };

  const handleConfirmReject = async (e) => {
    e.preventDefault();
    if (!selectedApp || submittingAction) return;

    const trimmedReason = rejectionReason.trim();
    if (!trimmedReason) {
      setActionError("Please enter a rejection reason before rejecting this application.");
      return;
    }
    if (trimmedReason.length > 500) {
      setActionError("Rejection reason must not exceed 500 characters.");
      return;
    }

    setSubmittingAction(true);
    setActionError("");
    setActionSuccess("");

    try {
      const res = await adminService.rejectKycApplication(selectedApp._id, {
        reason: trimmedReason,
      });
      if (!mountedRef.current) return;

      setReviewMode(null);
      setRejectionReason("");
      setActionSuccess(res?.message || "KYC application rejected.");

      const nextPage = applications.length === 1 && page > 1 ? page - 1 : page;
      if (nextPage !== page) {
        setPage(nextPage);
      } else {
        await loadQueue({ targetPage: nextPage, targetSearch: activeSearch });
      }
      await loadStats();
    } catch (err) {
      if (!mountedRef.current) return;
      const status = err.response?.status;
      const msg =
        err.response?.data?.message ||
        err.message ||
        "Failed to reject KYC application.";
      setActionError(
        status === 409
          ? `${msg} The queue has been refreshed with the latest status.`
          : msg
      );
      if (status === 409) {
        setReviewMode(null);
        setRejectionReason("");
        await Promise.all([
          loadQueue({ targetPage: page, targetSearch: activeSearch }),
          loadStats(),
        ]);
      }
    } finally {
      if (mountedRef.current) {
        setSubmittingAction(false);
      }
    }
  };

  const selectedDocuments = Array.isArray(selectedApp?.documents) ? selectedApp.documents : [];
  const selectedHistory = Array.isArray(selectedApp?.decisionHistory)
    ? selectedApp.decisionHistory
    : [];
  const farmerInfo = selectedApp?.farmer || {};
  const applicantDetails = selectedApp?.applicantDetails || {};
  const displayFarmName =
    applicantDetails.farmName || farmerInfo.farmName || "Unnamed Farm";
  const displayFarmerName =
    applicantDetails.fullName || farmerInfo.name || "Unknown Farmer";

  return (
    <div className="min-h-screen bg-[#0f172a] text-white font-sans flex flex-col items-center p-4 sm:p-6">
      {/* Header */}
      <div className="w-full max-w-7xl mb-6 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
        <div className="flex items-center gap-4">
          <button
            type="button"
            onClick={() => navigate("/admin")}
            className="p-2 bg-[#1e293b] rounded-full hover:bg-[#334155] transition-colors cursor-pointer"
            aria-label="Back to Admin Dashboard"
          >
            <ArrowLeft className="text-slate-400" />
          </button>
          <div>
            <h1 className="text-2xl font-bold flex items-center gap-2">
              <ShieldCheck className="text-emerald-400" />
              KYC Verification Queue
            </h1>
            <div className="flex flex-wrap items-center gap-3 text-slate-400 text-sm mt-0.5">
              <span>Review submitted farmer KYC applications</span>
              <span className="px-2 py-0.5 rounded-full bg-emerald-500/10 text-emerald-400 border border-emerald-500/20 text-xs font-semibold">
                {dashboardStats.verificationQueue} Submitted Pending
              </span>
              {dashboardStats.unverifiedFarmers > 0 && (
                <span className="px-2 py-0.5 rounded-full bg-slate-800 text-slate-300 border border-slate-700 text-xs">
                  {dashboardStats.unverifiedFarmers} Unverified Accounts Total
                </span>
              )}
            </div>
          </div>
        </div>

        <form
          onSubmit={handleSearchSubmit}
          className="flex items-center gap-2 bg-[#1e293b] px-4 py-2 rounded-full border border-[#334155]"
        >
          <Search className="w-4 h-4 text-slate-400 shrink-0" />
          <input
            type="text"
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
            placeholder="Search name, farm, email, or App ID..."
            className="bg-transparent outline-none text-sm w-56 sm:w-64 text-white placeholder:text-slate-500"
          />
          {(searchInput || activeSearch) && (
            <button
              type="button"
              onClick={handleClearSearch}
              className="text-xs text-slate-400 hover:text-white px-1.5 cursor-pointer"
            >
              Clear
            </button>
          )}
          <button
            type="submit"
            className="text-xs font-semibold bg-emerald-600 hover:bg-emerald-500 text-white px-3 py-1 rounded-full transition-colors cursor-pointer"
          >
            Search
          </button>
        </form>
      </div>

      {/* Feedback Banner */}
      {(actionError || actionSuccess) && (
        <div className="w-full max-w-7xl mb-4">
          {actionError && (
            <div
              role="alert"
              className="bg-red-500/10 border border-red-500/30 text-red-300 px-4 py-3 rounded-2xl text-sm flex items-center justify-between gap-3"
            >
              <span className="flex items-center gap-2">
                <AlertTriangle className="w-4 h-4 shrink-0 text-red-400" />
                {actionError}
              </span>
              <button
                type="button"
                onClick={() => setActionError("")}
                className="text-xs text-red-300 hover:text-white underline shrink-0 cursor-pointer"
              >
                Dismiss
              </button>
            </div>
          )}
          {!actionError && actionSuccess && (
            <div className="bg-emerald-500/10 border border-emerald-500/30 text-emerald-300 px-4 py-3 rounded-2xl text-sm flex items-center justify-between gap-3">
              <span className="flex items-center gap-2">
                <CheckCircle className="w-4 h-4 shrink-0 text-emerald-400" />
                {actionSuccess}
              </span>
              <button
                type="button"
                onClick={() => setActionSuccess("")}
                className="text-xs text-emerald-300 hover:text-white underline shrink-0 cursor-pointer"
              >
                Dismiss
              </button>
            </div>
          )}
        </div>
      )}

      <div className="w-full max-w-7xl grid grid-cols-1 lg:grid-cols-12 gap-6 lg:h-[calc(100vh-170px)]">
        {/* Left List Panel */}
        <div className="lg:col-span-4 bg-[#1e293b]/50 backdrop-blur-md rounded-3xl border border-white/5 overflow-hidden flex flex-col min-h-[360px]">
          <div className="p-4 border-b border-white/5 bg-[#1e293b]/80 flex items-center justify-between">
            <h2 className="font-bold text-slate-300">
              Pending Applications ({pagination.total})
            </h2>
            <button
              type="button"
              onClick={() => {
                void loadQueue({ targetPage: page, targetSearch: activeSearch });
                void loadStats();
              }}
              className="text-xs text-slate-400 hover:text-white inline-flex items-center gap-1 cursor-pointer"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              Refresh
            </button>
          </div>

          <div className="flex-1 overflow-y-auto p-2 space-y-2 custom-scrollbar">
            {loading ? (
              <div className="h-full min-h-[200px] flex items-center justify-center text-slate-500 text-sm">
                Loading pending KYC applications...
              </div>
            ) : queueError ? (
              <div className="h-full min-h-[200px] flex flex-col items-center justify-center p-6 text-center gap-3">
                <AlertTriangle className="w-10 h-10 text-red-400" />
                <p className="text-sm text-red-300">{queueError}</p>
                <button
                  type="button"
                  onClick={() => void loadQueue({ targetPage: page, targetSearch: activeSearch })}
                  className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  Retry
                </button>
              </div>
            ) : applications.length === 0 ? (
              <div className="h-full min-h-[200px] flex flex-col items-center justify-center text-slate-500 p-6 text-center">
                <CheckCircle size={44} className="mb-3 text-emerald-500/30" />
                <p className="font-medium text-slate-300">
                  {activeSearch ? "No matching pending applications" : "All caught up!"}
                </p>
                <p className="text-xs text-slate-500 mt-1">
                  {activeSearch
                    ? "Try a different search term or clear your filter."
                    : "There are no submitted KYC applications awaiting review."}
                </p>
              </div>
            ) : (
              applications.map((app) => {
                const isSelected = selectedApp?._id === app._id;
                const itemFarm =
                  app.applicantDetails?.farmName || app.farmer?.farmName || "Unnamed Farm";
                const itemName =
                  app.applicantDetails?.fullName || app.farmer?.name || "Farmer";
                const risk = app.farmer?.riskScore || "Low";

                return (
                  <button
                    key={app._id}
                    type="button"
                    onClick={() => handleSelectApplication(app)}
                    className={`w-full text-left p-4 rounded-xl cursor-pointer transition-all border ${
                      isSelected
                        ? "bg-emerald-500/10 border-emerald-500/30 shadow-[0_0_15px_rgba(16,185,129,0.1)]"
                        : "bg-[#0f172a]/40 border-transparent hover:bg-[#0f172a]/60"
                    }`}
                  >
                    <div className="flex items-center gap-3">
                      <div className="w-10 h-10 rounded-full bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center text-emerald-300 font-bold shrink-0">
                        {itemName.slice(0, 1).toUpperCase()}
                      </div>
                      <div className="flex-1 min-w-0">
                        <h3
                          className={`font-bold truncate ${
                            isSelected ? "text-emerald-400" : "text-white"
                          }`}
                        >
                          {itemFarm}
                        </h3>
                        <p className="text-xs text-slate-400 truncate">{itemName}</p>
                      </div>
                      <span
                        className={`w-2 h-2 rounded-full shrink-0 ${
                          risk === "High"
                            ? "bg-red-500"
                            : risk === "Medium"
                            ? "bg-orange-500"
                            : "bg-emerald-500"
                        }`}
                        title={`${risk} Risk`}
                      />
                    </div>
                    <div className="mt-3 flex items-center justify-between text-xs text-slate-500">
                      <span>
                        Submitted:{" "}
                        {app.submittedAt
                          ? format(new Date(app.submittedAt), "MMM dd, yyyy")
                          : "N/A"}
                      </span>
                      <ChevronRight size={14} />
                    </div>
                  </button>
                );
              })
            )}
          </div>

          {/* Bounded Pagination Footer */}
          {pagination.totalPages > 1 && (
            <div className="p-3 border-t border-white/5 bg-[#1e293b]/80 flex items-center justify-between text-xs text-slate-300">
              <button
                type="button"
                disabled={page <= 1 || loading}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                className="px-2.5 py-1.5 rounded-lg bg-[#0f172a] border border-white/10 disabled:opacity-40 hover:bg-[#334155] inline-flex items-center gap-1 cursor-pointer disabled:cursor-not-allowed"
              >
                <ChevronLeft size={14} />
                Prev
              </button>
              <span className="text-slate-400">
                Page {pagination.page} of {pagination.totalPages}
              </span>
              <button
                type="button"
                disabled={!pagination.hasMore || loading}
                onClick={() => setPage((p) => p + 1)}
                className="px-2.5 py-1.5 rounded-lg bg-[#0f172a] border border-white/10 disabled:opacity-40 hover:bg-[#334155] inline-flex items-center gap-1 cursor-pointer disabled:cursor-not-allowed"
              >
                Next
                <ChevronRight size={14} />
              </button>
            </div>
          )}
        </div>

        {/* Right Detail Panel */}
        <div className="lg:col-span-8 bg-[#1e293b] rounded-3xl border border-white/5 relative overflow-hidden flex flex-col">
          {selectedApp ? (
            <div className="h-full flex flex-col">
              {/* Banner */}
              <div className="p-6 bg-gradient-to-r from-emerald-900/40 to-slate-900/40 border-b border-white/5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
                <div className="flex items-center gap-4 min-w-0">
                  <div className="w-16 h-16 rounded-2xl bg-[#0f172a] border border-emerald-500/30 flex items-center justify-center text-2xl font-bold text-emerald-400 shrink-0">
                    {displayFarmerName.slice(0, 1).toUpperCase()}
                  </div>
                  <div className="min-w-0">
                    <h2 className="text-2xl font-bold truncate">{displayFarmName}</h2>
                    <div className="flex flex-wrap items-center gap-4 text-sm text-slate-400 mt-1">
                      <span className="flex items-center gap-1">
                        <User size={14} /> {displayFarmerName}
                      </span>
                      <span className="flex items-center gap-1">
                        <MapPin size={14} /> {formatFarmLocation(selectedApp)}
                      </span>
                    </div>
                  </div>
                </div>
                <span className="self-start sm:self-center px-3 py-1 rounded-full text-xs font-bold uppercase tracking-wider bg-amber-500/15 text-amber-300 border border-amber-500/30">
                  Pending Review
                </span>
              </div>

              {/* Scrollable Review Content */}
              <div className="flex-1 px-6 py-6 overflow-y-auto custom-scrollbar space-y-6">
                {/* Summary Strip */}
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                  <div className="bg-[#0f172a] p-4 rounded-xl border border-white/5">
                    <p className="text-xs text-slate-500 uppercase font-bold tracking-wider mb-1">
                      Risk Score
                    </p>
                    <p
                      className={`text-lg font-bold ${
                        farmerInfo.riskScore === "High"
                          ? "text-red-400"
                          : farmerInfo.riskScore === "Medium"
                          ? "text-orange-400"
                          : "text-emerald-400"
                      }`}
                    >
                      {farmerInfo.riskScore || "Low"} Risk
                    </p>
                  </div>
                  <div className="bg-[#0f172a] p-4 rounded-xl border border-white/5">
                    <p className="text-xs text-slate-500 uppercase font-bold tracking-wider mb-1">
                      Farm Profile
                    </p>
                    <p className="text-sm font-semibold text-white truncate">
                      {applicantDetails.farmSizeAcres != null
                        ? `${applicantDetails.farmSizeAcres} acres`
                        : "Size N/A"}
                      {applicantDetails.primaryCrop
                        ? ` · ${applicantDetails.primaryCrop}`
                        : ""}
                    </p>
                  </div>
                  <div className="bg-[#0f172a] p-4 rounded-xl border border-white/5">
                    <p className="text-xs text-slate-500 uppercase font-bold tracking-wider mb-1">
                      Contact & Masked PAN
                    </p>
                    <p className="text-xs text-slate-300 flex items-center gap-1.5 truncate">
                      <Phone size={12} className="text-slate-400 shrink-0" />
                      {applicantDetails.phone || farmerInfo.phone || "N/A"}
                    </p>
                    <p className="text-xs text-slate-400 flex items-center gap-1.5 truncate mt-0.5">
                      <Mail size={12} className="text-slate-400 shrink-0" />
                      {farmerInfo.email || "N/A"}
                    </p>
                    {applicantDetails.panMasked && (
                      <p className="text-xs text-emerald-300 mt-1 font-mono">
                        PAN: {applicantDetails.panMasked}
                      </p>
                    )}
                  </div>
                </div>

                {/* Documents Grid */}
                <div>
                  <h3 className="text-lg font-bold mb-3 flex items-center gap-2">
                    <FileText size={18} className="text-blue-400" />
                    Submitted Documents ({selectedDocuments.length})
                  </h3>
                  {selectedDocuments.length > 0 ? (
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                      {selectedDocuments.map((doc) => {
                        const isSuperseded = doc.isActive === false || doc.storageDeleted;
                        const isInspecting = inspectingDocId === doc._id;

                        return (
                          <div
                            key={doc._id}
                            className={`bg-[#0f172a] p-4 rounded-xl border transition-colors ${
                              isSuperseded
                                ? "border-white/5 opacity-70"
                                : "border-white/10 hover:border-white/20"
                            }`}
                          >
                            <div className="flex justify-between items-start mb-3 gap-2">
                              <div className="p-2 bg-blue-500/10 rounded-lg text-blue-400">
                                <FileText size={18} />
                              </div>
                              <div className="flex items-center gap-1.5">
                                {isSuperseded && (
                                  <span className="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-slate-800 text-slate-400 border border-slate-700">
                                    Superseded
                                  </span>
                                )}
                                <span
                                  className={`text-xs font-bold px-2 py-0.5 rounded-full border ${
                                    doc.status === "valid"
                                      ? "bg-emerald-500/10 text-emerald-400 border-emerald-500/20"
                                      : doc.status === "rejected"
                                      ? "bg-red-500/10 text-red-400 border-red-500/20"
                                      : "bg-orange-500/10 text-orange-400 border-orange-500/20"
                                  }`}
                                >
                                  {(doc.status || "pending").toUpperCase()}
                                </span>
                              </div>
                            </div>
                            <p className="font-bold text-sm text-white">
                              {DOC_TYPE_LABELS[doc.docType] || doc.docType}
                            </p>
                            <p className="text-xs text-slate-400 truncate mt-0.5">
                              {doc.originalName || "document"} · {doc.mimeType} ·{" "}
                              {formatFileSize(doc.sizeBytes)}
                            </p>
                            <p className="text-[11px] text-slate-500 mb-4 mt-1">
                              Uploaded:{" "}
                              {doc.uploadedAt
                                ? format(new Date(doc.uploadedAt), "MMM dd, yyyy HH:mm")
                                : "N/A"}
                            </p>

                            <button
                              type="button"
                              disabled={isSuperseded || isInspecting}
                              onClick={() => void handleInspectDocument(doc)}
                              className="w-full py-2 bg-[#1e293b] hover:bg-[#334155] disabled:opacity-50 rounded-lg text-xs font-bold flex items-center justify-center gap-2 transition-colors cursor-pointer disabled:cursor-not-allowed"
                            >
                              <Eye size={14} />
                              {isSuperseded
                                ? "Superseded / Deleted"
                                : isInspecting
                                ? "Opening Secure Link..."
                                : "Inspect Document"}
                            </button>
                          </div>
                        );
                      })}
                    </div>
                  ) : (
                    <p className="text-slate-500 text-sm">No documents attached.</p>
                  )}

                  {blockedDocAccess?.url &&
                    blockedDocAccess?.appId === selectedApp?._id &&
                    isTrustedKycDocumentUrl(blockedDocAccess.url) && (
                      <div
                        role="alert"
                        className="mt-4 rounded-xl border border-amber-500/30 bg-amber-500/10 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-sm text-amber-200"
                      >
                        <div className="flex items-start gap-2.5 min-w-0">
                          <AlertTriangle className="w-5 h-5 text-amber-400 shrink-0 mt-0.5" />
                          <div className="min-w-0">
                            <p className="font-semibold text-amber-100">
                              Your browser blocked the document popup.
                            </p>
                            <p className="text-xs text-amber-200/80 mt-0.5">
                              Use the temporary link below to inspect the document in a new tab.
                            </p>
                          </div>
                        </div>
                        <div className="flex items-center gap-2 shrink-0">
                          <a
                            href={blockedDocAccess.url}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400"
                          >
                            <ExternalLink className="w-3.5 h-3.5" />
                            Open document
                          </a>
                          <button
                            type="button"
                            onClick={() => setBlockedDocAccess(null)}
                            className="px-3 py-2 rounded-lg border border-amber-400/30 bg-[#0f172a] hover:bg-slate-800 text-xs font-semibold text-amber-100 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400"
                          >
                            Dismiss
                          </button>
                        </div>
                      </div>
                    )}
                </div>

                {/* Decision History */}
                {selectedHistory.length > 0 && (
                  <div>
                    <h3 className="text-sm font-bold text-slate-300 uppercase tracking-wider mb-3 flex items-center gap-2">
                      <Clock size={15} className="text-slate-400" />
                      Application Timeline
                    </h3>
                    <div className="space-y-2">
                      {selectedHistory.map((entry, idx) => (
                        <div
                          key={`${entry.decision}-${idx}`}
                          className="bg-[#0f172a] px-4 py-2.5 rounded-xl border border-white/5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-1 text-xs"
                        >
                          <div>
                            <span className="font-bold uppercase text-slate-200 mr-2">
                              {entry.decision}
                            </span>
                            {entry.reason && (
                              <span className="text-slate-400">— {entry.reason}</span>
                            )}
                          </div>
                          <span className="text-slate-500 shrink-0">
                            {entry.reviewedAt
                              ? format(new Date(entry.reviewedAt), "MMM dd, yyyy HH:mm")
                              : ""}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>

              {/* Sticky Review Footer */}
              <div className="p-5 bg-[#1e293b]/95 backdrop-blur-xl border-t border-white/10">
                {reviewMode === "approve" ? (
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <p className="text-sm text-emerald-300 font-medium">
                      Confirm approval for <span className="font-bold">{displayFarmerName}</span>?
                      This will mark the farmer verified on TerraFresh.
                    </p>
                    <div className="flex items-center gap-3 shrink-0">
                      <button
                        type="button"
                        disabled={submittingAction}
                        onClick={() => setReviewMode(null)}
                        className="px-4 py-2.5 rounded-xl border border-white/10 text-slate-300 hover:bg-white/5 text-sm font-semibold cursor-pointer disabled:opacity-50"
                      >
                        Cancel
                      </button>
                      <button
                        type="button"
                        disabled={submittingAction}
                        onClick={() => void handleConfirmApprove()}
                        className="px-5 py-2.5 rounded-xl bg-emerald-500 hover:bg-emerald-600 text-white text-sm font-bold inline-flex items-center gap-2 cursor-pointer disabled:opacity-50"
                      >
                        <CheckCircle size={18} />
                        {submittingAction ? "Approving..." : "Confirm Approval"}
                      </button>
                    </div>
                  </div>
                ) : reviewMode === "reject" ? (
                  <form onSubmit={handleConfirmReject} className="space-y-3">
                    <div className="flex items-center justify-between">
                      <label
                        htmlFor="kyc-rejection-reason"
                        className="text-sm font-semibold text-red-300"
                      >
                        Mandatory Rejection Reason
                      </label>
                      <span className="text-xs text-slate-400">
                        {rejectionReason.length}/500
                      </span>
                    </div>
                    <textarea
                      id="kyc-rejection-reason"
                      rows={2}
                      maxLength={500}
                      value={rejectionReason}
                      onChange={(e) => setRejectionReason(e.target.value)}
                      placeholder="Explain clearly why the KYC submission was rejected so the farmer can resubmit..."
                      className="w-full rounded-xl bg-[#0f172a] border border-red-500/30 focus:border-red-400 outline-none p-3 text-sm text-white placeholder:text-slate-500"
                      required
                    />
                    <div className="flex items-center justify-end gap-3">
                      <button
                        type="button"
                        disabled={submittingAction}
                        onClick={() => {
                          setReviewMode(null);
                          setRejectionReason("");
                          setActionError("");
                        }}
                        className="px-4 py-2.5 rounded-xl border border-white/10 text-slate-300 hover:bg-white/5 text-sm font-semibold cursor-pointer disabled:opacity-50"
                      >
                        Cancel
                      </button>
                      <button
                        type="submit"
                        disabled={submittingAction}
                        className="px-5 py-2.5 rounded-xl bg-red-600 hover:bg-red-500 text-white text-sm font-bold inline-flex items-center gap-2 cursor-pointer disabled:opacity-50"
                      >
                        <XCircle size={18} />
                        {submittingAction ? "Rejecting..." : "Confirm Rejection"}
                      </button>
                    </div>
                  </form>
                ) : (
                  <div className="flex flex-col sm:flex-row gap-4">
                    <button
                      type="button"
                      disabled={submittingAction}
                      onClick={() => {
                        setActionError("");
                        setActionSuccess("");
                        setReviewMode("reject");
                      }}
                      className="flex-1 bg-red-500/10 hover:bg-red-500/20 text-red-400 border border-red-500/20 py-3.5 rounded-xl font-bold flex items-center justify-center gap-2 transition-all cursor-pointer disabled:opacity-50"
                    >
                      <XCircle size={20} />
                      Reject Application
                    </button>
                    <button
                      type="button"
                      disabled={submittingAction}
                      onClick={() => {
                        setActionError("");
                        setActionSuccess("");
                        setReviewMode("approve");
                      }}
                      className="flex-[2] bg-emerald-500 hover:bg-emerald-600 text-white py-3.5 rounded-xl font-bold flex items-center justify-center gap-2 shadow-lg shadow-emerald-500/20 transition-all cursor-pointer disabled:opacity-50"
                    >
                      <CheckCircle size={20} />
                      Approve & Verify Farmer
                    </button>
                  </div>
                )}
              </div>
            </div>
          ) : (
            !loading && (
              <div className="h-full min-h-[300px] flex flex-col items-center justify-center text-slate-500 p-6">
                <div className="w-16 h-16 bg-[#0f172a] rounded-full flex items-center justify-center mb-4">
                  <ShieldCheck size={32} />
                </div>
                <p>Select a pending KYC application to review details</p>
              </div>
            )
          )}
        </div>
      </div>
    </div>
  );
}
