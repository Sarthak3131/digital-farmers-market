import React, { useState, useEffect, useCallback, useRef } from "react";
import { Link } from "react-router-dom";
import { useAuth } from "../../context/AuthContext";
import farmerService from "../../services/farmerService";
import { getVerificationDisplayMeta } from "../../utils/farmerProfile";
import {
  KYC_DOC_TYPES,
  KYC_MAX_FILE_BYTES,
  canCreateLocalImagePreview,
  revokePreviewUrlSafely,
  isTrustedKycDocumentUrl,
  closePopupSafely,
  preOpenKycDocumentTab,
  navigateOrFallbackKycDocumentTab,
  formatKycFileSize,
  getKycDocTypeLabel,
  validateKycFile,
  createInitialKycForm,
  validateKycSubmissionForm,
  buildKycSubmissionFormData,
  formatKycHttpError,
  resolveEffectiveKycState,
  executeKycSubmissionFlow,
  splitKycDocuments,
} from "../../utils/farmerKyc";
import {
  ShieldCheck,
  CheckCircle2,
  Clock,
  AlertCircle,
  XCircle,
  RotateCcw,
  ArrowRight,
  Upload,
  FileText,
  Trash2,
  Eye,
  Lock,
  Loader2,
  Info,
  ExternalLink,
} from "lucide-react";

const STATUS_STEPS = [
  { key: "not_submitted", label: "Submit KYC" },
  { key: "pending_review", label: "Admin Review" },
  { key: "verified", label: "Verified" },
];

// Minimal deployment safeguard while live AWS S3 KYC storage is deferred
const KYC_UPLOADS_TEMPORARILY_UNAVAILABLE = true;

const formatDateTime = (value) => {
  if (!value) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return date.toLocaleString("en-IN", {
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
};

export default function Verification() {
  const { user, refreshUser } = useAuth();

  const [profile, setProfile] = useState(null);
  const [kycState, setKycState] = useState(null);
  const [form, setForm] = useState(() => createInitialKycForm());
  const [fieldErrors, setFieldErrors] = useState({});

  const [selectedFile, setSelectedFile] = useState(null);
  const [previewUrl, setPreviewUrl] = useState("");
  const fileInputRef = useRef(null);

  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [refreshWarning, setRefreshWarning] = useState("");
  const [retryingRefresh, setRetryingRefresh] = useState(false);
  const [awaitingConfirm, setAwaitingConfirm] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [submissionAcceptedLock, setSubmissionAcceptedLock] = useState(false);
  const [uploadProgress, setUploadProgress] = useState(0);
  const [submitError, setSubmitError] = useState("");
  const [submitSuccess, setSubmitSuccess] = useState("");
  const [openingDocId, setOpeningDocId] = useState(null);
  const [docAccessError, setDocAccessError] = useState("");
  const [blockedDocAccess, setBlockedDocAccess] = useState(null);

  const mountedRef = useRef(true);
  const fetchIdRef = useRef(0);
  const hasLoadedServerStateRef = useRef(false);
  const submittingRef = useRef(false);
  const pendingPopupRef = useRef(null);
  const openingDocRef = useRef(false);

  // Always revoke temporary browser object URLs on replacement or unmount
  useEffect(() => {
    return () => {
      revokePreviewUrlSafely(previewUrl);
    };
  }, [previewUrl]);

  // Clear transient signed fallback URL and close any un-navigated placeholder tab on unmount
  useEffect(() => {
    return () => {
      closePopupSafely(pendingPopupRef.current);
      pendingPopupRef.current = null;
      setBlockedDocAccess(null);
    };
  }, []);

  const loadVerificationData = useCallback(async ({ preserveLoadingState = false } = {}) => {
    const requestId = ++fetchIdRef.current;
    if (!preserveLoadingState) {
      setLoading(true);
    }
    setLoadError("");

    try {
      const [profileResult, kycResult] = await Promise.allSettled([
        farmerService.getMyProfile(),
        farmerService.getMyKycStatus(),
      ]);
      if (!mountedRef.current || fetchIdRef.current !== requestId) {
        return { ok: true, stale: true };
      }

      const nextProfile = profileResult.status === "fulfilled" ? profileResult.value : null;
      const nextKyc = kycResult.status === "fulfilled" ? kycResult.value : null;

      if (nextProfile) {
        setProfile(nextProfile);
        hasLoadedServerStateRef.current = true;
      }
      if (nextKyc) {
        setKycState(nextKyc);
        hasLoadedServerStateRef.current = true;
      }

      if (profileResult.status === "fulfilled" && kycResult.status === "fulfilled") {
        setForm(
          createInitialKycForm({
            profile: nextProfile,
            application: nextKyc?.application || null,
          })
        );
        setFieldErrors({});
        setLoadError("");
        setRefreshWarning("");
        setSubmissionAcceptedLock(false);
        return { ok: true };
      }

      const primaryErr =
        kycResult.status === "rejected" ? kycResult.reason : profileResult.reason;
      const formattedMessage = formatKycHttpError(primaryErr);

      if (!hasLoadedServerStateRef.current) {
        setLoadError(formattedMessage);
      } else {
        setRefreshWarning(
          `Your latest status could not be refreshed right now. ${formattedMessage}`
        );
      }

      return { ok: false, error: primaryErr, message: formattedMessage };
    } catch (err) {
      if (!mountedRef.current || fetchIdRef.current !== requestId) {
        return { ok: true, stale: true };
      }
      const formattedMessage = formatKycHttpError(err);
      if (!hasLoadedServerStateRef.current) {
        setLoadError(formattedMessage);
      } else {
        setRefreshWarning(
          `Your latest status could not be refreshed right now. ${formattedMessage}`
        );
      }
      return { ok: false, error: err, message: formattedMessage };
    } finally {
      if (mountedRef.current && fetchIdRef.current === requestId) {
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    void loadVerificationData({ preserveLoadingState: true });
    return () => {
      mountedRef.current = false;
    };
  }, [loadVerificationData]);

  const clearSelectedFile = useCallback(() => {
    setSelectedFile(null);
    setPreviewUrl("");
    setAwaitingConfirm(false);
    if (fileInputRef.current) {
      fileInputRef.current.value = "";
    }
  }, []);

  const handleFileChange = (e) => {
    const nextFile = e.target.files?.[0] || null;
    setSubmitError("");
    setSubmitSuccess("");
    setAwaitingConfirm(false);

    if (!nextFile) {
      return;
    }

    const fileError = validateKycFile(nextFile);
    if (fileError) {
      setFieldErrors((prev) => ({ ...prev, document: fileError }));
      if (fileInputRef.current) {
        fileInputRef.current.value = "";
      }
      return;
    }

    setFieldErrors((prev) => {
      const next = { ...prev };
      delete next.document;
      return next;
    });
    setSelectedFile(nextFile);
    if (canCreateLocalImagePreview(nextFile) && typeof URL?.createObjectURL === "function") {
      setPreviewUrl(URL.createObjectURL(nextFile));
    } else {
      setPreviewUrl("");
    }
  };

  const clearFieldError = (key) => {
    if (fieldErrors[key]) {
      setFieldErrors((prev) => {
        const next = { ...prev };
        delete next[key];
        return next;
      });
    }
    if (submitError) setSubmitError("");
    if (submitSuccess) setSubmitSuccess("");
  };

  const handleFieldChange = (field, value) => {
    setForm((prev) => ({ ...prev, [field]: value }));
    setAwaitingConfirm(false);
    clearFieldError(field);
  };

  const handleAddressChange = (subField, value) => {
    setForm((prev) => ({
      ...prev,
      farmAddress: {
        ...prev.farmAddress,
        [subField]: value,
      },
    }));
    setAwaitingConfirm(false);
    clearFieldError(`farmAddress.${subField}`);
  };

  const handleRetryRefresh = useCallback(async () => {
    if (retryingRefresh || submitting || submittingRef.current) return;
    setRetryingRefresh(true);
    try {
      const [kycRefreshResult, authRefreshResult] = await Promise.all([
        loadVerificationData({ preserveLoadingState: true }),
        typeof refreshUser === "function" ? refreshUser() : Promise.resolve({ success: true }),
      ]);
      if (!mountedRef.current) return;

      if (kycRefreshResult?.ok !== false && authRefreshResult?.success === false && !authRefreshResult?.stale) {
        setRefreshWarning(
          `Your latest status could not be refreshed right now. ${
            authRefreshResult?.message || "Session synchronization failed."
          }`
        );
      } else if (kycRefreshResult?.ok !== false) {
        setRefreshWarning("");
        setSubmissionAcceptedLock(false);
      }
    } catch (err) {
      if (!mountedRef.current) return;
      setRefreshWarning(
        `Your latest status could not be refreshed right now. ${formatKycHttpError(err)}`
      );
    } finally {
      if (mountedRef.current) {
        setRetryingRefresh(false);
      }
    }
  }, [loadVerificationData, refreshUser, retryingRefresh, submitting]);

  const handleReviewBeforeSubmit = (e) => {
    e.preventDefault();
    if (
      KYC_UPLOADS_TEMPORARILY_UNAVAILABLE ||
      submitting ||
      submittingRef.current ||
      submissionAcceptedLock
    ) {
      return;
    }

    setSubmitError("");
    setSubmitSuccess("");

    const validation = validateKycSubmissionForm(form, selectedFile, { requireFile: true });
    if (!validation.isValid) {
      setFieldErrors(validation.errors);
      setSubmitError("Please fix the highlighted KYC fields or file selection before continuing.");
      setAwaitingConfirm(false);
      return;
    }

    setFieldErrors({});
    setAwaitingConfirm(true);
  };

  const handleConfirmSubmit = async () => {
    if (
      KYC_UPLOADS_TEMPORARILY_UNAVAILABLE ||
      submitting ||
      submittingRef.current ||
      submissionAcceptedLock
    ) {
      return;
    }

    const validation = validateKycSubmissionForm(form, selectedFile, { requireFile: true });
    if (!validation.isValid) {
      setFieldErrors(validation.errors);
      setAwaitingConfirm(false);
      return;
    }

    submittingRef.current = true;
    setSubmitting(true);
    setUploadProgress(10);
    setSubmitError("");
    setSubmitSuccess("");
    setRefreshWarning("");

    try {
      const payload = buildKycSubmissionFormData(form, selectedFile);
      const result = await executeKycSubmissionFlow({
        payload,
        previousKycState: kycState,
        submitKyc: (fd) =>
          farmerService.submitMyKyc(fd, null, (evt) => {
            if (!mountedRef.current || !evt?.total) return;
            const pct = Math.min(95, Math.max(15, Math.round((evt.loaded / evt.total) * 100)));
            setUploadProgress(pct);
          }),
        refreshKycData: () => loadVerificationData({ preserveLoadingState: true }),
        refreshUser: typeof refreshUser === "function" ? () => refreshUser() : undefined,
        onSubmitSuccess: (response, nextKycState) => {
          if (!mountedRef.current) return;
          hasLoadedServerStateRef.current = true;
          if (nextKycState) {
            setKycState(nextKycState);
            setProfile((prev) =>
              prev
                ? {
                    ...prev,
                    isVerified: Boolean(nextKycState.isVerified),
                    kycStatus: nextKycState.kycStatus || prev.kycStatus,
                  }
                : prev
            );
          }
          setUploadProgress(100);
          setSubmissionAcceptedLock(true);
          clearSelectedFile();
          setSubmitError("");
          setSubmitSuccess(response?.message || "KYC application submitted for review.");
        },
      });

      if (!mountedRef.current) return;

      if (!result.submitted) {
        // Retain selectedFile and form values so farmer can retry cleanly
        setAwaitingConfirm(false);
        setUploadProgress(0);
        setSubmitError(formatKycHttpError(result.submitError));

        if (result.submitError?.response?.status === 409) {
          await Promise.allSettled([
            loadVerificationData({ preserveLoadingState: true }),
            typeof refreshUser === "function" ? refreshUser() : Promise.resolve(),
          ]);
        }
        return;
      }

      if (result.refreshError) {
        setRefreshWarning(
          "Your KYC submission succeeded, but the latest status could not be refreshed right now."
        );
      } else {
        setRefreshWarning("");
        setSubmissionAcceptedLock(false);
      }
    } finally {
      submittingRef.current = false;
      if (mountedRef.current) {
        setSubmitting(false);
      }
    }
  };

  const handleOpenOwnDocument = async (doc) => {
    if (
      !doc?._id ||
      doc.isActive === false ||
      doc.storageDeleted ||
      openingDocId ||
      openingDocRef.current
    ) {
      return;
    }

    openingDocRef.current = true;
    setOpeningDocId(doc._id);
    setDocAccessError("");
    setBlockedDocAccess(null);

    // Pre-open synchronously inside user gesture and sever opener immediately before async API fetch
    const preOpenedTab = preOpenKycDocumentTab();
    pendingPopupRef.current = preOpenedTab;

    try {
      const data = await farmerService.getMyKycDocumentAccessUrl(doc._id);
      if (!mountedRef.current) {
        closePopupSafely(preOpenedTab);
        pendingPopupRef.current = null;
        return;
      }

      if (!data?.url || !isTrustedKycDocumentUrl(data.url)) {
        closePopupSafely(preOpenedTab);
        pendingPopupRef.current = null;
        setDocAccessError(
          data?.url
            ? "Document access link could not be verified as a trusted storage endpoint."
            : "Document access link was not returned by the server."
        );
        return;
      }

      pendingPopupRef.current = null;
      const navResult = navigateOrFallbackKycDocumentTab(preOpenedTab, data.url);
      if (navResult.invalidUrl) {
        setDocAccessError("Document access link could not be verified as a trusted storage endpoint.");
      } else if (!navResult.opened && navResult.fallbackUrl) {
        setBlockedDocAccess({
          docId: doc._id,
          url: navResult.fallbackUrl,
        });
      }
    } catch (err) {
      closePopupSafely(preOpenedTab);
      pendingPopupRef.current = null;
      if (!mountedRef.current) return;
      setDocAccessError(formatKycHttpError(err));
    } finally {
      openingDocRef.current = false;
      if (mountedRef.current) {
        setOpeningDocId(null);
      }
    }
  };

  if (loading) {
    return (
      <div
        className="max-w-3xl mx-auto space-y-6"
        aria-busy="true"
        aria-label="Loading verification status"
      >
        <div className="h-28 bg-white rounded-2xl border border-slate-200 animate-pulse" />
        <div className="h-72 bg-white rounded-2xl border border-slate-200 animate-pulse" />
      </div>
    );
  }

  if (loadError && !kycState && !profile) {
    return (
      <div className="max-w-2xl mx-auto py-8">
        <div
          role="alert"
          className="bg-white rounded-2xl border border-rose-200 p-6 sm:p-8 shadow-xs text-center space-y-4"
        >
          <div className="w-12 h-12 rounded-2xl bg-rose-50 text-rose-600 flex items-center justify-center mx-auto">
            <AlertCircle className="w-6 h-6" />
          </div>
          <div>
            <h1 className="text-xl font-bold text-slate-900">Unable to Load KYC Status</h1>
            <p className="text-sm text-slate-600 mt-1">{loadError}</p>
          </div>
          <button
            type="button"
            onClick={() => void loadVerificationData()}
            className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white text-sm font-semibold transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500"
          >
            <RotateCcw className="w-4 h-4" />
            Retry
          </button>
        </div>
      </div>
    );
  }

  const application = kycState?.application || null;
  const currentStatus = resolveEffectiveKycState({
    kycState,
    profile,
    authUser: user,
  });
  const meta = getVerificationDisplayMeta(currentStatus);
  const { activeDocuments, historicalDocuments } = splitKycDocuments(application?.documents || []);
  const decisionHistory = Array.isArray(application?.decisionHistory)
    ? application.decisionHistory
    : [];
  const showSubmissionForm =
    !KYC_UPLOADS_TEMPORARILY_UNAVAILABLE &&
    !submissionAcceptedLock &&
    (currentStatus === "not_submitted" || currentStatus === "rejected");
  const isResubmission = currentStatus === "rejected";

  const renderStatusIcon = () => {
    switch (currentStatus) {
      case "verified":
        return <CheckCircle2 className="w-8 h-8 text-emerald-600" />;
      case "pending_review":
        return <Clock className="w-8 h-8 text-amber-600" />;
      case "rejected":
        return <XCircle className="w-8 h-8 text-rose-600" />;
      default:
        return <ShieldCheck className="w-8 h-8 text-slate-600" />;
    }
  };

  const iconBgClass =
    currentStatus === "verified"
      ? "bg-emerald-50 border-emerald-200"
      : currentStatus === "pending_review"
      ? "bg-amber-50 border-amber-200"
      : currentStatus === "rejected"
      ? "bg-rose-50 border-rose-200"
      : "bg-slate-100 border-slate-200";

  return (
    <div className="max-w-3xl mx-auto space-y-6 min-w-0">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h1 className="text-2xl font-black text-slate-900 tracking-tight">
            Seller Verification &amp; KYC
          </h1>
          <p className="text-sm text-slate-500 mt-0.5">
            Verify your identity and farm ownership securely to unlock verified producer trust
          </p>
        </div>
        <button
          type="button"
          disabled={submitting || retryingRefresh}
          onClick={() => void handleRetryRefresh()}
          className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 disabled:opacity-50 text-slate-700 text-xs font-semibold transition-colors self-start sm:self-auto cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500"
        >
          <RotateCcw className={`w-3.5 h-3.5 ${retryingRefresh ? "animate-spin" : ""}`} />
          {retryingRefresh ? "Refreshing..." : "Refresh Status"}
        </button>
      </div>

      {/* Feedback Alerts */}
      {submitSuccess && (
        <div
          role="status"
          className="bg-emerald-50 border border-emerald-200 text-emerald-900 rounded-2xl p-4 flex items-start gap-3 text-sm"
        >
          <CheckCircle2 className="w-5 h-5 text-emerald-700 shrink-0 mt-0.5" />
          <p className="font-medium">{submitSuccess}</p>
        </div>
      )}

      {refreshWarning && (
        <div
          role="status"
          aria-live="polite"
          className="bg-amber-50 border border-amber-200 text-amber-950 rounded-2xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-sm"
        >
          <div className="flex items-start gap-3 min-w-0">
            <AlertCircle className="w-5 h-5 text-amber-700 shrink-0 mt-0.5" />
            <div className="min-w-0">
              <p className="font-semibold">Status refresh unavailable</p>
              <p className="text-amber-900 mt-0.5">{refreshWarning}</p>
            </div>
          </div>
          <button
            type="button"
            disabled={retryingRefresh || submitting}
            onClick={() => void handleRetryRefresh()}
            className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-xl border border-amber-300 bg-white hover:bg-amber-100/70 disabled:opacity-50 text-xs font-semibold text-amber-950 shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500"
          >
            <RotateCcw className={`w-3.5 h-3.5 ${retryingRefresh ? "animate-spin" : ""}`} />
            {retryingRefresh ? "Retrying..." : "Retry Refresh"}
          </button>
        </div>
      )}

      {(submitError || docAccessError) && (
        <div
          role="alert"
          className="bg-rose-50 border border-rose-200 text-rose-900 rounded-2xl p-4 flex items-start gap-3 text-sm"
        >
          <AlertCircle className="w-5 h-5 text-rose-600 shrink-0 mt-0.5" />
          <div className="min-w-0 flex-1">
            <p className="font-semibold">Action could not be completed</p>
            <p className="text-rose-800 mt-0.5">{submitError || docAccessError}</p>
          </div>
        </div>
      )}

      {/* Authoritative Status Card */}
      <section
        aria-labelledby="verification-status-heading"
        className="bg-white rounded-2xl border border-slate-200 p-5 sm:p-7 shadow-2xs space-y-5"
      >
        <div className="flex flex-col sm:flex-row sm:items-start gap-4">
          <div
            className={`w-14 h-14 sm:w-16 sm:h-16 rounded-2xl border flex items-center justify-center shrink-0 ${iconBgClass}`}
          >
            {renderStatusIcon()}
          </div>

          <div className="space-y-1.5 min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2.5">
              <h2 id="verification-status-heading" className="text-xl font-bold text-slate-900">
                {meta.headline}
              </h2>
              <span
                className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-semibold border ${meta.badgeClass}`}
              >
                {meta.label}
              </span>
            </div>
            <p className="text-sm text-slate-600 leading-relaxed">{meta.summary}</p>
          </div>
        </div>

        {/* Step Indicator */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 pt-1">
          {STATUS_STEPS.map((stepItem, index) => {
            const activeIdx =
              currentStatus === "verified" ? 2 : currentStatus === "pending_review" ? 1 : 0;
            const isReached = currentStatus !== "rejected" ? index <= activeIdx : index === 0;

            return (
              <div
                key={stepItem.key}
                className={`rounded-xl border px-3.5 py-2.5 flex items-center gap-2.5 ${
                  isReached
                    ? "bg-emerald-50/70 border-emerald-200 text-emerald-900"
                    : "bg-slate-50 border-slate-200 text-slate-500"
                }`}
              >
                <span
                  className={`w-6 h-6 rounded-full text-xs font-bold flex items-center justify-center shrink-0 ${
                    isReached ? "bg-emerald-700 text-white" : "bg-slate-200 text-slate-600"
                  }`}
                >
                  {index + 1}
                </span>
                <span className="text-xs font-semibold">{stepItem.label}</span>
              </div>
            );
          })}
        </div>

        {/* Rejected Feedback Box */}
        {currentStatus === "rejected" && (
          <div
            role="status"
            className="rounded-xl bg-rose-50 border border-rose-200 p-4 space-y-1.5"
          >
            <p className="text-xs font-bold uppercase tracking-wider text-rose-700">
              Admin Review Reason
            </p>
            <p className="text-sm font-medium text-rose-950">
              {application?.rejectionReason ||
                "Your verification review was not approved. Please upload an updated, legible document below."}
            </p>
            {application?.reviewedAt && (
              <p className="text-xs text-rose-700">
                Reviewed on {formatDateTime(application.reviewedAt)}
              </p>
            )}
          </div>
        )}

        {/* Why Verification Helps (shown on initial unsubmitted) */}
        {currentStatus === "not_submitted" && (
          <div className="rounded-xl bg-slate-50 border border-slate-200 p-4 flex items-start gap-3">
            <Info className="w-5 h-5 text-emerald-700 shrink-0 mt-0.5" />
            <div className="text-sm text-slate-700 space-y-1">
              <p className="font-semibold text-slate-900">Why KYC verification matters</p>
              <p>
                Completing KYC earns your farm a Verified Producer badge on produce listings and
                auctions, helping buyers trust your harvests and contact details. Documents are
                stored privately and used strictly for admin verification.
              </p>
            </div>
          </div>
        )}

        {/* Submitted Summary for Pending Review / Verified */}
        {(currentStatus === "pending_review" || currentStatus === "verified") && (
          <div className="border-t border-slate-100 pt-4 space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 text-sm">
              <div>
                <p className="text-xs font-medium text-slate-400 uppercase tracking-wider">
                  Applicant / Farm
                </p>
                <p className="font-semibold text-slate-800 mt-0.5 truncate">
                  {application?.applicantDetails?.fullName || profile?.name || user?.name || "—"}
                </p>
                <p className="text-xs text-slate-500 truncate">
                  {application?.applicantDetails?.farmName || profile?.farmName || "Farm profile"}
                </p>
              </div>
              <div>
                <p className="text-xs font-medium text-slate-400 uppercase tracking-wider">
                  {currentStatus === "verified" ? "Verification Standing" : "Submitted On"}
                </p>
                <p className="font-semibold text-slate-800 mt-0.5">
                  {currentStatus === "verified"
                    ? application?.reviewedAt
                      ? `Verified ${formatDateTime(application.reviewedAt)}`
                      : "Verified on Account"
                    : formatDateTime(application?.submittedAt) || "Recently submitted"}
                </p>
              </div>
              <div>
                <p className="text-xs font-medium text-slate-400 uppercase tracking-wider">
                  Privacy Protection
                </p>
                <p className="font-semibold text-slate-800 mt-0.5 inline-flex items-center gap-1.5">
                  <Lock className="w-3.5 h-3.5 text-emerald-700" />
                  Private Encrypted Storage
                </p>
              </div>
            </div>

            {activeDocuments.length > 0 && (
              <div className="space-y-2">
                <p className="text-xs font-semibold uppercase tracking-wider text-slate-500">
                  Submitted Document
                </p>
                {activeDocuments.map((doc) => (
                  <div
                    key={doc._id}
                    className="rounded-xl border border-slate-200 bg-slate-50 p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                  >
                    <div className="flex items-start gap-3 min-w-0">
                      <FileText className="w-5 h-5 text-emerald-700 shrink-0 mt-0.5" />
                      <div className="min-w-0">
                        <p className="text-sm font-semibold text-slate-900 truncate">
                          {getKycDocTypeLabel(doc.docType)}
                        </p>
                        <p className="text-xs text-slate-500 truncate">
                          {doc.originalName || "KYC document"} · {formatKycFileSize(doc.sizeBytes)}
                          {doc.uploadedAt ? ` · Uploaded ${formatDateTime(doc.uploadedAt)}` : ""}
                        </p>
                      </div>
                    </div>
                    <button
                      type="button"
                      disabled={openingDocId === doc._id}
                      onClick={() => void handleOpenOwnDocument(doc)}
                      className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-lg bg-white border border-slate-300 hover:bg-slate-100 disabled:opacity-50 text-xs font-semibold text-slate-800 shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500"
                    >
                      {openingDocId === doc._id ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Eye className="w-3.5 h-3.5" />
                      )}
                      {openingDocId === doc._id ? "Opening..." : "View Document"}
                    </button>
                  </div>
                ))}

                {blockedDocAccess?.url && isTrustedKycDocumentUrl(blockedDocAccess.url) && (
                  <div
                    role="alert"
                    className="rounded-xl border border-amber-200 bg-amber-50 p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-sm text-amber-950"
                  >
                    <div className="flex items-start gap-2.5 min-w-0">
                      <AlertCircle className="w-5 h-5 text-amber-700 shrink-0 mt-0.5" />
                      <div className="min-w-0">
                        <p className="font-semibold">Your browser blocked the document popup.</p>
                        <p className="text-xs text-amber-800 mt-0.5">
                          Use the temporary link below to inspect your document in a new tab.
                        </p>
                      </div>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <a
                        href={blockedDocAccess.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-bold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500"
                      >
                        <ExternalLink className="w-3.5 h-3.5" />
                        Open document
                      </a>
                      <button
                        type="button"
                        onClick={() => setBlockedDocAccess(null)}
                        className="px-3 py-2 rounded-lg border border-amber-300 bg-white hover:bg-amber-100/70 text-xs font-semibold text-amber-900 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500"
                      >
                        Dismiss
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}

            {currentStatus === "verified" && !application && (
              <p className="text-xs text-slate-500">
                Your seller account was verified prior to the new document vault workflow. No
                additional document upload is required.
              </p>
            )}
          </div>
        )}

        {/* Preserved Prior Submission & Review History */}
        {(historicalDocuments.length > 0 || decisionHistory.length > 0) && (
          <div className="border-t border-slate-100 pt-4 space-y-3">
            <h3 className="text-xs font-bold uppercase tracking-wider text-slate-500">
              Previous Submission &amp; Review History
            </h3>
            {historicalDocuments.length > 0 && (
              <div className="space-y-2">
                {historicalDocuments.map((oldDoc) => (
                  <div
                    key={oldDoc._id}
                    className="rounded-xl border border-slate-200 bg-slate-50/70 px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600"
                  >
                    <span className="truncate font-medium">
                      {getKycDocTypeLabel(oldDoc.docType)} ({oldDoc.originalName || "previous file"})
                    </span>
                    <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full bg-slate-200/80 text-slate-700 font-semibold">
                      Superseded{oldDoc.storageDeleted ? " · File Removed" : ""}
                    </span>
                  </div>
                ))}
              </div>
            )}
            {decisionHistory.length > 0 && (
              <div className="space-y-1.5">
                {decisionHistory.map((entry, idx) => (
                  <div
                    key={`${entry.decision}-${idx}`}
                    className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-1 text-xs bg-slate-50 rounded-lg px-3 py-2 border border-slate-100"
                  >
                    <div className="text-slate-700">
                      <span className="font-bold uppercase text-slate-900 mr-2">
                        {entry.decision}
                      </span>
                      {entry.reason && <span>— {entry.reason}</span>}
                    </div>
                    <span className="text-slate-400 shrink-0">
                      {formatDateTime(entry.reviewedAt) || ""}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </section>

      {/* Deferred KYC Notice (while live KYC storage is temporarily unavailable) */}
      {KYC_UPLOADS_TEMPORARILY_UNAVAILABLE && currentStatus !== "verified" && (
        <section
          role="status"
          aria-live="polite"
          aria-labelledby="kyc-deferred-heading"
          className="bg-amber-50 border border-amber-200 text-amber-950 rounded-2xl p-5 sm:p-6 flex items-start gap-3.5 text-sm shadow-2xs"
        >
          <AlertCircle className="w-5 h-5 text-amber-700 shrink-0 mt-0.5" />
          <div className="space-y-1.5 min-w-0">
            <h2 id="kyc-deferred-heading" className="text-base font-bold text-amber-950">
              KYC document submission is temporarily unavailable
            </h2>
            <p className="text-amber-900 leading-relaxed">
              Online verification document uploads are temporarily paused in this deployment
              environment. Your current verification standing remains accurate and all other
              Farmer Portal tools continue to operate normally.
            </p>
            <div className="pt-1">
              <Link
                to="/farmer/profile"
                className="inline-flex items-center gap-1.5 text-xs font-semibold text-amber-900 hover:text-amber-950 underline underline-offset-2"
              >
                <span>Back to Farmer Profile</span>
                <ArrowRight className="w-3.5 h-3.5" />
              </Link>
            </div>
          </div>
        </section>
      )}

      {/* Submission / Resubmission Form (only for not_submitted or rejected) */}
      {showSubmissionForm && (
        <form
          onSubmit={handleReviewBeforeSubmit}
          noValidate
          aria-labelledby="kyc-form-heading"
          className="bg-white rounded-2xl border border-slate-200 p-5 sm:p-7 shadow-2xs space-y-6"
        >
          <div>
            <h2 id="kyc-form-heading" className="text-lg font-bold text-slate-900">
              {isResubmission ? "Resubmit KYC Verification" : "Submit KYC Document"}
            </h2>
            <p className="text-xs text-slate-500 mt-1">
              Accepted formats: JPEG, PNG, or PDF · Maximum size:{" "}
              {formatKycFileSize(KYC_MAX_FILE_BYTES)} (1 document per submission)
            </p>
          </div>

          {/* Document Selection */}
          <div className="space-y-3">
            <div>
              <label htmlFor="kyc-doc-type" className="block text-sm font-semibold text-slate-700 mb-1.5">
                Document Category *
              </label>
              <select
                id="kyc-doc-type"
                value={form.docType}
                disabled={submitting}
                onChange={(e) => handleFieldChange("docType", e.target.value)}
                className="w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 focus:border-emerald-600 focus:outline-none focus:ring-2 focus:ring-emerald-500/20"
              >
                {KYC_DOC_TYPES.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
              {fieldErrors.docType && (
                <p className="text-xs text-rose-600 mt-1">{fieldErrors.docType}</p>
              )}
            </div>

            <div>
              <label htmlFor="kyc-file-input" className="block text-sm font-semibold text-slate-700 mb-1.5">
                {isResubmission ? "Replacement Verification Document *" : "Verification Document *"}
              </label>

              <div className="relative">
                <input
                  ref={fileInputRef}
                  id="kyc-file-input"
                  type="file"
                  accept=".jpg,.jpeg,.png,.pdf,image/jpeg,image/png,application/pdf"
                  disabled={submitting}
                  onChange={handleFileChange}
                  aria-invalid={Boolean(fieldErrors.document)}
                  aria-describedby={
                    fieldErrors.document ? "kyc-file-hint kyc-file-error" : "kyc-file-hint"
                  }
                  className="peer sr-only"
                />

                {!selectedFile ? (
                  <label
                    htmlFor="kyc-file-input"
                    className={`flex flex-col items-center justify-center rounded-2xl border-2 border-dashed p-6 text-center cursor-pointer transition-colors peer-focus-visible:outline-none peer-focus-visible:ring-2 peer-focus-visible:ring-emerald-500 peer-focus-visible:ring-offset-2 peer-focus-visible:border-emerald-600 peer-disabled:opacity-50 peer-disabled:cursor-not-allowed ${
                      fieldErrors.document
                        ? "border-rose-300 bg-rose-50/40"
                        : "border-slate-300 bg-slate-50 hover:border-emerald-500 hover:bg-emerald-50/30"
                    }`}
                  >
                    <Upload className="w-7 h-7 text-emerald-700 mb-2" />
                    <span className="text-sm font-semibold text-slate-800">
                      Choose a clear photo or PDF scan
                    </span>
                    <span id="kyc-file-hint" className="text-xs text-slate-500 mt-1">
                      JPG, PNG, or PDF up to 5 MB
                    </span>
                  </label>
                ) : (
                  <div className="rounded-2xl border border-emerald-200 bg-emerald-50/40 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4 peer-focus-visible:[&_[data-kyc-replace]]:outline-none peer-focus-visible:[&_[data-kyc-replace]]:ring-2 peer-focus-visible:[&_[data-kyc-replace]]:ring-emerald-500 peer-focus-visible:[&_[data-kyc-replace]]:ring-offset-2 peer-disabled:[&_[data-kyc-replace]]:opacity-50 peer-disabled:[&_[data-kyc-replace]]:cursor-not-allowed">
                    <div className="flex items-center gap-3.5 min-w-0">
                      {previewUrl ? (
                        <img
                          src={previewUrl}
                          alt="Selected KYC document preview"
                          className="w-16 h-16 rounded-xl object-cover border border-slate-200 shrink-0 bg-white"
                        />
                      ) : (
                        <div className="w-14 h-14 rounded-xl bg-white border border-slate-200 flex items-center justify-center shrink-0">
                          <FileText className="w-6 h-6 text-emerald-700" />
                        </div>
                      )}
                      <div className="min-w-0">
                        <p className="text-sm font-semibold text-slate-900 truncate">
                          {selectedFile.name}
                        </p>
                        <p id="kyc-file-hint" className="text-xs text-slate-600 mt-0.5">
                          {formatKycFileSize(selectedFile.size)} · Ready to upload
                        </p>
                      </div>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      <label
                        htmlFor="kyc-file-input"
                        data-kyc-replace="true"
                        className="px-3 py-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 cursor-pointer transition-colors"
                      >
                        Replace Document
                      </label>
                      <button
                        type="button"
                        disabled={submitting}
                        onClick={clearSelectedFile}
                        className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-rose-200 bg-white hover:bg-rose-50 text-xs font-semibold text-rose-700 cursor-pointer disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-500"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        Remove
                      </button>
                    </div>
                  </div>
                )}
              </div>
              {fieldErrors.document && (
                <p id="kyc-file-error" role="alert" className="text-xs text-rose-600 mt-1.5 font-medium">
                  {fieldErrors.document}
                </p>
              )}
            </div>
          </div>

          {/* Applicant & Farm Details */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-2 border-t border-slate-100">
            <div>
              <label htmlFor="kyc-fullName" className="block text-sm font-semibold text-slate-700 mb-1">
                Applicant Full Name *
              </label>
              <input
                id="kyc-fullName"
                type="text"
                maxLength={120}
                value={form.fullName}
                disabled={submitting}
                onChange={(e) => handleFieldChange("fullName", e.target.value)}
                aria-invalid={Boolean(fieldErrors.fullName)}
                className="w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm text-slate-900 focus:border-emerald-600 focus:outline-none"
                required
              />
              {fieldErrors.fullName && (
                <p className="text-xs text-rose-600 mt-1">{fieldErrors.fullName}</p>
              )}
            </div>

            <div>
              <label htmlFor="kyc-phone" className="block text-sm font-semibold text-slate-700 mb-1">
                Contact Phone *
              </label>
              <input
                id="kyc-phone"
                type="tel"
                maxLength={20}
                value={form.phone}
                disabled={submitting}
                onChange={(e) => handleFieldChange("phone", e.target.value)}
                placeholder="+91 98765 43210"
                aria-invalid={Boolean(fieldErrors.phone)}
                className="w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm text-slate-900 focus:border-emerald-600 focus:outline-none"
                required
              />
              {fieldErrors.phone && (
                <p className="text-xs text-rose-600 mt-1">{fieldErrors.phone}</p>
              )}
            </div>

            <div>
              <label htmlFor="kyc-dob" className="block text-sm font-semibold text-slate-700 mb-1">
                Date of Birth (Optional)
              </label>
              <input
                id="kyc-dob"
                type="date"
                value={form.dob}
                disabled={submitting}
                onChange={(e) => handleFieldChange("dob", e.target.value)}
                className="w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm text-slate-900 focus:border-emerald-600 focus:outline-none"
              />
              {fieldErrors.dob && <p className="text-xs text-rose-600 mt-1">{fieldErrors.dob}</p>}
            </div>

            <div>
              <label htmlFor="kyc-panMasked" className="block text-sm font-semibold text-slate-700 mb-1">
                Masked PAN (Optional)
              </label>
              <input
                id="kyc-panMasked"
                type="text"
                maxLength={10}
                value={form.panMasked}
                disabled={submitting}
                onChange={(e) => handleFieldChange("panMasked", e.target.value.toUpperCase())}
                placeholder="ABCDE****F"
                aria-invalid={Boolean(fieldErrors.panMasked)}
                className="w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm font-mono uppercase text-slate-900 focus:border-emerald-600 focus:outline-none"
              />
              <p className="text-[11px] text-slate-500 mt-1">
                For privacy, mask the middle digits with **** (e.g. ABCDE****F).
              </p>
              {fieldErrors.panMasked && (
                <p className="text-xs text-rose-600 mt-1">{fieldErrors.panMasked}</p>
              )}
            </div>

            <div>
              <label htmlFor="kyc-farmName" className="block text-sm font-semibold text-slate-700 mb-1">
                Farm Name (Optional)
              </label>
              <input
                id="kyc-farmName"
                type="text"
                maxLength={120}
                value={form.farmName}
                disabled={submitting}
                onChange={(e) => handleFieldChange("farmName", e.target.value)}
                className="w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm text-slate-900 focus:border-emerald-600 focus:outline-none"
              />
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label
                  htmlFor="kyc-farmSizeAcres"
                  className="block text-sm font-semibold text-slate-700 mb-1"
                >
                  Acres
                </label>
                <input
                  id="kyc-farmSizeAcres"
                  type="number"
                  min="0"
                  max="100000"
                  step="0.01"
                  value={form.farmSizeAcres}
                  disabled={submitting}
                  onChange={(e) => handleFieldChange("farmSizeAcres", e.target.value)}
                  className="w-full rounded-xl border border-slate-300 px-3 py-2.5 text-sm text-slate-900 focus:border-emerald-600 focus:outline-none"
                />
                {fieldErrors.farmSizeAcres && (
                  <p className="text-xs text-rose-600 mt-1">{fieldErrors.farmSizeAcres}</p>
                )}
              </div>
              <div>
                <label
                  htmlFor="kyc-primaryCrop"
                  className="block text-sm font-semibold text-slate-700 mb-1"
                >
                  Primary Crop
                </label>
                <input
                  id="kyc-primaryCrop"
                  type="text"
                  maxLength={80}
                  value={form.primaryCrop}
                  disabled={submitting}
                  onChange={(e) => handleFieldChange("primaryCrop", e.target.value)}
                  className="w-full rounded-xl border border-slate-300 px-3 py-2.5 text-sm text-slate-900 focus:border-emerald-600 focus:outline-none"
                />
              </div>
            </div>
          </div>

          {/* Farm Address */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
            <div className="sm:col-span-2">
              <label htmlFor="kyc-street" className="block text-xs font-semibold text-slate-600 mb-1">
                Farm Street / Village Address
              </label>
              <input
                id="kyc-street"
                type="text"
                maxLength={150}
                value={form.farmAddress.street}
                disabled={submitting}
                onChange={(e) => handleAddressChange("street", e.target.value)}
                className="w-full rounded-xl border border-slate-300 px-3.5 py-2 text-sm text-slate-900 focus:border-emerald-600 focus:outline-none"
              />
            </div>
            <div>
              <label htmlFor="kyc-city" className="block text-xs font-semibold text-slate-600 mb-1">
                City / Taluka
              </label>
              <input
                id="kyc-city"
                type="text"
                maxLength={80}
                value={form.farmAddress.city}
                disabled={submitting}
                onChange={(e) => handleAddressChange("city", e.target.value)}
                className="w-full rounded-xl border border-slate-300 px-3.5 py-2 text-sm text-slate-900 focus:border-emerald-600 focus:outline-none"
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label htmlFor="kyc-state" className="block text-xs font-semibold text-slate-600 mb-1">
                  State
                </label>
                <input
                  id="kyc-state"
                  type="text"
                  maxLength={80}
                  value={form.farmAddress.state}
                  disabled={submitting}
                  onChange={(e) => handleAddressChange("state", e.target.value)}
                  className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-emerald-600 focus:outline-none"
                />
              </div>
              <div>
                <label
                  htmlFor="kyc-pincode"
                  className="block text-xs font-semibold text-slate-600 mb-1"
                >
                  Pincode
                </label>
                <input
                  id="kyc-pincode"
                  type="text"
                  inputMode="numeric"
                  maxLength={6}
                  value={form.farmAddress.pincode}
                  disabled={submitting}
                  onChange={(e) => handleAddressChange("pincode", e.target.value)}
                  className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-emerald-600 focus:outline-none"
                />
                {fieldErrors["farmAddress.pincode"] && (
                  <p className="text-xs text-rose-600 mt-1">
                    {fieldErrors["farmAddress.pincode"]}
                  </p>
                )}
              </div>
            </div>
          </div>

          {/* Upload Progress Indicator */}
          {submitting && (
            <div className="space-y-1.5" role="status" aria-live="polite">
              <div className="flex items-center justify-between text-xs font-semibold text-emerald-800">
                <span className="inline-flex items-center gap-1.5">
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  Uploading securely to private storage...
                </span>
                <span>{uploadProgress}%</span>
              </div>
              <div className="w-full h-2 rounded-full bg-slate-100 overflow-hidden">
                <div
                  className="h-full bg-emerald-600 transition-all"
                  style={{ width: `${uploadProgress}%` }}
                />
              </div>
            </div>
          )}

          {/* Final Submission Footer with Accessible Inline Confirmation */}
          <div className="pt-2 border-t border-slate-100">
            {awaitingConfirm ? (
              <div className="rounded-xl bg-emerald-50 border border-emerald-200 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <p className="text-sm font-medium text-emerald-950">
                  Confirm submission of <span className="font-bold">{selectedFile?.name}</span>{" "}
                  for admin KYC verification?
                </p>
                <div className="flex items-center gap-2.5 shrink-0">
                  <button
                    type="button"
                    disabled={submitting}
                    onClick={() => setAwaitingConfirm(false)}
                    className="px-4 py-2 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 cursor-pointer disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500"
                  >
                    Edit Details
                  </button>
                  <button
                    type="button"
                    disabled={submitting}
                    onClick={() => void handleConfirmSubmit()}
                    className="inline-flex items-center gap-1.5 px-5 py-2 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-bold cursor-pointer disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500"
                  >
                    {submitting ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <CheckCircle2 className="w-3.5 h-3.5" />
                    )}
                    {submitting ? "Submitting..." : "Confirm & Upload"}
                  </button>
                </div>
              </div>
            ) : (
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <Link
                  to="/farmer/profile"
                  className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-600 hover:text-slate-900"
                >
                  <span>Update Farm Profile Defaults</span>
                  <ArrowRight className="w-3.5 h-3.5" />
                </Link>
                <button
                  type="submit"
                  disabled={submitting}
                  className="inline-flex items-center justify-center gap-2 px-6 py-2.5 rounded-xl bg-emerald-700 hover:bg-emerald-800 disabled:opacity-50 text-white text-sm font-bold transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500"
                >
                  <ShieldCheck className="w-4 h-4" />
                  {isResubmission ? "Resubmit for Verification" : "Submit for Verification"}
                </button>
              </div>
            )}
          </div>
        </form>
      )}
    </div>
  );
}
