import {
  S3Client,
  PutObjectCommand,
  GetObjectCommand,
  DeleteObjectCommand,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { validateKycStorageEnv } from "../config/validateEnv.js";

const DEFAULT_SIGNED_URL_TTL = 90;

export const getSignedUrlTtlSeconds = () => {
  const parsed = Number(process.env.KYC_SIGNED_URL_TTL_SECONDS);
  if (!Number.isFinite(parsed) || parsed < 30 || parsed > 180) {
    return DEFAULT_SIGNED_URL_TTL;
  }
  return Math.floor(parsed);
};

const sanitizeDispositionFilename = (name) => {
  const clean = String(name || "kyc-document")
    .replace(/[\r\n"\\/]/g, "_")
    .replace(/[^\w.\-() ]+/g, "_")
    .trim();
  return clean ? clean.slice(0, 120) : "kyc-document";
};

const getConfiguredS3Params = () => {
  const errors = validateKycStorageEnv({ requireConfigured: true });
  if (errors.length > 0) {
    const err = new Error("KYC document storage is not properly configured.");
    err.statusCode = 503;
    throw err;
  }

  return {
    bucket: process.env.KYC_STORAGE_BUCKET.trim(),
    region: process.env.KYC_STORAGE_REGION.trim(),
    credentials: {
      accessKeyId: process.env.KYC_STORAGE_ACCESS_KEY_ID.trim(),
      secretAccessKey: process.env.KYC_STORAGE_SECRET_ACCESS_KEY.trim(),
    },
  };
};

let cachedClient = null;
let cachedSignature = "";

const getS3Client = () => {
  const { bucket, region, credentials } = getConfiguredS3Params();
  const signature = `${region}:${bucket}:${credentials.accessKeyId.slice(-4)}`;
  if (!cachedClient || cachedSignature !== signature) {
    cachedClient = new S3Client({
      region,
      credentials,
    });
    cachedSignature = signature;
  }
  return { client: cachedClient, bucket };
};

/**
 * Creates a clean AWS S3 KYC storage service. Accepts optional overrides for automated unit tests.
 */
export const createS3KycStorage = (overrides = {}) => ({
  uploadPrivateObject: async ({ key, body, contentType }) => {
    if (typeof overrides.uploadPrivateObject === "function") {
      return overrides.uploadPrivateObject({ key, body, contentType });
    }
    const { client, bucket } = getS3Client();
    const command = new PutObjectCommand({
      Bucket: bucket,
      Key: key,
      Body: body,
      ContentType: contentType,
      ServerSideEncryption: "AES256",
    });
    await client.send(command);
    return { key };
  },

  createPresignedDownloadUrl: async ({
    key,
    fileName,
    mimeType,
    expiresInSeconds = getSignedUrlTtlSeconds(),
  }) => {
    if (typeof overrides.createPresignedDownloadUrl === "function") {
      return overrides.createPresignedDownloadUrl({
        key,
        fileName,
        mimeType,
        expiresInSeconds,
      });
    }
    const { client, bucket } = getS3Client();
    const safeName = sanitizeDispositionFilename(fileName);
    const dispositionType = mimeType === "application/pdf" ? "attachment" : "inline";

    const command = new GetObjectCommand({
      Bucket: bucket,
      Key: key,
      ResponseContentType: mimeType,
      ResponseContentDisposition: `${dispositionType}; filename="${safeName}"`,
      ResponseCacheControl: "private, no-store",
    });

    const url = await getSignedUrl(client, command, { expiresIn: expiresInSeconds });
    return { url, expiresInSeconds };
  },

  deletePrivateObject: async ({ key, signal } = {}) => {
    if (typeof overrides.deletePrivateObject === "function") {
      return overrides.deletePrivateObject({ key, signal });
    }
    const { client, bucket } = getS3Client();
    const command = new DeleteObjectCommand({
      Bucket: bucket,
      Key: key,
    });
    await client.send(command, signal ? { abortSignal: signal } : undefined);
  },
});

let activeStorageAdapter = createS3KycStorage();

export const getKycStorageAdapter = () => activeStorageAdapter;

// In-process test hook (no HTTP exposure)
export const setKycStorageAdapterForTests = (adapter) => {
  activeStorageAdapter = adapter || createS3KycStorage();
};

export const resetKycStorageAdapterForTests = () => {
  activeStorageAdapter = createS3KycStorage();
};
