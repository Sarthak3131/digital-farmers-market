import path from "node:path";
import multer from "multer";
import { fileTypeFromBuffer } from "file-type";

export const KYC_MAX_FILE_BYTES = 5 * 1024 * 1024; // 5 MB
export const KYC_MAX_FIELD_COUNT = 20;
export const KYC_MAX_FIELD_SIZE_BYTES = 16 * 1024; // 16 KB

export const ALLOWED_KYC_MIME_TYPES = new Map([
  ["image/jpeg", "jpg"],
  ["image/png", "png"],
  ["application/pdf", "pdf"],
]);

const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: KYC_MAX_FILE_BYTES,
    files: 1,
    fields: KYC_MAX_FIELD_COUNT,
    fieldSize: KYC_MAX_FIELD_SIZE_BYTES,
  },
});

/**
 * Handles single-file in-memory KYC document upload (`document` field) with clean JSON errors.
 */
export const handleSingleKycUpload = (req, res, next) => {
  upload.single("document")(req, res, (err) => {
    if (!err) return next();

    if (err instanceof multer.MulterError) {
      if (err.code === "LIMIT_FILE_SIZE") {
        return res.status(400).json({
          message: "Document exceeds the maximum allowed size of 5 MB.",
        });
      }
      if (err.code === "LIMIT_FILE_COUNT" || err.code === "LIMIT_UNEXPECTED_FILE") {
        return res.status(400).json({
          message: "Upload exactly one document under the 'document' field.",
        });
      }
      if (err.code === "LIMIT_FIELD_COUNT") {
        return res.status(400).json({
          message: "Too many form fields submitted in KYC request.",
        });
      }
      if (err.code === "LIMIT_FIELD_VALUE") {
        return res.status(400).json({
          message: "One or more KYC text fields exceed the maximum allowed size.",
        });
      }
      return res.status(400).json({ message: "Invalid document upload payload." });
    }

    return res.status(400).json({ message: "Unable to process uploaded document." });
  });
};

/**
 * Inspects actual binary magic bytes (never trusting browser MIME or filename extension).
 */
export const detectAndValidateKycFileContent = async (file) => {
  if (!file || !Buffer.isBuffer(file.buffer) || file.buffer.length < 1) {
    return { error: "Uploaded document is empty." };
  }

  if (file.buffer.length > KYC_MAX_FILE_BYTES) {
    return { error: "Document exceeds the maximum allowed size of 5 MB." };
  }

  const detected = await fileTypeFromBuffer(file.buffer);
  if (!detected || !ALLOWED_KYC_MIME_TYPES.has(detected.mime)) {
    return {
      error: "Invalid file contents. Only authentic JPEG, PNG, and PDF files are permitted.",
    };
  }

  if (detected.mime === "application/pdf") {
    const headerSlice = file.buffer.subarray(0, 1024).toString("latin1");
    if (!headerSlice.includes("%PDF-")) {
      return { error: "Invalid PDF signature." };
    }
  }

  const base = path.basename(file.originalname || `document.${ALLOWED_KYC_MIME_TYPES.get(detected.mime)}`);
  const sanitizedOriginalName = base
    .replace(/[\r\n\0/\\]+/g, "_")
    .replace(/[^\w.\-() ]+/g, "_")
    .trim()
    .slice(0, 180);

  return {
    mimeType: detected.mime,
    extension: ALLOWED_KYC_MIME_TYPES.get(detected.mime),
    sizeBytes: file.buffer.length,
    sanitizedOriginalName:
      sanitizedOriginalName || `document.${ALLOWED_KYC_MIME_TYPES.get(detected.mime)}`,
  };
};
