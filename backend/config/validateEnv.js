/**
 * Production Environment Configuration Validator
 * Enforces security requirements in production while preserving seamless local development.
 * Never logs raw secrets or sensitive credentials.
 */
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

export default validateEnv;
