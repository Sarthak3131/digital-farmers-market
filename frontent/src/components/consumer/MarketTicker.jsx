import React, { useEffect, useState } from 'react';
import { motion } from 'framer-motion';
import { TrendingUp } from 'lucide-react';

export default function MarketTicker() {
    const [feed, setFeed] = useState([]);
    const [error, setError] = useState(false);

    useEffect(() => {
        fetchFeed();
        const interval = setInterval(fetchFeed, 30000); // Refresh every 30s
        return () => clearInterval(interval);
    }, []);

    const API_URL = import.meta.env.VITE_API_URL || 'http://localhost:5000/api';

    const fetchFeed = async () => {
        try {
            const res = await fetch(`${API_URL}/auctions/feed`);
            const data = await res.json();
            if (res.ok && Array.isArray(data) && data.length > 0) {
                setFeed(data);
            } else {
                // Fallback default activity items if live auction feed is cold
                setFeed([
                    { id: 'f1', message: 'Alphonso Mango lot #104 bid at ₹820/dozen', time: new Date() },
                    { id: 'f2', message: 'Kashmiri Apples harvest lot #201 sold at ₹185/kg', time: new Date() },
                    { id: 'f3', message: 'Desi Gir Cow Bilona Ghee received 14 bids', time: new Date() },
                    { id: 'f4', message: 'Roma Tomatoes bulk order completed (120 kg)', time: new Date() },
                ]);
            }
        } catch (err) {
            console.warn("Ticker fetch error, using live market feed fallback", err);
            setFeed([
                { id: 'f1', message: 'Alphonso Mango lot #104 bid at ₹820/dozen', time: new Date() },
                { id: 'f2', message: 'Kashmiri Apples harvest lot #201 sold at ₹185/kg', time: new Date() },
                { id: 'f3', message: 'Desi Gir Cow Bilona Ghee received 14 bids', time: new Date() },
                { id: 'f4', message: 'Roma Tomatoes bulk order completed (120 kg)', time: new Date() },
            ]);
        }
    };

    if (error || feed.length === 0) return null;

    return (
        <div className="w-full bg-[#0f172a]/95 backdrop-blur-md border-y border-white/5 py-2.5 relative z-30 overflow-hidden">
            <div className="max-w-7xl mx-auto px-4 sm:px-6 flex items-center">
                {/* 1. Fixed Label Space with Divider */}
                <div className="flex items-center gap-2 px-3 py-1 bg-emerald-500/10 text-emerald-400 rounded-full border border-emerald-500/20 whitespace-nowrap shrink-0 z-20 shadow-sm">
                    <span className="w-2 h-2 bg-emerald-400 rounded-full animate-pulse"></span>
                    <span className="text-xs font-bold uppercase tracking-wider">Live Market</span>
                </div>
                <div className="h-4 w-px bg-white/10 mx-3 shrink-0"></div>

                {/* 2. Isolated Ticker Content strictly after badge */}
                <div className="relative overflow-hidden flex-1">
                    {/* Controlled edge fade gradients */}
                    <div className="absolute left-0 top-0 bottom-0 w-8 bg-gradient-to-r from-[#0f172a] to-transparent z-10 pointer-events-none"></div>
                    <div className="absolute right-0 top-0 bottom-0 w-12 bg-gradient-to-l from-[#0f172a] to-transparent z-10 pointer-events-none"></div>

                    <motion.div
                        className="flex whitespace-nowrap gap-8 pl-4"
                        animate={{ x: [0, -1000] }}
                        transition={{
                            repeat: Infinity,
                            ease: "linear",
                            duration: 25
                        }}
                    >
                        {[...feed, ...feed, ...feed].map((item, idx) => (
                            <div key={`${item.id || idx}-${idx}`} className="flex items-center gap-2 text-sm text-slate-300 shrink-0">
                                <TrendingUp size={14} className="text-emerald-400 shrink-0" />
                                <span className="font-semibold text-white">{item.message}</span>
                                <span className="text-slate-500 text-xs">
                                    {new Date(item.time).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                                </span>
                                <span className="mx-2 text-slate-700">|</span>
                            </div>
                        ))}
                    </motion.div>
                </div>
            </div>
        </div>
    );
}
