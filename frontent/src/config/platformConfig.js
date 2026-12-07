const PLATFORM_NAME = "TerraFresh";
const PLATFORM_FULL_NAME = "TerraFresh — Digital Farmers Market";
const DEFAULT_OWNER_NAME = "TerraFresh";
const SUPPORTED_PAYMENT_MODES = new Set(["demo"]);

// Restrict email characters strictly so mailto: destinations cannot embed query/fragment/header delimiters.
const SAFE_EMAIL_PATTERN = /^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/;
const UNSAFE_EMAIL_CHARS_PATTERN = /[\r\n\t\0?#&<>'"\\/\s]/;
const PHONE_CHARS_PATTERN = /^\+?[\d\s\-()]+$/;

const normalizeString = (value) => (typeof value === "string" ? value.trim() : "");

/**
 * Validates an email string and rejects control/URI delimiter characters; returns normalized email or "".
 */
export const normalizeSupportEmail = (rawEmail) => {
  const email = normalizeString(rawEmail);
  if (!email || UNSAFE_EMAIL_CHARS_PATTERN.test(email) || email.includes("..")) {
    return "";
  }
  if (!SAFE_EMAIL_PATTERN.test(email)) {
    return "";
  }
  const [localPart, domainPart] = email.split("@");
  if (!localPart || !domainPart || localPart.startsWith(".") || localPart.endsWith(".") || domainPart.startsWith(".") || domainPart.endsWith(".")) {
    return "";
  }
  return email;
};

/**
 * Normalizes a phone input into international E.164 (`+...`), WhatsApp digits-only,
 * and readable display format. Returns empty fields if invalid or blank.
 */
export const normalizeSupportPhone = (rawPhone) => {
  const cleaned = normalizeString(rawPhone);
  if (!cleaned || !PHONE_CHARS_PATTERN.test(cleaned)) {
    return {
      supportPhone: "",
      formattedPhoneDisplay: "",
      whatsappDigits: "",
      telLink: "",
      whatsappLink: "",
    };
  }

  const digits = cleaned.replace(/\D/g, "");
  if (digits.length < 10 || digits.length > 15) {
    return {
      supportPhone: "",
      formattedPhoneDisplay: "",
      whatsappDigits: "",
      telLink: "",
      whatsappLink: "",
    };
  }

  // Default 10-digit domestic numbers to India (+91) for consistent tel:/wa.me links
  const intlDigits = digits.length === 10 ? `91${digits}` : digits;
  const supportPhone = `+${intlDigits}`;

  const formattedPhoneDisplay =
    intlDigits.startsWith("91") && intlDigits.length === 12
      ? `+91 ${intlDigits.slice(2, 7)} ${intlDigits.slice(7)}`
      : supportPhone;

  return {
    supportPhone,
    formattedPhoneDisplay,
    whatsappDigits: intlDigits,
    telLink: `tel:${supportPhone}`,
    whatsappLink: `https://wa.me/${intlDigits}`,
  };
};

/**
 * Resolves payment mode safely; missing or unsupported modes always fall back to "demo".
 */
export const normalizePaymentMode = (rawMode) => {
  const mode = normalizeString(rawMode).toLowerCase();
  return SUPPORTED_PAYMENT_MODES.has(mode) ? mode : "demo";
};

/**
 * Builds the validated public platform configuration from a key-value env map.
 */
export const buildPlatformConfig = (env = {}) => {
  const configuredOwnerName = normalizeString(env.VITE_OWNER_NAME);
  const ownerName = configuredOwnerName || DEFAULT_OWNER_NAME;
  const hasConfiguredOwnerName = Boolean(
    configuredOwnerName && configuredOwnerName.toLowerCase() !== DEFAULT_OWNER_NAME.toLowerCase()
  );
  const supportEmail = normalizeSupportEmail(env.VITE_SUPPORT_EMAIL);
  const emailLink = supportEmail ? `mailto:${supportEmail}` : "";
  const phone = normalizeSupportPhone(env.VITE_SUPPORT_PHONE);
  const paymentMode = normalizePaymentMode(env.VITE_PAYMENT_MODE);
  const isDemoPayment = paymentMode === "demo";

  // Keep UPI ID unset in demo mode so no live payable VPA is active or bundled in demo builds.
  const upiId = isDemoPayment ? null : normalizeString(env.VITE_UPI_ID) || null;

  return Object.freeze({
    platformName: PLATFORM_NAME,
    platformFullName: PLATFORM_FULL_NAME,
    ownerName,
    hasConfiguredOwnerName,
    supportEmail,
    emailLink,
    supportPhone: phone.supportPhone,
    formattedPhoneDisplay: phone.formattedPhoneDisplay,
    telLink: phone.telLink,
    whatsappDigits: phone.whatsappDigits,
    whatsappLink: phone.whatsappLink,
    upiId,
    paymentMode,
    isDemoPayment,
  });
};

// Only read non-UPI public Vite variables needed by the active demo frontend.
const platformConfig = buildPlatformConfig({
  VITE_OWNER_NAME: import.meta.env?.VITE_OWNER_NAME,
  VITE_SUPPORT_EMAIL: import.meta.env?.VITE_SUPPORT_EMAIL,
  VITE_SUPPORT_PHONE: import.meta.env?.VITE_SUPPORT_PHONE,
  VITE_PAYMENT_MODE: import.meta.env?.VITE_PAYMENT_MODE,
});

export default platformConfig;
