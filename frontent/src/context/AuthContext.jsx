import { createContext, useState, useContext, useEffect, useCallback } from 'react';
import { createAuthSessionManager, normalizeStoredToken } from './authSession';

const AuthContext = createContext();

export const useAuth = () => {
    return useContext(AuthContext);
};

export const AuthProvider = ({ children }) => {
    const [user, setUser] = useState(null);
    const [token, setToken] = useState(() =>
        normalizeStoredToken(localStorage.getItem('token')) ||
        normalizeStoredToken(localStorage.getItem('jwt'))
    );
    const [loading, setLoading] = useState(true);
    const [refreshing, setRefreshing] = useState(false);
    const [authError, setAuthError] = useState(null);

    const API_URL = import.meta.env.VITE_API_URL || 'http://localhost:5000/api';

    const [sessionManager] = useState(() =>
        createAuthSessionManager({
            apiUrl: API_URL,
            storage: localStorage,
            fetchImpl: (...args) => fetch(...args),
            onStateChange: (nextState) => {
                setUser(nextState.user);
                setToken(nextState.token);
                setRefreshing(nextState.refreshing);
                setAuthError(nextState.authError);
            },
        })
    );

    useEffect(() => {
        let mounted = true;

        const runInit = async () => {
            await sessionManager.initAuth();
            if (mounted) {
                setLoading(false);
            }
        };

        void runInit();
        return () => {
            mounted = false;
        };
    }, [sessionManager]);

    const refreshUser = useCallback(
        (tokenOverride = null) => sessionManager.refreshUser(tokenOverride),
        [sessionManager]
    );

    const login = useCallback(
        async (email, password, expectedRole) => {
            const res = await sessionManager.login(email, password, expectedRole);
            if (!res.success) {
                console.error("Login Context Error:", res.message);
            }
            return res;
        },
        [sessionManager]
    );

    const register = useCallback(
        async (name, email, password, role) => {
            const res = await sessionManager.register(name, email, password, role);
            if (!res.success) {
                console.error("Register Context Error:", res.message);
            }
            return res;
        },
        [sessionManager]
    );

    const logout = useCallback(() => {
        sessionManager.logout();
        window.location.href = '/';
    }, [sessionManager]);

    const value = {
        user,
        token,
        isAuthenticated: Boolean(user && token),
        login,
        register,
        logout,
        refreshUser,
        loading,
        refreshing,
        authError,
    };

    return (
        <AuthContext.Provider value={value}>
            {!loading && children}
        </AuthContext.Provider>
    );
};
