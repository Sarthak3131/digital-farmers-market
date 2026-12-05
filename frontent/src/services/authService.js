import axios from "axios";

const API_BASE = import.meta.env.VITE_API_URL || "http://localhost:5000/api";
const API_URL = `${API_BASE}/auth`;

const register = async (userData) => {
    const response = await axios.post(`${API_URL}/register`, userData);
    if (response.data) {
        localStorage.setItem("user", JSON.stringify(response.data));
        localStorage.setItem("token", response.data.token);
    }
    return response.data;
};

const login = async (userData, expectedRole) => {
    let payload = typeof userData === "object" ? { ...userData } : { email: userData };
    if (expectedRole) {
        payload.expectedRole = expectedRole;
    }
    const response = await axios.post(`${API_URL}/login`, payload);
    if (response.data) {
        localStorage.setItem("user", JSON.stringify(response.data));
        localStorage.setItem("token", response.data.token);
    }
    return response.data;
};

const logout = () => {
    localStorage.removeItem("user");
    localStorage.removeItem("token");
};

const getCurrentUser = () => {
    return JSON.parse(localStorage.getItem("user"));
};

const getMe = async (token) => {
    const authToken = token || localStorage.getItem("token") || localStorage.getItem("jwt");
    if (!authToken) return null;
    const response = await axios.get(`${API_URL}/me`, {
        headers: { Authorization: `Bearer ${authToken}` },
    });
    return response.data;
};

const authService = {
    register,
    login,
    logout,
    getCurrentUser,
    getMe,
};

export default authService;
