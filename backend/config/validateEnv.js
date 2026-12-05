/**
 * Production Environment Configuration Validator
 * Enforces security requirements in production while preserving seamless local development.
 * Never logs raw secrets or sensitive credentials.
 */
export const KYC_ENV_KEYS = [
  "KYC_STORAGE_BUCKET",
  "KYC_STORAGE_REGION",
  "KYC_STORAGE_ACCESS_KEY_ID",
  "KYC_STORAGE_SECRET_ACCESS_KEY",
];

export const validateKycStorageEnv = ({ requireConfigured = false } = {}) => {
  const bucket = process.env.KYC_STORAGE_BUCKET?.trim();
  const region = process.env.KYC_STORAGE_REGION?.trim();
  const accessKeyId = process.env.KYC_STORAGE_ACCESS_KEY_ID?.trim();
  const secretAccessKey = process.env.KYC_STORAGE_SECRET_ACCESS_KEY?.trim();

  const anySet = Boolean(bucket || region || accessKeyId || secretAccessKey);
  const errors = [];

  if (requireConfigured || anySet) {
    if (!bucket) errors.push("Missing required environment variable: KYC_STORAGE_BUCKET");
    if (!region) errors.push("Missing required environment variable: KYC_STORAGE_REGION");
    else if (region !== "ap-south-1") {
      errors.push("Invalid KYC_STORAGE_REGION: must be set to ap-south-1.");
    }
    if (!accessKeyId) {
      errors.push("Missing required environment variable: KYC_STORAGE_ACCESS_KEY_ID");
    }
    if (!secretAccessKey) {
      errors.push("Missing required environment variable: KYC_STORAGE_SECRET_ACCESS_KEY");
    }
  }

  return errors;
};

export const validateEnv = () => {
  const isProduction = process.env.NODE_ENV === "production";
  const errors = [];

  const MONGO_URI = process.env.MONGO_URI;
  const JWT_SECRET = process.env.JWT_SECRET;
  const CLIENT_URL = process.env.CLIENT_URL;

  if (isProduction) {
    // 1. Database URI validation
    if (!MONGO_URI) {
      errors.push("Missing required environment variable: MONGO_URI");
    }

    // 2. JWT Secret security validation
    if (!JWT_SECRET) {
      errors.push("Missing required environment variable: JWT_SECRET");
    } else if (
      JWT_SECRET === "your_jwt_secret_key_here_change_in_production" ||
      JWT_SECRET.length < 32
    ) {
      errors.push(
        "Insecure JWT_SECRET: In production, JWT_SECRET must be at least 32 characters long and not use the default placeholder."
      );
    }

    // 3. Client URL validation
    if (!CLIENT_URL) {
      errors.push("Missing required environment variable: CLIENT_URL");
    } else if (CLIENT_URL === "*") {
      errors.push("Insecure CLIENT_URL: Wildcard '*' is prohibited in production mode.");
    }

    // 4. KYC S3 validation: fail if partially configured; warn if KYC storage is not provisioned yet
    const kycErrors = validateKycStorageEnv({ requireConfigured: false });
    errors.push(...kycErrors);
    if (kycErrors.length === 0 && !process.env.KYC_STORAGE_BUCKET?.trim()) {
      console.warn(
        "⚠️  [PROD WARNING] KYC S3 storage env vars are not configured; KYC upload/access endpoints will return 503."
      );
    }
  } else {
    // Development / Test warnings
    if (!MONGO_URI) {
      console.warn("⚠️  [DEV WARNING] MONGO_URI is not set. Defaulting to local MongoDB: mongodb://127.0.0.1:27017/digital-farmers-market");
    }
    if (!JWT_SECRET || JWT_SECRET === "your_jwt_secret_key_here_change_in_production") {
      console.warn("⚠️  [DEV WARNING] Using default development JWT_SECRET. Set a strong secret for production.");
    }
  }

  if (errors.length > 0) {
    const errorMsg = `\n❌ Environment Configuration Error(s):\n${errors.map((e) => `  - ${e}`).join("\n")}\nServer startup aborted.\n`;
    console.error(errorMsg);
    throw new Error(errorMsg);
  }

  return true;
};

/**
 * Enforces a transaction-capable MongoDB Replica Set when running in production so
 * KYC uploads, admin review decisions, and farmer deletions rely on ACID transactions.
 */
export const assertProductionReplicaSetTopology = (isTransactionSupported) => {
  if (process.env.NODE_ENV === "production" && !isTransactionSupported) {
    const msg =
      "Production KYC operations require a transaction-capable MongoDB Replica Set topology; Standalone MongoDB is prohibited.";
    console.error(`❌ ${msg}`);
    const err = new Error(msg);
    err.code = "REPLICA_SET_REQUIRED";
    throw err;
  }
  return true;
};

export default validateEnv;
