import React, { useState, useEffect, useRef } from 'react';
import { ShoppingCart, Bell, MapPin, User, Menu, X, CheckCircle, Info, Gavel, PackageCheck } from 'lucide-react';
import { useCart } from '../../routes/CartContext';
import { useLocation } from '../../context/LocationContext';
import { useAuth } from '../../context/AuthContext';
import { useNavigate } from 'react-router-dom';
import WeatherWidget from '../weather/WeatherWidget';

export default function Navbar() {
    const { cartCount } = useCart();
    const { city, error: locationError } = useLocation();
    const { user } = useAuth();
    const navigate = useNavigate();
    const [showNotifications, setShowNotifications] = useState(false);

    const dropdownRef = useRef(null);
    const bellRef = useRef(null);

    const [notifications, setNotifications] = useState([
        { id: 1, title: "Produce Out for Delivery", msg: "Your fresh vegetables order is on the way with verified cold storage.", type: "delivery", time: "10 mins ago", read: false },
        { id: 2, title: "Auction Lot Won", msg: "Your bid of ₹820 for Alphonso Mangoes (1 Dozen) was accepted!", type: "auction", time: "1 hr ago", read: false },
        { id: 3, title: "New Harvest Added", msg: "Farmer Rajesh added 120 kg of Grade-A Roma Tomatoes.", type: "harvest", time: "3 hrs ago", read: false },
    ]);

    // Handle outside click & Escape key dismiss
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
            }
        }

        if (showNotifications) {
            document.addEventListener("mousedown", handleClickOutside);
            document.addEventListener("keydown", handleKeyDown);
        }

        return () => {
            document.removeEventListener("mousedown", handleClickOutside);
            document.removeEventListener("keydown", handleKeyDown);
        };
    }, [showNotifications]);

    const markAllRead = () => {
        setNotifications(notifications.map(n => ({ ...n, read: true })));
    };

    const unreadCount = notifications.filter(n => !n.read).length;

    return (
        <header className="w-full relative z-[60] bg-[#0f172a]">
            <div className="max-w-7xl mx-auto px-4 sm:px-6 flex items-center justify-between py-4">
                {/* Brand & Location */}
                <div className="flex items-center gap-6">
                    <h1
                        className="text-2xl font-black tracking-tighter flex items-center gap-2 cursor-pointer select-none text-white hover:opacity-90 transition-opacity"
                        onClick={() => navigate('/consumer/home')}
                    >
                        <span className="text-emerald-400 text-3xl">🌱</span>
                        TerraFresh
                    </h1>

                    <div className="hidden md:flex items-center gap-2 bg-white/5 px-3 py-1.5 rounded-xl border border-white/10 text-sm text-gray-300 hover:bg-white/10 cursor-pointer transition-colors">
                        <MapPin className={`w-4 h-4 ${locationError ? 'text-gray-500' : 'text-emerald-400'}`} />
                        <span>Delivering to: <span className="text-white font-bold">{locationError ? "Location Disabled" : city}</span></span>
                    </div>

                    <div
                        onClick={() => navigate('/consumer/auctions')}
                        className="hidden md:flex items-center gap-2 bg-white/5 px-3 py-1.5 rounded-xl border border-white/10 text-sm text-gray-300 hover:bg-white/10 hover:text-emerald-400 cursor-pointer transition-colors group"
                    >
                        <Gavel className="w-4 h-4 group-hover:text-emerald-400" />
                        <span className="font-bold">Live Auctions</span>
                    </div>
                </div>

                {/* Center Widget (Weather) */}
                <div className="hidden lg:block">
                    <WeatherWidget />
                </div>

                {/* Right Actions */}
                <div className="flex items-center gap-3 sm:gap-4 relative">

                    {/* Notification Bell & Dropdown */}
                    <div className="relative">
                        <button
                            ref={bellRef}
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

                        {/* Anchored Notification Panel with guaranteed high z-index */}
                        {showNotifications && (
                            <div
                                ref={dropdownRef}
                                className="absolute right-0 top-14 w-80 sm:w-96 bg-[#1e293b] border border-white/10 rounded-2xl shadow-2xl shadow-black/60 overflow-hidden z-[100] animate-fade-in-up"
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
                                            No new notifications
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
                                                        <CheckCircle className="w-5 h-5 text-blue-400 mt-0.5 shrink-0" />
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

                                <div className="p-3 text-center border-t border-white/10 bg-white/5">
                                    <button
                                        onClick={markAllRead}
                                        className="text-xs text-emerald-400 font-bold hover:underline"
                                    >
                                        Mark all as read
                                    </button>
                                </div>
                            </div>
                        )}
                    </div>

                    {/* Cart Icon */}
                    <button
                        onClick={() => navigate('/consumer/cart')}
                        className="relative p-2.5 rounded-xl text-gray-300 hover:text-white hover:bg-white/5 transition-colors group"
                        title="View Cart"
                    >
                        <ShoppingCart className="w-5 h-5 group-hover:scale-110 transition-transform" />
                        {cartCount > 0 && (
                            <span className="absolute -top-1 -right-1 w-5 h-5 bg-emerald-500 text-black text-xs font-bold flex items-center justify-center rounded-full animate-bounce">
                                {cartCount}
                            </span>
                        )}
                    </button>

                    {/* Profile Button */}
                    <button
                        onClick={() => navigate('/consumer/profile')}
                        className="hidden md:flex items-center gap-2 pl-3 border-l border-white/10 group"
                        title={user?.name || "Profile"}
                    >
                        <div className="w-9 h-9 rounded-full bg-gradient-to-tr from-emerald-400 to-blue-500 p-0.5">
                            <div className="w-full h-full rounded-full bg-[#0f172a] flex items-center justify-center overflow-hidden">
                                <User className="w-4 h-4 text-white group-hover:text-emerald-400 transition-colors" />
                            </div>
                        </div>
                    </button>

                    <button
                        onClick={() => navigate('/consumer/profile')}
                        className="md:hidden text-white p-2 hover:bg-white/5 rounded-xl"
                    >
                        <Menu className="w-5 h-5" />
                    </button>
                </div>
            </div>
        </header>
    );
}
