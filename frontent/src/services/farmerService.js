import axios from "axios";

const envApiBase =
  typeof import.meta !== "undefined" && import.meta.env
    ? import.meta.env.VITE_API_URL
    : undefined;

const API_BASE = (envApiBase || "http://localhost:5000/api").replace(/\/+$/, "");
const FARMER_API_URL = `${API_BASE}/farmer`;

const getAuthConfig = (token, { includeJsonContentType = true } = {}) => {
  const storageToken =
    typeof localStorage !== "undefined"
      ? localStorage.getItem("token") || localStorage.getItem("jwt")
      : null;
  const authToken = token || storageToken;

  const headers = {
    Authorization: `Bearer ${authToken}`,
  };
  if (includeJsonContentType) {
    headers["Content-Type"] = "application/json";
  }

  return { headers };
};

export const getMyProfile = async (token) => {
  const res = await axios.get(`${FARMER_API_URL}/profile`, getAuthConfig(token));
  return res.data;
};

export const updateMyProfile = async (profileData, token) => {
  const res = await axios.put(
    `${FARMER_API_URL}/profile`,
    profileData,
    getAuthConfig(token)
  );
  return res.data;
};

export const getMyKycStatus = async (token) => {
  const res = await axios.get(`${FARMER_API_URL}/kyc`, getAuthConfig(token));
  return res.data;
};

export const submitMyKyc = async (formData, token, onUploadProgress) => {
  // Never set multipart Content-Type manually so browser/Axios supplies exact boundary
  const config = getAuthConfig(token, { includeJsonContentType: false });
  if (typeof onUploadProgress === "function") {
    config.onUploadProgress = onUploadProgress;
  }
  const res = await axios.post(`${FARMER_API_URL}/kyc`, formData, config);
  return res.data;
};

export const getMyKycDocumentAccessUrl = async (docId, token) => {
  const res = await axios.get(
    `${FARMER_API_URL}/kyc/documents/${docId}/access`,
    getAuthConfig(token)
  );
  return res.data;
};

const farmerService = {
  getMyProfile,
  updateMyProfile,
  getMyKycStatus,
  submitMyKyc,
  getMyKycDocumentAccessUrl,
};

export default farmerService;
