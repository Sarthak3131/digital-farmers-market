import React, { useState, useEffect, useCallback, useRef } from "react";
import { Link } from "react-router-dom";
import { useAuth } from "../../context/AuthContext";
import farmerService from "../../services/farmerService";
import {
  MAX_BIO_LENGTH,
  MAX_PRIMARY_CROPS,
  MAX_CROP_LENGTH,
  createInitialProfileForm,
  validateFarmerProfileForm,
  addCropsFromInput,
  buildProfileUpdatePayload,
  areProfileFormsEqual,
  getVerificationDisplayMeta,
} from "../../utils/farmerProfile";
import {
  User,
  Phone,
  Mail,
  MapPin,
  Sprout,
  ShieldCheck,
  CheckCircle2,
  AlertCircle,
  Loader2,
  Plus,
  X,
  RotateCcw,
  Save,
  Lock,
  ExternalLink,
} from "lucide-react";

export default function Profile() {
  const { refreshUser } = useAuth();

  const [serverProfile, setServerProfile] = useState(null);
  const [form, setForm] = useState(() => createInitialProfileForm());
  const [baselineForm, setBaselineForm] = useState(() => createInitialProfileForm());
  const [cropDraft, setCropDraft] = useState("");

  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState("");
  const [saveSuccess, setSaveSuccess] = useState("");
  const [fieldErrors, setFieldErrors] = useState({});

  const mountedRef = useRef(true);
  const fetchIdRef = useRef(0);

  const fetchProfile = useCallback(async ({ preserveLoadingState = false } = {}) => {
    const requestId = ++fetchIdRef.current;
    if (!preserveLoadingState) {
      setLoading(true);
    }
    setLoadError("");

    try {
      const data = await farmerService.getMyProfile();
      if (!mountedRef.current || fetchIdRef.current !== requestId) return;

      const normalizedForm = createInitialProfileForm(data);
      setServerProfile(data);
      setForm(normalizedForm);
      setBaselineForm(normalizedForm);
      setCropDraft("");
      setFieldErrors({});
    } catch (err) {
      if (!mountedRef.current || fetchIdRef.current !== requestId) return;
      const msg =
        err.response?.data?.message ||
        err.message ||
        "Unable to load your farmer profile from the server.";
      setLoadError(msg);
    } finally {
      if (mountedRef.current && fetchIdRef.current === requestId) {
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    void fetchProfile({ preserveLoadingState: true });
    return () => {
      mountedRef.current = false;
    };
  }, [fetchProfile]);

  const isDirty =
    Boolean(serverProfile) &&
    (!areProfileFormsEqual(form, baselineForm) || cropDraft.trim().length > 0);

  useEffect(() => {
    if (!isDirty) return undefined;

    const handleBeforeUnload = (e) => {
      e.preventDefault();
      e.returnValue = "";
    };

    window.addEventListener("beforeunload", handleBeforeUnload);
    return () => {
      window.removeEventListener("beforeunload", handleBeforeUnload);
    };
  }, [isDirty]);

  const clearFieldError = (key) => {
    if (fieldErrors[key]) {
      setFieldErrors((prev) => {
        const next = { ...prev };
        delete next[key];
        return next;
      });
    }
    if (saveError) setSaveError("");
    if (saveSuccess) setSaveSuccess("");
  };

  const handleFieldChange = (field, value) => {
    setForm((prev) => ({ ...prev, [field]: value }));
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
    clearFieldError(`farmAddress.${subField}`);
  };

  const handleAddCrop = () => {
    if (!cropDraft.trim()) return;
    const { nextCrops, error } = addCropsFromInput(form.primaryCrops, cropDraft);
    if (error) {
      setFieldErrors((prev) => ({ ...prev, primaryCrops: error }));
      return;
    }
    setForm((prev) => ({ ...prev, primaryCrops: nextCrops }));
    setCropDraft("");
    clearFieldError("primaryCrops");
  };

  const handleCropKeyDown = (e) => {
    if (e.key === "Enter" || e.key === ",") {
      e.preventDefault();
      handleAddCrop();
    }
  };

  const handleRemoveCrop = (indexToRemove) => {
    setForm((prev) => ({
      ...prev,
      primaryCrops: prev.primaryCrops.filter((_, idx) => idx !== indexToRemove),
    }));
    clearFieldError("primaryCrops");
  };

  const handleDiscard = () => {
    setForm(createInitialProfileForm(serverProfile || {}));
    setBaselineForm(createInitialProfileForm(serverProfile || {}));
    setCropDraft("");
    setFieldErrors({});
    setSaveError("");
    setSaveSuccess("");
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (saving) return;

    setSaveError("");
    setSaveSuccess("");

    let formToValidate = form;
    if (cropDraft.trim()) {
      const { nextCrops, error } = addCropsFromInput(form.primaryCrops, cropDraft);
      if (error) {
        setFieldErrors((prev) => ({ ...prev, primaryCrops: error }));
        return;
      }
      formToValidate = { ...form, primaryCrops: nextCrops };
      setForm(formToValidate);
      setCropDraft("");
    }

    const { isValid, errors } = validateFarmerProfileForm(formToValidate);
    if (!isValid) {
      setFieldErrors(errors);
      return;
    }

    setSaving(true);
    try {
      const payload = buildProfileUpdatePayload(formToValidate);
      const updated = await farmerService.updateMyProfile(payload);
      if (!mountedRef.current) return;

      const syncedForm = createInitialProfileForm(updated);
      setServerProfile(updated);
      setForm(syncedForm);
      setBaselineForm(syncedForm);
      setFieldErrors({});
      setSaveSuccess("Your farmer profile changes have been saved.");

      if (typeof refreshUser === "function") {
        await refreshUser();
      }
    } catch (err) {
      if (!mountedRef.current) return;
      const msg =
        err.response?.data?.message ||
        err.message ||
        "Failed to save profile changes. Please try again.";
      setSaveError(msg);
    } finally {
      if (mountedRef.current) {
        setSaving(false);
      }
    }
  };

  if (loading) {
    return (
      <div className="max-w-4xl mx-auto space-y-6" aria-busy="true" aria-label="Loading farmer profile">
        <div className="h-32 bg-white rounded-2xl border border-slate-200 animate-pulse" />
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <div className="h-96 bg-white rounded-2xl border border-slate-200 animate-pulse" />
          <div className="h-96 bg-white rounded-2xl border border-slate-200 animate-pulse" />
        </div>
      </div>
    );
  }

  if (loadError && !serverProfile) {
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
            <h1 className="text-xl font-bold text-slate-900">Unable to Load Farmer Profile</h1>
            <p className="text-sm text-slate-600 mt-1">{loadError}</p>
          </div>
          <button
            type="button"
            onClick={() => void fetchProfile()}
            className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white text-sm font-semibold transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500"
          >
            <RotateCcw className="w-4 h-4" />
            Retry Loading Profile
          </button>
        </div>
      </div>
    );
  }

  const verificationMeta = getVerificationDisplayMeta(serverProfile);
  const memberSince = serverProfile?.createdAt
    ? new Date(serverProfile.createdAt).toLocaleDateString("en-IN", {
        month: "short",
        year: "numeric",
      })
    : null;

  return (
    <div className="max-w-4xl mx-auto space-y-6 min-w-0">
      {/* Page Title & Verification Status Header */}
      <div className="bg-white rounded-2xl border border-slate-200 p-5 sm:p-6 shadow-2xs">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
          <div className="flex items-center gap-4 min-w-0">
            <div className="w-14 h-14 rounded-2xl bg-emerald-700 text-white flex items-center justify-center text-xl font-black shrink-0">
              {serverProfile?.name?.charAt(0)?.toUpperCase() || "F"}
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h1 className="text-xl sm:text-2xl font-black text-slate-900 tracking-tight truncate">
                  {serverProfile?.name || "Farmer Profile"}
                </h1>
                <span
                  className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-xs font-semibold border ${verificationMeta.badgeClass}`}
                >
                  <ShieldCheck className="w-3.5 h-3.5 shrink-0" />
                  {verificationMeta.label}
                </span>
              </div>
              <p className="text-sm text-slate-500 mt-0.5 truncate">
                {serverProfile?.farmName || "Add your farm name and produce profile details"}
              </p>
            </div>
          </div>

          <Link
            to="/farmer/verification"
            className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-xl border border-slate-200 bg-slate-50 hover:bg-slate-100 text-slate-700 text-xs font-semibold transition-colors shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500"
          >
            <span>Verification Status</span>
            <ExternalLink className="w-3.5 h-3.5" />
          </Link>
        </div>

        {/* Read-only Governance & Account Strip */}
        <div className="mt-5 pt-4 border-t border-slate-100 grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
          <div className="flex items-center gap-2 text-slate-600 min-w-0">
            <Mail className="w-4 h-4 text-slate-400 shrink-0" />
            <span className="font-medium text-slate-500 shrink-0">Email:</span>
            <span className="font-semibold text-slate-800 truncate">{serverProfile?.email || "—"}</span>
            <span
              className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-slate-100 text-slate-500 text-[10px] font-medium shrink-0"
              title="Email cannot be edited from farmer profile"
            >
              <Lock className="w-2.5 h-2.5" />
              Locked
            </span>
          </div>
          <div className="flex items-center gap-2 text-slate-600">
            <User className="w-4 h-4 text-slate-400 shrink-0" />
            <span className="font-medium text-slate-500">Account Role:</span>
            <span className="font-semibold text-slate-800 capitalize">
              {serverProfile?.role || "farmer"}
            </span>
          </div>
          <div className="flex items-center gap-2 text-slate-600">
            <CheckCircle2 className="w-4 h-4 text-slate-400 shrink-0" />
            <span className="font-medium text-slate-500">Member Since:</span>
            <span className="font-semibold text-slate-800">{memberSince || "Active"}</span>
          </div>
        </div>
      </div>

      {/* Feedback Banners */}
      {saveError && (
        <div
          role="alert"
          className="flex items-start gap-3 p-4 rounded-xl bg-rose-50 border border-rose-200 text-rose-800 text-sm"
        >
          <AlertCircle className="w-5 h-5 text-rose-600 shrink-0 mt-0.5" />
          <div>
            <p className="font-semibold">Could not save profile updates</p>
            <p className="text-rose-700 mt-0.5">{saveError}</p>
          </div>
        </div>
      )}

      {saveSuccess && (
        <div
          role="status"
          className="flex items-start gap-3 p-4 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-900 text-sm"
        >
          <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0 mt-0.5" />
          <p className="font-medium">{saveSuccess}</p>
        </div>
      )}

      {/* Main Profile Form */}
      <form onSubmit={handleSubmit} noValidate className="space-y-6">
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          {/* Card 1: Personal & Farm Identity */}
          <section
            aria-labelledby="farmer-identity-heading"
            className="bg-white rounded-2xl border border-slate-200 p-5 sm:p-6 shadow-2xs space-y-5 min-w-0"
          >
            <div className="flex items-center gap-2.5 border-b border-slate-100 pb-3">
              <User className="w-5 h-5 text-emerald-700 shrink-0" />
              <h2 id="farmer-identity-heading" className="text-base font-bold text-slate-900">
                Personal & Farm Identity
              </h2>
            </div>

            <div>
              <label htmlFor="profile-name" className="block text-sm font-semibold text-slate-700 mb-1.5">
                Full Name <span className="text-rose-600">*</span>
              </label>
              <input
                id="profile-name"
                name="name"
                type="text"
                required
                maxLength={100}
                value={form.name}
                onChange={(e) => handleFieldChange("name", e.target.value)}
                aria-invalid={Boolean(fieldErrors.name)}
                aria-describedby={fieldErrors.name ? "profile-name-error" : undefined}
                placeholder="e.g. Rajesh Kumar"
                className={`w-full px-3.5 py-2.5 rounded-xl border text-sm text-slate-900 bg-white outline-none transition focus:ring-2 ${
                  fieldErrors.name
                    ? "border-rose-400 focus:ring-rose-200"
                    : "border-slate-200 focus:border-emerald-600 focus:ring-emerald-100"
                }`}
              />
              {fieldErrors.name && (
                <p id="profile-name-error" className="mt-1.5 text-xs font-medium text-rose-600">
                  {fieldErrors.name}
                </p>
              )}
            </div>

            <div>
              <label htmlFor="profile-phone" className="block text-sm font-semibold text-slate-700 mb-1.5">
                Phone Number
              </label>
              <div className="relative">
                <Phone className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  id="profile-phone"
                  name="phone"
                  type="tel"
                  maxLength={20}
                  value={form.phone}
                  onChange={(e) => handleFieldChange("phone", e.target.value)}
                  aria-invalid={Boolean(fieldErrors.phone)}
                  aria-describedby={fieldErrors.phone ? "profile-phone-error" : "profile-phone-hint"}
                  placeholder="+91 98765 43210"
                  className={`w-full pl-10 pr-3.5 py-2.5 rounded-xl border text-sm text-slate-900 bg-white outline-none transition focus:ring-2 ${
                    fieldErrors.phone
                      ? "border-rose-400 focus:ring-rose-200"
                      : "border-slate-200 focus:border-emerald-600 focus:ring-emerald-100"
                  }`}
                />
              </div>
              {fieldErrors.phone ? (
                <p id="profile-phone-error" className="mt-1.5 text-xs font-medium text-rose-600">
                  {fieldErrors.phone}
                </p>
              ) : (
                <p id="profile-phone-hint" className="mt-1 text-xs text-slate-400">
                  10–15 digits; Indian +91 formats supported. Leave blank to clear.
                </p>
              )}
            </div>

            <div>
              <label htmlFor="profile-farmName" className="block text-sm font-semibold text-slate-700 mb-1.5">
                Farm Name
              </label>
              <input
                id="profile-farmName"
                name="farmName"
                type="text"
                maxLength={120}
                value={form.farmName}
                onChange={(e) => handleFieldChange("farmName", e.target.value)}
                aria-invalid={Boolean(fieldErrors.farmName)}
                aria-describedby={fieldErrors.farmName ? "profile-farmName-error" : undefined}
                placeholder="e.g. Sahyadri Organic Valley"
                className={`w-full px-3.5 py-2.5 rounded-xl border text-sm text-slate-900 bg-white outline-none transition focus:ring-2 ${
                  fieldErrors.farmName
                    ? "border-rose-400 focus:ring-rose-200"
                    : "border-slate-200 focus:border-emerald-600 focus:ring-emerald-100"
                }`}
              />
              {fieldErrors.farmName && (
                <p id="profile-farmName-error" className="mt-1.5 text-xs font-medium text-rose-600">
                  {fieldErrors.farmName}
                </p>
              )}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label htmlFor="profile-location" className="block text-sm font-semibold text-slate-700 mb-1.5">
                  Region / Display Location
                </label>
                <input
                  id="profile-location"
                  name="location"
                  type="text"
                  maxLength={150}
                  value={form.location}
                  onChange={(e) => handleFieldChange("location", e.target.value)}
                  aria-invalid={Boolean(fieldErrors.location)}
                  aria-describedby={fieldErrors.location ? "profile-location-error" : undefined}
                  placeholder="e.g. Nashik, Maharashtra"
                  className={`w-full px-3.5 py-2.5 rounded-xl border text-sm text-slate-900 bg-white outline-none transition focus:ring-2 ${
                    fieldErrors.location
                      ? "border-rose-400 focus:ring-rose-200"
                      : "border-slate-200 focus:border-emerald-600 focus:ring-emerald-100"
                  }`}
                />
                {fieldErrors.location && (
                  <p id="profile-location-error" className="mt-1.5 text-xs font-medium text-rose-600">
                    {fieldErrors.location}
                  </p>
                )}
              </div>

              <div>
                <label htmlFor="profile-farmSize" className="block text-sm font-semibold text-slate-700 mb-1.5">
                  Farm Size (Acres)
                </label>
                <input
                  id="profile-farmSize"
                  name="farmSizeAcres"
                  type="number"
                  min="0"
                  max="100000"
                  step="any"
                  value={form.farmSizeAcres}
                  onChange={(e) => handleFieldChange("farmSizeAcres", e.target.value)}
                  aria-invalid={Boolean(fieldErrors.farmSizeAcres)}
                  aria-describedby={
                    fieldErrors.farmSizeAcres ? "profile-farmSize-error" : "profile-farmSize-hint"
                  }
                  placeholder="e.g. 12.5"
                  className={`w-full px-3.5 py-2.5 rounded-xl border text-sm text-slate-900 bg-white outline-none transition focus:ring-2 ${
                    fieldErrors.farmSizeAcres
                      ? "border-rose-400 focus:ring-rose-200"
                      : "border-slate-200 focus:border-emerald-600 focus:ring-emerald-100"
                  }`}
                />
                {fieldErrors.farmSizeAcres ? (
                  <p id="profile-farmSize-error" className="mt-1.5 text-xs font-medium text-rose-600">
                    {fieldErrors.farmSizeAcres}
                  </p>
                ) : (
                  <p id="profile-farmSize-hint" className="mt-1 text-xs text-slate-400">
                    Accepts 0 or decimals. Leave blank to clear.
                  </p>
                )}
              </div>
            </div>

            <div>
              <div className="flex items-center justify-between mb-1.5">
                <label htmlFor="profile-bio" className="block text-sm font-semibold text-slate-700">
                  Farm Bio
                </label>
                <span
                  className={`text-xs font-medium ${
                    form.bio.trim().length > MAX_BIO_LENGTH ? "text-rose-600" : "text-slate-400"
                  }`}
                >
                  {form.bio.trim().length} / {MAX_BIO_LENGTH}
                </span>
              </div>
              <textarea
                id="profile-bio"
                name="bio"
                rows={4}
                maxLength={MAX_BIO_LENGTH}
                value={form.bio}
                onChange={(e) => handleFieldChange("bio", e.target.value)}
                aria-invalid={Boolean(fieldErrors.bio)}
                aria-describedby={fieldErrors.bio ? "profile-bio-error" : undefined}
                placeholder="Describe your farming practices, seasonal harvests, or organic certifications..."
                className={`w-full px-3.5 py-2.5 rounded-xl border text-sm text-slate-900 bg-white outline-none transition focus:ring-2 resize-y ${
                  fieldErrors.bio
                    ? "border-rose-400 focus:ring-rose-200"
                    : "border-slate-200 focus:border-emerald-600 focus:ring-emerald-100"
                }`}
              />
              {fieldErrors.bio && (
                <p id="profile-bio-error" className="mt-1.5 text-xs font-medium text-rose-600">
                  {fieldErrors.bio}
                </p>
              )}
            </div>
          </section>

          {/* Card 2: Farm Address & Primary Crops */}
          <section
            aria-labelledby="farmer-address-crops-heading"
            className="bg-white rounded-2xl border border-slate-200 p-5 sm:p-6 shadow-2xs space-y-5 min-w-0"
          >
            <div className="flex items-center gap-2.5 border-b border-slate-100 pb-3">
              <MapPin className="w-5 h-5 text-emerald-700 shrink-0" />
              <h2 id="farmer-address-crops-heading" className="text-base font-bold text-slate-900">
                Farm Address & Primary Crops
              </h2>
            </div>

            <div>
              <label htmlFor="profile-street" className="block text-sm font-semibold text-slate-700 mb-1.5">
                Street / Village Address
              </label>
              <input
                id="profile-street"
                name="street"
                type="text"
                maxLength={150}
                value={form.farmAddress.street}
                onChange={(e) => handleAddressChange("street", e.target.value)}
                aria-invalid={Boolean(fieldErrors["farmAddress.street"])}
                placeholder="Plot / Survey No., Road, Village"
                className={`w-full px-3.5 py-2.5 rounded-xl border text-sm text-slate-900 bg-white outline-none transition focus:ring-2 ${
                  fieldErrors["farmAddress.street"]
                    ? "border-rose-400 focus:ring-rose-200"
                    : "border-slate-200 focus:border-emerald-600 focus:ring-emerald-100"
                }`}
              />
              {fieldErrors["farmAddress.street"] && (
                <p className="mt-1.5 text-xs font-medium text-rose-600">
                  {fieldErrors["farmAddress.street"]}
                </p>
              )}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label htmlFor="profile-city" className="block text-sm font-semibold text-slate-700 mb-1.5">
                  City / District
                </label>
                <input
                  id="profile-city"
                  name="city"
                  type="text"
                  maxLength={80}
                  value={form.farmAddress.city}
                  onChange={(e) => handleAddressChange("city", e.target.value)}
                  aria-invalid={Boolean(fieldErrors["farmAddress.city"])}
                  placeholder="e.g. Satara"
                  className={`w-full px-3.5 py-2.5 rounded-xl border text-sm text-slate-900 bg-white outline-none transition focus:ring-2 ${
                    fieldErrors["farmAddress.city"]
                      ? "border-rose-400 focus:ring-rose-200"
                      : "border-slate-200 focus:border-emerald-600 focus:ring-emerald-100"
                  }`}
                />
                {fieldErrors["farmAddress.city"] && (
                  <p className="mt-1.5 text-xs font-medium text-rose-600">
                    {fieldErrors["farmAddress.city"]}
                  </p>
                )}
              </div>

              <div>
                <label htmlFor="profile-state" className="block text-sm font-semibold text-slate-700 mb-1.5">
                  State
                </label>
                <input
                  id="profile-state"
                  name="state"
                  type="text"
                  maxLength={80}
                  value={form.farmAddress.state}
                  onChange={(e) => handleAddressChange("state", e.target.value)}
                  aria-invalid={Boolean(fieldErrors["farmAddress.state"])}
                  placeholder="e.g. Maharashtra"
                  className={`w-full px-3.5 py-2.5 rounded-xl border text-sm text-slate-900 bg-white outline-none transition focus:ring-2 ${
                    fieldErrors["farmAddress.state"]
                      ? "border-rose-400 focus:ring-rose-200"
                      : "border-slate-200 focus:border-emerald-600 focus:ring-emerald-100"
                  }`}
                />
                {fieldErrors["farmAddress.state"] && (
                  <p className="mt-1.5 text-xs font-medium text-rose-600">
                    {fieldErrors["farmAddress.state"]}
                  </p>
                )}
              </div>
            </div>

            <div>
              <label htmlFor="profile-pincode" className="block text-sm font-semibold text-slate-700 mb-1.5">
                Pincode
              </label>
              <input
                id="profile-pincode"
                name="pincode"
                type="text"
                inputMode="numeric"
                maxLength={6}
                value={form.farmAddress.pincode}
                onChange={(e) => handleAddressChange("pincode", e.target.value)}
                aria-invalid={Boolean(fieldErrors["farmAddress.pincode"])}
                aria-describedby={
                  fieldErrors["farmAddress.pincode"] ? "profile-pincode-error" : undefined
                }
                placeholder="6-digit Indian pincode (e.g. 415001)"
                className={`w-full px-3.5 py-2.5 rounded-xl border text-sm text-slate-900 bg-white outline-none transition focus:ring-2 ${
                  fieldErrors["farmAddress.pincode"]
                    ? "border-rose-400 focus:ring-rose-200"
                    : "border-slate-200 focus:border-emerald-600 focus:ring-emerald-100"
                }`}
              />
              {fieldErrors["farmAddress.pincode"] && (
                <p id="profile-pincode-error" className="mt-1.5 text-xs font-medium text-rose-600">
                  {fieldErrors["farmAddress.pincode"]}
                </p>
              )}
            </div>

            {/* Primary Crops Array Editor */}
            <div className="pt-2 border-t border-slate-100">
              <div className="flex items-center justify-between mb-1.5">
                <label
                  htmlFor="profile-crop-input"
                  className="flex items-center gap-1.5 text-sm font-semibold text-slate-700"
                >
                  <Sprout className="w-4 h-4 text-emerald-700" />
                  Primary Crops
                </label>
                <span className="text-xs font-medium text-slate-400">
                  {form.primaryCrops.length} / {MAX_PRIMARY_CROPS}
                </span>
              </div>

              <div className="flex gap-2">
                <input
                  id="profile-crop-input"
                  type="text"
                  maxLength={MAX_CROP_LENGTH}
                  value={cropDraft}
                  onChange={(e) => {
                    setCropDraft(e.target.value);
                    clearFieldError("primaryCrops");
                  }}
                  onKeyDown={handleCropKeyDown}
                  placeholder="Type a crop (e.g. Tomatoes) and press Enter"
                  className="flex-1 min-w-0 px-3.5 py-2.5 rounded-xl border border-slate-200 text-sm text-slate-900 bg-white outline-none focus:border-emerald-600 focus:ring-2 focus:ring-emerald-100"
                />
                <button
                  type="button"
                  onClick={handleAddCrop}
                  disabled={!cropDraft.trim() || form.primaryCrops.length >= MAX_PRIMARY_CROPS}
                  className="inline-flex items-center gap-1 px-3.5 py-2.5 rounded-xl bg-slate-900 hover:bg-slate-800 disabled:bg-slate-200 disabled:text-slate-400 text-white text-sm font-semibold transition-colors shrink-0 cursor-pointer disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500"
                >
                  <Plus className="w-4 h-4" />
                  <span>Add</span>
                </button>
              </div>

              {fieldErrors.primaryCrops ? (
                <p className="mt-1.5 text-xs font-medium text-rose-600">{fieldErrors.primaryCrops}</p>
              ) : (
                <p className="mt-1 text-xs text-slate-400">
                  Add up to {MAX_PRIMARY_CROPS} crops (comma-separated or one at a time).
                </p>
              )}

              {form.primaryCrops.length > 0 ? (
                <div className="mt-3 flex flex-wrap gap-2" aria-label="Selected primary crops">
                  {form.primaryCrops.map((crop, index) => (
                    <span
                      key={`${crop}-${index}`}
                      className="inline-flex items-center gap-1.5 pl-3 pr-2 py-1 rounded-full bg-emerald-50 border border-emerald-200 text-emerald-900 text-xs font-semibold max-w-full"
                    >
                      <span className="truncate">{crop}</span>
                      <button
                        type="button"
                        onClick={() => handleRemoveCrop(index)}
                        aria-label={`Remove ${crop}`}
                        className="p-0.5 rounded-full text-emerald-700 hover:bg-emerald-200/70 hover:text-emerald-950 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </span>
                  ))}
                </div>
              ) : (
                <p className="mt-3 text-xs text-slate-400 italic">No primary crops added yet.</p>
              )}
            </div>
          </section>
        </div>

        {/* Sticky/Footer Save & Discard Controls */}
        <div className="bg-white rounded-2xl border border-slate-200 px-5 py-4 shadow-2xs flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div className="text-xs font-medium text-slate-500">
            {isDirty ? (
              <span className="inline-flex items-center gap-1.5 text-amber-700 font-semibold">
                <span className="w-2 h-2 rounded-full bg-amber-500" aria-hidden="true" />
                You have unsaved profile changes
              </span>
            ) : (
              <span>All profile details are synchronized with server</span>
            )}
          </div>

          <div className="flex flex-col-reverse sm:flex-row items-stretch sm:items-center gap-2.5">
            <button
              type="button"
              onClick={handleDiscard}
              disabled={!isDirty || saving}
              className="inline-flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 disabled:opacity-50 text-slate-700 text-sm font-semibold transition-colors cursor-pointer disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500"
            >
              <RotateCcw className="w-4 h-4" />
              Cancel Changes
            </button>

            <button
              type="submit"
              disabled={saving || !isDirty}
              className="inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-xl bg-emerald-700 hover:bg-emerald-800 disabled:bg-emerald-700/50 text-white text-sm font-semibold transition-colors cursor-pointer disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500"
            >
              {saving ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>Saving Profile...</span>
                </>
              ) : (
                <>
                  <Save className="w-4 h-4" />
                  <span>Save Changes</span>
                </>
              )}
            </button>
          </div>
        </div>
      </form>
    </div>
  );
}
