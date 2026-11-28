import React, { useState, useEffect, useRef } from 'react';
import { ShoppingCart, Bell, MapPin, User, Menu, X, Gavel, PackageCheck, LogOut, ChevronRight, Store, Clock } from 'lucide-react';
import { useCart } from '../../routes/CartContext';
import { useLocation as useGeoLocation } from '../../context/LocationContext';
import { useAuth } from '../../context/AuthContext';
import { useNavigate, useLocation } from 'react-router-dom';
import WeatherWidget from '../weather/WeatherWidget';

export default function Navbar() {
    const { cartCount } = useCart();
    const { city, error: locationError } = useGeoLocation();
    const { user, logout } = useAuth();
    const navigate = useNavigate();
    const location = useLocation();

    const [showNotifications, setShowNotifications] = useState(false);
    const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

    const dropdownRef = useRef(null);
    const bellRef = useRef(null);
    const drawerRef = useRef(null);

    // Notifications state initialized truthfully empty (no fictional seed data)
    const [notifications, setNotifications] = useState([]);

    // Handle outside click & Escape key dismiss for notification dropdown and mobile drawer
    useEffect(() => {
        function handleClickOutside(event) {
            if (
                dropdownRef.current &&
                !dropdownRef.current.contains(event.target) &&
                bellRef.current &&
                !bellRef.current.contains(event.target)
            ) {
                setShowNotifications(false);
            }
        }

        function handleKeyDown(event) {
            if (event.key === "Escape") {
                setShowNotifications(false);
                setMobileMenuOpen(false);
            }
        }

        if (showNotifications || mobileMenuOpen) {
            document.addEventListener("mousedown", handleClickOutside);
            document.addEventListener("keydown", handleKeyDown);
        }

        return () => {
            document.removeEventListener("mousedown", handleClickOutside);
            document.removeEventListener("keydown", handleKeyDown);
        };
    }, [showNotifications, mobileMenuOpen]);

    // Prevent background scrolling while the mobile drawer is open
    useEffect(() => {
        if (mobileMenuOpen) {
            document.body.style.overflow = "hidden";
        } else {
            document.body.style.overflow = "";
        }
        return () => {
            document.body.style.overflow = "";
        };
    }, [mobileMenuOpen]);

    const markAllRead = () => {
        setNotifications(notifications.map(n => ({ ...n, read: true })));
    };

    const unreadCount = notifications.filter(n => !n.read).length;

    const handleNavigate = (path) => {
        navigate(path);
        setMobileMenuOpen(false);
    };

    const handleLogout = () => {
        setMobileMenuOpen(false);
        logout();
        navigate('/');
    };

    const navLinks = [
        { name: "Marketplace", path: "/consumer/products", icon: Store },
        { name: "Live Auctions", path: "/consumer/auctions", icon: Gavel },
        { name: "My Orders", path: "/consumer/orders", icon: PackageCheck },
    ];

    return (
        <header className="w-full relative z-[70] bg-[#0f172a] border-b border-white/5">
            <div className="max-w-7xl mx-auto px-4 sm:px-6 flex items-center justify-between py-3.5">
                {/* Brand & Location */}
                <div className="flex items-center gap-6">
                    <button
                        type="button"
                        className="text-2xl font-black tracking-tighter flex items-center gap-2 cursor-pointer select-none text-white hover:opacity-90 transition-opacity focus:outline-none"
                        onClick={() => handleNavigate('/consumer/home')}
                        aria-label="TerraFresh Home"
                    >
                        <span className="text-emerald-400 text-3xl">🌱</span>
                        <span>TerraFresh</span>
                    </button>

                    {/* Delivering to Pill */}
                    <div className="hidden lg:flex items-center gap-2 bg-white/5 px-3 py-1.5 rounded-xl border border-white/10 text-xs text-gray-300">
                        <MapPin className={`w-3.5 h-3.5 ${locationError ? 'text-gray-500' : 'text-emerald-400'}`} />
                        <span>Delivering to: <span className="text-white font-bold">{locationError ? "Location Disabled" : city}</span></span>
                    </div>

                    {/* Desktop Primary Nav Links */}
                    <nav className="hidden md:flex items-center gap-1.5 pl-2">
                        {navLinks.map((item) => {
                            const Icon = item.icon;
                            const isActive = location.pathname === item.path;
                            return (
                                <button
                                    key={item.path}
                                    type="button"
                                    onClick={() => handleNavigate(item.path)}
                                    className={`flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold transition-all ${
                                        isActive
                                            ? "bg-emerald-500/10 text-emerald-400 border border-emerald-500/20"
                                            : "text-gray-300 hover:text-white hover:bg-white/5"
                                    }`}
                                >
                                    <Icon className="w-3.5 h-3.5" />
                                    <span>{item.name}</span>
                                </button>
                            );
                        })}
                    </nav>
                </div>

                {/* Center Widget (Weather) */}
                <div className="hidden xl:block">
                    <WeatherWidget />
                </div>

                {/* Right Actions */}
                <div className="flex items-center gap-2.5 sm:gap-3 relative">
                    {/* Notification Bell & Dropdown */}
                    <div className="relative">
                        <button
                            ref={bellRef}
                            type="button"
                            onClick={() => setShowNotifications(prev => !prev)}
                            aria-label="Toggle notifications"
                            aria-expanded={showNotifications}
                            className={`relative p-2.5 rounded-xl text-gray-300 hover:text-white transition-all ${
                                showNotifications ? 'bg-white/10 text-white' : 'hover:bg-white/5'
                            }`}
                        >
                            <Bell className="w-5 h-5" />
                            {unreadCount > 0 && (
                                <span className="absolute top-1.5 right-1.5 w-2.5 h-2.5 bg-emerald-500 rounded-full ring-2 ring-[#0f172a]"></span>
                            )}
                        </button>

                        {/* Anchored Notification Panel */}
                        {showNotifications && (
                            <div
                                ref={dropdownRef}
                                className="absolute right-0 top-14 w-80 sm:w-96 bg-[#1e293b] border border-white/10 rounded-2xl shadow-2xl shadow-black/60 overflow-hidden z-[100]"
                                role="region"
                                aria-label="Notifications"
                            >
                                <div className="p-4 border-b border-white/10 flex justify-between items-center bg-white/5">
                                    <div className="flex items-center gap-2">
                                        <h3 className="font-bold text-white text-sm">Notifications</h3>
                                        {unreadCount > 0 && (
                                            <span className="bg-emerald-500/20 text-emerald-400 border border-emerald-500/30 text-[10px] font-bold px-2 py-0.5 rounded-full">
                                                {unreadCount} New
                                            </span>
                                        )}
                                    </div>
                                    <button
                                        type="button"
                                        onClick={() => setShowNotifications(false)}
                                        className="text-gray-400 hover:text-white p-1 rounded-lg hover:bg-white/5 transition-colors"
                                        aria-label="Close notifications"
                                    >
                                        <X className="w-4 h-4" />
                                    </button>
                                </div>

                                <div className="max-h-72 overflow-y-auto divide-y divide-white/5">
                                    {notifications.length === 0 ? (
                                        <div className="p-8 text-center text-gray-400 text-xs">
                                            <Bell className="w-8 h-8 text-gray-600 mx-auto mb-2 opacity-50" />
                                            <p className="font-semibold text-gray-300">No new notifications</p>
                                            <p className="text-[11px] text-gray-500 mt-1">Order and harvest updates will appear here.</p>
                                        </div>
                                    ) : (
                                        notifications.map(n => (
                                            <div
                                                key={n.id}
                                                className={`p-4 hover:bg-white/5 transition-colors cursor-pointer ${
                                                    !n.read ? 'bg-white/[0.02]' : ''
                                                }`}
                                            >
                                                <div className="flex items-start gap-3">
                                                    {n.type === 'delivery' ? (
                                                        <PackageCheck className="w-5 h-5 text-emerald-400 mt-0.5 shrink-0" />
                                                    ) : n.type === 'auction' ? (
                                                        <Gavel className="w-5 h-5 text-amber-400 mt-0.5 shrink-0" />
                                                    ) : (
                                                        <Clock className="w-5 h-5 text-blue-400 mt-0.5 shrink-0" />
                                                    )}
                                                    <div className="flex-1">
                                                        <p className="font-bold text-xs text-white leading-tight">{n.title}</p>
                                                        <p className="text-xs text-gray-300 mt-1 leading-relaxed">{n.msg}</p>
                                                        <p className="text-[10px] text-gray-500 mt-1.5">{n.time}</p>
                                                    </div>
                                                </div>
                                            </div>
                                        ))
                                    )}
                                </div>

                                {notifications.length > 0 && (
                                    <div className="p-3 text-center border-t border-white/10 bg-white/5">
                                        <button
                                            type="button"
                                            onClick={markAllRead}
                                            className="text-xs text-emerald-400 font-bold hover:underline"
                                        >
                                            Mark all as read
                                        </button>
                                    </div>
                                )}
                            </div>
                        )}
                    </div>

                    {/* Cart Icon */}
                    <button
                        type="button"
                        onClick={() => handleNavigate('/consumer/cart')}
                        className="relative p-2.5 rounded-xl text-gray-300 hover:text-white hover:bg-white/5 transition-colors group"
                        title="View Cart"
                        aria-label={`Shopping cart with ${cartCount} items`}
                    >
                        <ShoppingCart className="w-5 h-5 group-hover:scale-105 transition-transform" />
                        {cartCount > 0 && (
                            <span className="absolute -top-1 -right-1 w-5 h-5 bg-emerald-500 text-black text-xs font-black flex items-center justify-center rounded-full shadow-lg shadow-emerald-500/20">
                                {cartCount}
                            </span>
                        )}
                    </button>

                    {/* Profile Button (Desktop) */}
                    <button
                        type="button"
                        onClick={() => handleNavigate('/consumer/profile')}
                        className="hidden md:flex items-center gap-2 pl-2 sm:pl-3 border-l border-white/10 group"
                        title={user?.name ? `${user.name} (${user.role || 'consumer'})` : "Profile"}
                        aria-label="User Profile"
                    >
                        <div className="w-8 h-8 rounded-full bg-gradient-to-tr from-emerald-400 to-blue-500 p-0.5">
                            <div className="w-full h-full rounded-full bg-[#0f172a] flex items-center justify-center overflow-hidden">
                                <User className="w-3.5 h-3.5 text-white group-hover:text-emerald-400 transition-colors" />
                            </div>
                        </div>
                    </button>

                    {/* Mobile Hamburger Button */}
                    <button
                        type="button"
                        onClick={() => setMobileMenuOpen(prev => !prev)}
                        className="md:hidden text-gray-300 hover:text-white p-2 hover:bg-white/5 rounded-xl transition-colors focus:outline-none focus:ring-2 focus:ring-emerald-500/50"
                        aria-label={mobileMenuOpen ? "Close navigation menu" : "Open navigation menu"}
                        aria-expanded={mobileMenuOpen}
                    >
                        {mobileMenuOpen ? <X className="w-5 h-5 text-emerald-400" /> : <Menu className="w-5 h-5" />}
                    </button>
                </div>
            </div>

            {/* Mobile Navigation Drawer & Backdrop */}
            {mobileMenuOpen && (
                <div className="md:hidden fixed inset-0 z-[100] flex justify-end">
                    {/* Backdrop */}
                    <div
                        className="fixed inset-0 bg-black/60 backdrop-blur-sm transition-opacity"
                        onClick={() => setMobileMenuOpen(false)}
                        aria-hidden="true"
                    />

                    {/* Sliding Drawer Panel */}
                    <div
                        ref={drawerRef}
                        className="relative w-80 max-w-[85vw] h-full bg-[#0f172a] border-l border-white/10 shadow-2xl flex flex-col z-[101] overflow-y-auto"
                        role="dialog"
                        aria-modal="true"
                        aria-label="Mobile Navigation"
                    >
                        {/* Drawer Header */}
                        <div className="p-5 border-b border-white/10 flex items-center justify-between bg-white/[0.02]">
                            <div className="flex items-center gap-2">
                                <span className="text-2xl">🌱</span>
                                <span className="font-black text-lg text-white">TerraFresh</span>
                            </div>
                            <button
                                type="button"
                                onClick={() => setMobileMenuOpen(false)}
                                className="p-1.5 rounded-lg text-gray-400 hover:text-white hover:bg-white/5 transition-colors"
                                aria-label="Close menu"
                            >
                                <X className="w-5 h-5" />
                            </button>
                        </div>

                        {/* User Account Quick View */}
                        <div className="p-5 border-b border-white/10 bg-white/[0.01]">
                            <div className="flex items-center gap-3">
                                <div className="w-10 h-10 rounded-full bg-gradient-to-tr from-emerald-400 to-blue-500 p-0.5">
                                    <div className="w-full h-full rounded-full bg-[#1e293b] flex items-center justify-center font-bold text-white text-sm">
                                        {user?.name?.charAt(0) || 'U'}
                                    </div>
                                </div>
                                <div className="overflow-hidden">
                                    <p className="font-bold text-sm text-white truncate">{user?.name || "Consumer Account"}</p>
                                    <p className="text-xs text-gray-400 truncate">{user?.email || "Signed in"}</p>
                                </div>
                            </div>

                            {/* Location in Drawer */}
                            <div className="mt-3.5 flex items-center gap-2 text-xs text-gray-300 bg-white/5 px-3 py-2 rounded-xl border border-white/5">
                                <MapPin className={`w-3.5 h-3.5 ${locationError ? 'text-gray-500' : 'text-emerald-400'}`} />
                                <span className="truncate">Delivering to: <strong className="text-white">{locationError ? "Location Disabled" : city}</strong></span>
                            </div>
                        </div>

                        {/* Navigation Destinations */}
                        <nav className="flex-1 p-4 space-y-1">
                            <button
                                type="button"
                                onClick={() => handleNavigate('/consumer/home')}
                                className="w-full flex items-center justify-between px-3.5 py-3 rounded-xl text-sm font-semibold text-gray-200 hover:text-white hover:bg-white/5 transition-colors text-left"
                            >
                                <span className="flex items-center gap-3">
                                    <span className="text-base">🏡</span> Home
                                </span>
                                <ChevronRight className="w-4 h-4 text-gray-500" />
                            </button>

                            <button
                                type="button"
                                onClick={() => handleNavigate('/consumer/products')}
                                className="w-full flex items-center justify-between px-3.5 py-3 rounded-xl text-sm font-semibold text-gray-200 hover:text-white hover:bg-white/5 transition-colors text-left"
                            >
                                <span className="flex items-center gap-3">
                                    <Store className="w-4 h-4 text-emerald-400" /> Browse Marketplace
                                </span>
                                <ChevronRight className="w-4 h-4 text-gray-500" />
                            </button>

                            <button
                                type="button"
                                onClick={() => handleNavigate('/consumer/auctions')}
                                className="w-full flex items-center justify-between px-3.5 py-3 rounded-xl text-sm font-semibold text-gray-200 hover:text-white hover:bg-white/5 transition-colors text-left"
                            >
                                <span className="flex items-center gap-3">
                                    <Gavel className="w-4 h-4 text-amber-400" /> Live Auctions
                                </span>
                                <ChevronRight className="w-4 h-4 text-gray-500" />
                            </button>

                            <button
                                type="button"
                                onClick={() => handleNavigate('/consumer/orders')}
                                className="w-full flex items-center justify-between px-3.5 py-3 rounded-xl text-sm font-semibold text-gray-200 hover:text-white hover:bg-white/5 transition-colors text-left"
                            >
                                <span className="flex items-center gap-3">
                                    <PackageCheck className="w-4 h-4 text-blue-400" /> My Orders
                                </span>
                                <ChevronRight className="w-4 h-4 text-gray-500" />
                            </button>

                            <button
                                type="button"
                                onClick={() => handleNavigate('/consumer/cart')}
                                className="w-full flex items-center justify-between px-3.5 py-3 rounded-xl text-sm font-semibold text-gray-200 hover:text-white hover:bg-white/5 transition-colors text-left"
                            >
                                <span className="flex items-center gap-3">
                                    <ShoppingCart className="w-4 h-4 text-emerald-400" /> Cart
                                </span>
                                {cartCount > 0 && (
                                    <span className="bg-emerald-500 text-black text-xs font-black px-2 py-0.5 rounded-full">
                                        {cartCount}
                                    </span>
                                )}
                            </button>

                            <button
                                type="button"
                                onClick={() => handleNavigate('/consumer/profile')}
                                className="w-full flex items-center justify-between px-3.5 py-3 rounded-xl text-sm font-semibold text-gray-200 hover:text-white hover:bg-white/5 transition-colors text-left"
                            >
                                <span className="flex items-center gap-3">
                                    <User className="w-4 h-4 text-purple-400" /> Profile & Settings
                                </span>
                                <ChevronRight className="w-4 h-4 text-gray-500" />
                            </button>
                        </nav>

                        {/* Drawer Footer Actions */}
                        <div className="p-4 border-t border-white/10 bg-white/[0.01] space-y-2">
                            {user?.role === 'admin' && (
                                <button
                                    type="button"
                                    onClick={() => handleNavigate('/admin')}
                                    className="w-full py-2.5 px-3 bg-white/5 hover:bg-white/10 text-white rounded-xl text-xs font-bold transition-all text-center"
                                >
                                    Switch to Admin Portal
                                </button>
                            )}

                            <button
                                type="button"
                                onClick={handleLogout}
                                className="w-full flex items-center justify-center gap-2 py-2.5 px-3 bg-red-500/10 hover:bg-red-500/20 text-red-400 rounded-xl text-xs font-bold transition-all"
                            >
                                <LogOut className="w-3.5 h-3.5" /> Sign Out
                            </button>
                        </div>
                    </div>
                </div>
            )}
        </header>
    );
}
