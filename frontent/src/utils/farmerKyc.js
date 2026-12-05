export const KYC_MAX_FILE_BYTES = 5 * 1024 * 1024; // 5 MB

export const KYC_DOC_TYPES = [
  { value: "identity_proof", label: "Government Identity Proof (Aadhaar / Voter ID / Passport)" },
  { value: "land_record", label: "Land Ownership Record (7/12 Extract / RoR)" },
  { value: "pan_card", label: "PAN Card" },
  { value: "kcc", label: "Kisan Credit Card (KCC)" },
];

export const KYC_DOC_TYPE_VALUES = new Set(KYC_DOC_TYPES.map((d) => d.value));

export const KYC_ALLOWED_MIME_TYPES = new Set([
  "image/jpeg",
  "image/png",
  "application/pdf",
]);

export const KYC_ALLOWED_EXTENSIONS = [".jpg", ".jpeg", ".png", ".pdf"];

const IMAGE_PREVIEW_MIME_TYPES = new Set(["image/jpeg", "image/png"]);

export const isValidMaskedPanInput = (value) => {
  if (value === undefined || value === null) return true;
  const trimmed = String(value).trim().toUpperCase();
  if (!trimmed) return true;
  return (
    /^[A-Z*]{10}$/.test(trimmed) &&
    trimmed.slice(5, 9) === "****" &&
    (trimmed.match(/\*/g) || []).length >= 4
  );
};

export const formatKycFileSize = (bytes) => {
  const num = Number(bytes) || 0;
  if (num < 1024) return `${num} B`;
  if (num < 1024 * 1024) return `${(num / 1024).toFixed(1)} KB`;
  return `${(num / (1024 * 1024)).toFixed(2)} MB`;
};

export const getKycDocTypeLabel = (docType) =>
  KYC_DOC_TYPES.find((item) => item.value === docType)?.label || docType || "Verification Document";

const getFileExtension = (name = "") => {
  const clean = String(name).trim().toLowerCase();
  const idx = clean.lastIndexOf(".");
  return idx >= 0 ? clean.slice(idx) : "";
};

/**
 * Validates client-side KYC file type, emptiness, and 5 MB limit before upload.
 */
export const validateKycFile = (file) => {
  if (!file) {
    return "Please select a JPEG, PNG, or PDF document to upload.";
  }

  const size = Number(file.size ?? 0);
  if (!Number.isFinite(size) || size < 1) {
    return "Selected document appears to be empty.";
  }

  if (size > KYC_MAX_FILE_BYTES) {
    return "Document exceeds the 5 MB maximum file size.";
  }

  const mime = String(file.type || "").toLowerCase();
  const ext = getFileExtension(file.name);

  if (mime) {
    if (!KYC_ALLOWED_MIME_TYPES.has(mime)) {
      return "Only JPEG, PNG, and PDF documents are supported.";
    }
    if (ext && !KYC_ALLOWED_EXTENSIONS.includes(ext)) {
      return "File extension does not match an allowed format (.jpg, .jpeg, .png, .pdf).";
    }
    return "";
  }

  if (!ext || !KYC_ALLOWED_EXTENSIONS.includes(ext)) {
    return "Only JPEG, PNG, and PDF documents are supported.";
  }

  return "";
};

export const canCreateLocalImagePreview = (file) => {
  if (!file) return false;
  const mime = String(file.type || "").toLowerCase();
  return IMAGE_PREVIEW_MIME_TYPES.has(mime);
};

export const revokePreviewUrlSafely = (url, urlApi = typeof URL !== "undefined" ? URL : null) => {
  if (url && urlApi && typeof urlApi.revokeObjectURL === "function") {
    try {
      urlApi.revokeObjectURL(url);
    } catch {
      // Ignore cleanup errors on already-revoked URLs
    }
  }
};

const AP_SOUTH_1_S3_HOST_REGEX =
  /^(?:[a-z0-9](?:[a-z0-9.-]{0,61}[a-z0-9])?\.)?s3(?:\.dualstack)?\.ap-south-1\.amazonaws\.com$/i;

const getConfiguredTrustedStorageHosts = () => {
  const hosts = new Set();
  const envObj =
    typeof import.meta !== "undefined" && import.meta.env ? import.meta.env : {};

  for (const candidate of [
    envObj.VITE_KYC_STORAGE_ORIGIN,
    envObj.VITE_KYC_STORAGE_HOST,
  ]) {
    if (typeof candidate !== "string" || !candidate.trim()) continue;
    try {
      const normalized = candidate.includes("://")
        ? new URL(candidate.trim()).hostname
        : candidate.trim().toLowerCase();
      if (normalized) hosts.add(normalized.toLowerCase());
    } catch {
      // Ignore invalid optional host config
    }
  }
  return hosts;
};

/**
 * Validates that a presigned document URL uses HTTPS and targets the approved
 * `ap-south-1` S3 endpoint or an explicitly configured KYC storage host.
 */
export const isTrustedKycDocumentUrl = (rawUrl, { trustedHosts = [] } = {}) => {
  if (typeof rawUrl !== "string" || !rawUrl.trim()) return false;
  let parsed;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return false;
  }

  if (parsed.protocol !== "https:") return false;
  if (parsed.username || parsed.password) return false;

  const hostname = parsed.hostname.toLowerCase();
  if (!hostname) return false;

  const extraHosts = new Set([
    ...getConfiguredTrustedStorageHosts(),
    ...(Array.isArray(trustedHosts) ? trustedHosts.map((h) => String(h).toLowerCase()) : []),
  ]);

  if (extraHosts.has(hostname)) return true;
  return AP_SOUTH_1_S3_HOST_REGEX.test(hostname);
};

export const closePopupSafely = (popup) => {
  if (!popup) return;
  try {
    if (!popup.closed && typeof popup.close === "function") {
      popup.close();
    }
  } catch {
    // Ignore cross-origin or already-closed errors
  }
};

/**
 * Opens an empty placeholder tab synchronously inside a click handler so browsers do not
 * drop user activation across async API calls, and severs `opener` immediately.
 */
export const preOpenKycDocumentTab = (
  openWindow = typeof window !== "undefined" ? window.open : null
) => {
  if (typeof openWindow !== "function") return null;
  const popup = openWindow("about:blank", "_blank");
  if (popup) {
    try {
      popup.opener = null;
    } catch {
      // Ignore if test double forbids property assignment
    }
  }
  return popup || null;
};

/**
 * Navigates a still-open placeholder tab to a validated presigned HTTPS URL, or signals
 * that an inline fallback link should be rendered instead.
 */
export const navigateOrFallbackKycDocumentTab = (popup, rawUrl, options = {}) => {
  if (!isTrustedKycDocumentUrl(rawUrl, options)) {
    closePopupSafely(popup);
    return { opened: false, invalidUrl: true, fallbackUrl: "" };
  }

  if (popup && !popup.closed) {
    try {
      if (popup.location && typeof popup.location.replace === "function") {
        popup.location.replace(rawUrl);
        return { opened: true, invalidUrl: false, fallbackUrl: "" };
      }
    } catch {
      closePopupSafely(popup);
      return { opened: false, invalidUrl: false, fallbackUrl: rawUrl };
    }
  }

  return { opened: false, invalidUrl: false, fallbackUrl: rawUrl };
};

/**
 * Coordinates synchronous popup pre-open, async signed-URL fetch, stale/unmount
 * cancellation, strict HTTPS/S3 trust validation, and blocked/closed fallback handling.
 */
export const runKycDocAccessWithPreOpen = async ({
  fetchAccessUrl,
  openWindow,
  trustedHosts = [],
  onPreOpen,
  isStillActive = () => true,
}) => {
  const preOpenedTab = preOpenKycDocumentTab(openWindow);
  if (typeof onPreOpen === "function") {
    onPreOpen(preOpenedTab);
  }

  try {
    const data = await fetchAccessUrl();
    if (!isStillActive()) {
      closePopupSafely(preOpenedTab);
      return { status: "cancelled", url: "", error: "" };
    }

    if (!data?.url || !isTrustedKycDocumentUrl(data.url, { trustedHosts })) {
      closePopupSafely(preOpenedTab);
      return {
        status: "invalid_url",
        url: "",
        error: data?.url
          ? "Document access link could not be verified as a trusted storage endpoint."
          : "Document access link was not returned by the server.",
      };
    }

    const navResult = navigateOrFallbackKycDocumentTab(preOpenedTab, data.url, { trustedHosts });
    if (navResult.invalidUrl) {
      return {
        status: "invalid_url",
        url: "",
        error: "Document access link could not be verified as a trusted storage endpoint.",
      };
    }

    if (!navResult.opened && navResult.fallbackUrl) {
      return { status: "fallback", url: navResult.fallbackUrl, error: "" };
    }

    return { status: "opened", url: "", error: "" };
  } catch (err) {
    closePopupSafely(preOpenedTab);
    return { status: "error", url: "", error: err };
  }
};

/**
 * Builds controlled applicant form state from the latest rejected application details
 * or farmer profile defaults without introducing invented mock values.
 */
export const createInitialKycForm = ({ profile = {}, application = null } = {}) => {
  const details = application?.applicantDetails || {};
  const profileAddress = profile?.farmAddress || {};
  const detailsAddress = details?.farmAddress || {};
  const activeDoc = Array.isArray(application?.documents)
    ? application.documents.find((d) => d?.isActive !== false) || application.documents[0]
    : null;

  const dobRaw = details?.dob ? String(details.dob).slice(0, 10) : "";

  return {
    docType: KYC_DOC_TYPE_VALUES.has(activeDoc?.docType)
      ? activeDoc.docType
      : "identity_proof",
    fullName:
      typeof details.fullName === "string" && details.fullName.trim()
        ? details.fullName
        : typeof profile?.name === "string"
        ? profile.name
        : "",
    phone:
      typeof details.phone === "string" && details.phone.trim()
        ? details.phone
        : typeof profile?.phone === "string"
        ? profile.phone
        : "",
    dob: dobRaw,
    panMasked: typeof details.panMasked === "string" ? details.panMasked : "",
    farmName:
      typeof details.farmName === "string" && details.farmName.trim()
        ? details.farmName
        : typeof profile?.farmName === "string"
        ? profile.farmName
        : "",
    farmSizeAcres:
      details.farmSizeAcres !== null && details.farmSizeAcres !== undefined
        ? String(details.farmSizeAcres)
        : profile?.farmSizeAcres !== null && profile?.farmSizeAcres !== undefined
        ? String(profile.farmSizeAcres)
        : "",
    primaryCrop:
      typeof details.primaryCrop === "string" && details.primaryCrop.trim()
        ? details.primaryCrop
        : Array.isArray(profile?.primaryCrops) && profile.primaryCrops.length > 0
        ? String(profile.primaryCrops[0] || "")
        : "",
    farmAddress: {
      street: detailsAddress.street ?? profileAddress.street ?? "",
      city: detailsAddress.city ?? profileAddress.city ?? "",
      state: detailsAddress.state ?? profileAddress.state ?? "",
      pincode: detailsAddress.pincode ?? profileAddress.pincode ?? "",
    },
  };
};

/**
 * Validates applicant inputs and document selection matching `kycController.js`.
 */
export const validateKycSubmissionForm = (form = {}, file = null, { requireFile = true } = {}) => {
  const errors = {};

  if (!KYC_DOC_TYPE_VALUES.has(form.docType)) {
    errors.docType = "Select a valid KYC document category.";
  }

  const fullName = typeof form.fullName === "string" ? form.fullName.trim() : "";
  if (fullName.length < 2 || fullName.length > 120) {
    errors.fullName = "Full name must be between 2 and 120 characters.";
  }

  const phone = typeof form.phone === "string" ? form.phone.trim() : "";
  const phoneDigits = phone.replace(/\D/g, "");
  if (
    !phone ||
    !/^\+?[\d\s\-()]{7,20}$/.test(phone) ||
    phoneDigits.length < 10 ||
    phoneDigits.length > 15
  ) {
    errors.phone = "Enter a valid 10 to 15 digit contact number (e.g. +91 98765 43210).";
  }

  if (form.dob) {
    const parsedDob = new Date(form.dob);
    if (Number.isNaN(parsedDob.getTime()) || parsedDob > new Date()) {
      errors.dob = "Date of birth must be a valid date in the past.";
    }
  }

  if (form.panMasked && String(form.panMasked).trim() !== "") {
    if (!isValidMaskedPanInput(form.panMasked)) {
      errors.panMasked =
        "Enter masked PAN format (e.g. ABCDE****F). Never enter full PAN digits.";
    }
  }

  const farmName = typeof form.farmName === "string" ? form.farmName.trim() : "";
  if (farmName.length > 120) {
    errors.farmName = "Farm name must not exceed 120 characters.";
  }

  const acresRaw =
    form.farmSizeAcres === null || form.farmSizeAcres === undefined
      ? ""
      : String(form.farmSizeAcres).trim();
  if (acresRaw !== "") {
    const parsedAcres = Number(acresRaw);
    if (!Number.isFinite(parsedAcres) || parsedAcres < 0 || parsedAcres > 100000) {
      errors.farmSizeAcres = "Farm size must be between 0 and 100,000 acres.";
    }
  }

  const primaryCrop = typeof form.primaryCrop === "string" ? form.primaryCrop.trim() : "";
  if (primaryCrop.length > 80) {
    errors.primaryCrop = "Primary crop must not exceed 80 characters.";
  }

  const addr = form.farmAddress || {};
  const pincode = typeof addr.pincode === "string" ? addr.pincode.trim() : "";
  if (pincode !== "" && !/^\d{6}$/.test(pincode)) {
    errors["farmAddress.pincode"] = "Pincode must be a valid 6-digit Indian postal code.";
  }

  if (requireFile || file) {
    const fileErr = validateKycFile(file);
    if (fileErr) {
      errors.document = fileErr;
    }
  }

  return {
    isValid: Object.keys(errors).length === 0,
    errors,
  };
};

/**
 * Builds strict multipart FormData containing only allowlisted `kycController.js` fields.
 */
export const buildKycSubmissionFormData = (
  form = {},
  file,
  FormDataCtor = typeof FormData !== "undefined" ? FormData : null
) => {
  if (!FormDataCtor) {
    throw new Error("FormData is unavailable in this environment.");
  }

  const fd = new FormDataCtor();
  fd.append("docType", form.docType || "identity_proof");
  fd.append("fullName", String(form.fullName || "").trim());
  fd.append("phone", String(form.phone || "").trim());

  if (form.dob && String(form.dob).trim()) {
    fd.append("dob", String(form.dob).trim());
  }
  if (form.panMasked && String(form.panMasked).trim()) {
    fd.append("panMasked", String(form.panMasked).trim().toUpperCase());
  }
  if (form.farmName !== undefined) {
    fd.append("farmName", String(form.farmName || "").trim());
  }
  if (form.farmSizeAcres !== undefined) {
    const acresTrimmed = String(form.farmSizeAcres ?? "").trim();
    fd.append("farmSizeAcres", acresTrimmed);
  }
  if (form.primaryCrop !== undefined) {
    fd.append("primaryCrop", String(form.primaryCrop || "").trim());
  }

  const addr = form.farmAddress || {};
  fd.append(
    "farmAddress",
    JSON.stringify({
      street: String(addr.street || "").trim().slice(0, 150),
      city: String(addr.city || "").trim().slice(0, 80),
      state: String(addr.state || "").trim().slice(0, 80),
      pincode: String(addr.pincode || "").trim().slice(0, 12),
    })
  );

  if (file) {
    fd.append("document", file);
  }

  return fd;
};

/**
 * Maps KYC API error statuses safely without exposing raw server details or keys.
 */
export const formatKycHttpError = (err) => {
  const status = err?.response?.status ?? err?.status;
  const serverMessage = err?.response?.data?.message || err?.data?.message || "";
  const retryAfter =
    err?.response?.data?.retryAfter ||
    err?.response?.headers?.["retry-after"] ||
    err?.data?.retryAfter;

  switch (status) {
    case 400:
      return serverMessage || "Please check your document file and applicant details, then try again.";
    case 401:
      return "Your session has expired. Please sign in again before submitting your KYC.";
    case 403:
      return "Only active farmer accounts can perform KYC submissions or view KYC documents.";
    case 409:
      return (
        serverMessage ||
        "Your KYC status has already changed on the server. Refreshing your latest status now."
      );
    case 413:
      return "The selected document exceeds the 5 MB upload size limit.";
    case 415:
      return "Unsupported document format. Please upload an authentic JPEG, PNG, or PDF file.";
    case 429: {
      const waitHint = retryAfter ? ` Please wait ${retryAfter}s before trying again.` : "";
      return `${serverMessage || "Too many KYC requests made."}${waitHint}`.trim();
    }
    case 503:
      return serverMessage || "Document verification storage is temporarily unavailable. Please try again soon.";
    default:
      if (status >= 500) {
        return serverMessage || "Server error while processing your KYC request. Your file is still selected so you can retry.";
      }
      return serverMessage || err?.message || "Unable to complete KYC request. Please try again.";
  }
};

const VALID_KYC_STATUSES = new Set([
  "not_submitted",
  "pending_review",
  "verified",
  "rejected",
]);

const normalizeKycStatusCandidate = (value) =>
  VALID_KYC_STATUSES.has(value) ? value : null;

const resolveFromKycPayload = (kycState) => {
  if (!kycState || typeof kycState !== "object") return null;

  const appStatus = normalizeKycStatusCandidate(kycState.application?.status);
  if (appStatus) return appStatus;

  const explicitStatus =
    normalizeKycStatusCandidate(kycState.status) ||
    normalizeKycStatusCandidate(kycState.kycStatus);

  if (
    explicitStatus === "rejected" ||
    explicitStatus === "pending_review" ||
    explicitStatus === "verified"
  ) {
    return explicitStatus;
  }

  // Legacy verified farmers may have isVerified: true without a KycApplication record
  if (kycState.isVerified === true) {
    return "verified";
  }

  if (explicitStatus === "not_submitted" || kycState.isVerified === false) {
    return explicitStatus || "not_submitted";
  }

  return null;
};

const resolveFromUserRecord = (record) => {
  if (!record || typeof record !== "object") return null;

  const explicitStatus = normalizeKycStatusCandidate(record.kycStatus);
  if (explicitStatus === "rejected" || explicitStatus === "pending_review") {
    return explicitStatus;
  }

  if (record.isVerified === true) {
    return "verified";
  }

  if (explicitStatus) {
    return explicitStatus;
  }

  if (record.isVerified === false) {
    return "not_submitted";
  }

  return null;
};

/**
 * Resolves effective verification status strictly preferring server-fetched KYC state,
 * then server profile state, and using cached authUser only when server status is unavailable.
 */
export const resolveEffectiveKycState = ({ kycState = null, profile = null, authUser = null } = {}) => {
  const fromKyc = resolveFromKycPayload(kycState);
  if (fromKyc) return fromKyc;

  const fromProfile = resolveFromUserRecord(profile);
  if (fromProfile) return fromProfile;

  const fromAuth = resolveFromUserRecord(authUser);
  if (fromAuth) return fromAuth;

  return "not_submitted";
};

/**
 * Builds updated local KYC state from an authoritative POST /api/farmer/kyc response
 * when the response payload includes status or application metadata.
 */
export const buildKycStateFromSubmitResponse = (response, previousKycState = null) => {
  if (!response || typeof response !== "object") {
    return previousKycState;
  }

  const nextApplication =
    response.application && typeof response.application === "object"
      ? response.application
      : previousKycState?.application || null;

  const resolvedStatus =
    normalizeKycStatusCandidate(response.application?.status) ||
    normalizeKycStatusCandidate(response.status) ||
    normalizeKycStatusCandidate(response.kycStatus);

  if (!resolvedStatus && !response.application) {
    return previousKycState;
  }

  const nextStatus = resolvedStatus || "pending_review";
  const nextIsVerified =
    typeof response.isVerified === "boolean"
      ? response.isVerified
      : nextStatus === "verified";

  return {
    ...(previousKycState && typeof previousKycState === "object" ? previousKycState : {}),
    status: nextStatus,
    kycStatus: nextStatus,
    isVerified: nextIsVerified,
    application: nextApplication,
  };
};

/**
 * Executes KYC multipart submission and separates the authoritative POST outcome
 * from post-submit status/session refreshes so refresh failures never mask acceptance.
 */
export const executeKycSubmissionFlow = async ({
  payload,
  submitKyc,
  refreshKycData,
  refreshUser,
  previousKycState = null,
  onSubmitSuccess,
}) => {
  let response;
  try {
    response = await submitKyc(payload);
  } catch (submitError) {
    return {
      submitted: false,
      submitError,
      response: null,
      nextKycState: previousKycState,
      refreshed: false,
      refreshError: null,
    };
  }

  const nextKycState = buildKycStateFromSubmitResponse(response, previousKycState);
  if (typeof onSubmitSuccess === "function") {
    onSubmitSuccess(response, nextKycState);
  }

  let refreshError = null;
  try {
    const tasks = [];
    if (typeof refreshKycData === "function") {
      tasks.push(Promise.resolve(refreshKycData()));
    }
    if (typeof refreshUser === "function") {
      tasks.push(Promise.resolve(refreshUser()));
    }

    const results = await Promise.allSettled(tasks);
    for (const entry of results) {
      if (entry.status === "rejected") {
        refreshError = entry.reason || new Error("Status refresh failed.");
        break;
      }
      if (entry.value && entry.value.ok === false) {
        refreshError =
          entry.value.error || new Error(entry.value.message || "Status refresh failed.");
        break;
      }
      if (entry.value && entry.value.success === false && !entry.value.stale) {
        refreshError = new Error(entry.value.message || "Session refresh failed.");
        break;
      }
    }
  } catch (err) {
    refreshError = err;
  }

  return {
    submitted: true,
    submitError: null,
    response,
    nextKycState,
    refreshed: !refreshError,
    refreshError,
  };
};

/**
 * Separates the current active document from superseded historical documents cleanly.
 */
export const splitKycDocuments = (documents = []) => {
  if (!Array.isArray(documents)) {
    return { activeDocuments: [], historicalDocuments: [] };
  }

  const activeDocuments = [];
  const historicalDocuments = [];

  for (const doc of documents) {
    if (!doc) continue;
    if (doc.isActive === false || doc.storageDeleted) {
      historicalDocuments.push(doc);
    } else {
      activeDocuments.push(doc);
    }
  }

  return { activeDocuments, historicalDocuments };
};
